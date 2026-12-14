import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Coffee,
  Eye,
  RefreshCw,
  Scan,
  UserCheck,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  acquireCameraStream,
  attachStreamToVideo,
  cycleCameraDevice,
  detachVideoElement,
  formatCameraError,
  isCameraAbortError,
  isRunningInIframe,
  listVideoInputDevices,
  prewarmCameraFromClick,
  releaseCameraStream,
  setPreferredCameraDeviceId,
} from '../utils/cameraManager';
import { getMuteState, setSectionMuted, subscribeMutes, voiceController } from '../utils/speech';
import { pushOledEyeState } from '../utils/oledSync';

interface ChillModeModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface SpottedFaceRecord {
  name: string;
  lastSeenAt: number;
}

export const ChillModeModal: React.FC<ChillModeModalProps> = ({ isOpen, onClose }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const activeSessionRef = useRef<number>(0);
  const scanInFlightRef = useRef<boolean>(false);
  const lastGreetedFaceAtRef = useRef<Map<string, number>>(new Map());
  const lastSpokenAtRef = useRef<number>(0);
  const prevItemsKeyRef = useRef<string>('');

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraConnecting, setCameraConnecting] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [hasMultiCam, setHasMultiCam] = useState(false);

  const [isScanning, setIsScanning] = useState(false);
  const [sceneSummary, setSceneSummary] = useState('Aas-paas ke surroundings dekh raha hoon...');
  const [detectedItems, setDetectedItems] = useState<string[]>([]);
  const [matchedPerson, setMatchedPerson] = useState<string | null>(null);
  const [faceDetected, setFaceDetected] = useState(false);
  const [spottedFaces, setSpottedFaces] = useState<SpottedFaceRecord[]>([]);
  const [lastRemark, setLastRemark] = useState('');
  const [chillMuted, setChillMuted] = useState(() => getMuteState().sectionMutes.chill);

  useEffect(() => {
    return subscribeMutes((m) => setChillMuted(Boolean(m.sectionMutes.chill)));
  }, []);

  const stopCamera = () => {
    detachVideoElement(videoRef.current);
    if (streamRef.current) {
      releaseCameraStream(streamRef.current);
      streamRef.current = null;
    }
  };

  const startCamera = async (overrideDeviceId?: string | null, prewarmedFromClick = false) => {
    const sessionId = ++activeSessionRef.current;
    setCameraError(null);
    setCameraReady(false);
    setCameraConnecting(true);
    if (!prewarmedFromClick) {
      stopCamera();
    }

    try {
      const stream = await acquireCameraStream({
        facingMode,
        deviceId: overrideDeviceId,
        width: 960,
        height: 540,
        priority: 'foreground',
      });
      if (sessionId !== activeSessionRef.current) {
        releaseCameraStream(stream);
        return;
      }
      streamRef.current = stream;
      attachStreamToVideo(videoRef.current, stream, {
        onTrackEnded: () => {
          if (sessionId === activeSessionRef.current) {
            setCameraReady(false);
            setCameraError('Camera disconnected — tap Retry.');
          }
        },
      });
      setCameraReady(true);
      setCameraConnecting(false);
      void listVideoInputDevices().then((cams) => {
        if (sessionId === activeSessionRef.current) setHasMultiCam(cams.length > 1);
      });
    } catch (err) {
      if (sessionId !== activeSessionRef.current || isCameraAbortError(err)) {
        if (sessionId === activeSessionRef.current) setCameraConnecting(false);
        return;
      }
      setCameraConnecting(false);
      setCameraError(formatCameraError(err));
    }
  };

  useEffect(() => {
    if (!isOpen) {
      activeSessionRef.current++;
      scanInFlightRef.current = false;
      stopCamera();
      voiceController.stop();
      setCameraReady(false);
      setCameraConnecting(false);
      setIsScanning(false);
      return;
    }

    void startCamera();
    void pushOledEyeState('idle', 0, 0);

    return () => {
      activeSessionRef.current++;
      scanInFlightRef.current = false;
      stopCamera();
      voiceController.stop();
    };
  }, [isOpen, facingMode]);

  const observeNow = async (manualTrigger = false) => {
    if (!isOpen || !cameraReady || scanInFlightRef.current) return;
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) return;

    scanInFlightRef.current = true;
    setIsScanning(true);

    try {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const imageBase64 = canvas.toDataURL('image/jpeg', 0.72);

      const resp = await fetch('/api/chill/observe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64 }),
      });

      if (!resp.ok || !isOpen) return;
      const data = await resp.json();

      if (typeof data.sceneSummary === 'string' && data.sceneSummary.trim()) {
        setSceneSummary(data.sceneSummary.trim());
      }

      const items: string[] = Array.isArray(data.detectedItems) ? data.detectedItems : [];
      setDetectedItems(items);

      const matched = typeof data.recognizedName === 'string' && data.recognizedName.trim()
        ? data.recognizedName.trim()
        : null;
      setMatchedPerson(matched);
      setFaceDetected(Boolean(data.faceDetected));

      const now = Date.now();
      if (matched) {
        setSpottedFaces((prev) => {
          const rest = prev.filter((p) => p.name.toLowerCase() !== matched.toLowerCase());
          return [{ name: matched, lastSeenAt: now }, ...rest].slice(0, 8);
        });
      }

      void pushOledEyeState(matched ? 'win' : 'idle', 0, 0);

      const remark = typeof data.remark === 'string' ? data.remark.trim() : '';
      if (remark) {
        setLastRemark(remark);
      }

      const itemsKey = items.slice(0, 4).join('|').toLowerCase();
      const hasNewItems = itemsKey.length > 0 && itemsKey !== prevItemsKeyRef.current;
      prevItemsKeyRef.current = itemsKey;

      const lastFaceSpoken = matched ? (lastGreetedFaceAtRef.current.get(matched.toLowerCase()) || 0) : 0;
      const isNewFaceGreeting = Boolean(matched && now - lastFaceSpoken > 35_000);

      if (
        remark &&
        !voiceController.getSpeaking() &&
        (manualTrigger || isNewFaceGreeting || (hasNewItems && now - lastSpokenAtRef.current > 12_000))
      ) {
        if (matched) {
          lastGreetedFaceAtRef.current.set(matched.toLowerCase(), now);
        }
        lastSpokenAtRef.current = now;
        voiceController.speak(remark, { section: 'chill', style: 'soft' });
      }
    } catch {
      // Non-fatal scan error, try next cycle
    } finally {
      scanInFlightRef.current = false;
      setIsScanning(false);
    }
  };

  useEffect(() => {
    if (!isOpen || !cameraReady) return;
    const initialTimer = setTimeout(() => {
      void observeNow(false);
    }, 900);
    const interval = setInterval(() => {
      void observeNow(false);
    }, 4200);

    return () => {
      clearTimeout(initialTimer);
      clearInterval(interval);
    };
  }, [isOpen, cameraReady]);

  const switchCamera = () => {
    setPreferredCameraDeviceId(null);
    setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
  };

  const handleRetryFromClick = (overrideDeviceId?: string | null) => {
    stopCamera();
    prewarmCameraFromClick(facingMode, true, overrideDeviceId);
    void startCamera(overrideDeviceId, true);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/95 backdrop-blur-md flex items-center justify-center p-2.5 sm:p-4 safe-left safe-right safe-top safe-bottom">
      <div className="w-full max-w-4xl h-[94vh] max-h-[600px] bg-neutral-950 border border-white/20 rounded-2xl shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/10 bg-black/70">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-neutral-900 border border-white/15">
              <Coffee className="w-4 h-4 text-white" />
            </div>
            <div>
              <h2 className="text-xs sm:text-sm font-bold text-white tracking-wide flex items-center gap-2">
                <span>Chill Mode</span>
                {isScanning && (
                  <span className="text-[10px] font-mono text-emerald-400 animate-pulse">SCANNING</span>
                )}
              </h2>
              <p className="text-[10px] text-neutral-400">
                Live Surroundings &amp; /faces Recognition
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => void observeNow(true)}
              disabled={!cameraReady || isScanning}
              className="px-2.5 py-1 rounded-lg bg-white text-black hover:bg-neutral-200 disabled:opacity-50 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
            >
              <Scan className="w-3.5 h-3.5" />
              <span>Scan Now</span>
            </button>

            <button
              onClick={() => setSectionMuted('chill', !chillMuted)}
              className={`px-2 py-1 rounded-lg border text-[11px] font-medium flex items-center gap-1 cursor-pointer ${
                chillMuted
                  ? 'bg-neutral-800 border-white/30 text-white'
                  : 'bg-neutral-900 border-white/10 text-neutral-300 hover:text-white'
              }`}
              title="Mute Chill Mode voice"
            >
              {chillMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            </button>

            {hasMultiCam && (
              <button
                onClick={() => {
                  void cycleCameraDevice(streamRef.current).then((next) => {
                    handleRetryFromClick(next?.deviceId || null);
                  });
                }}
                className="px-2 py-1 rounded-lg bg-neutral-900 border border-white/10 text-[11px] text-sky-300 hover:text-white flex items-center gap-1 cursor-pointer"
                title="Cycle webcam device"
              >
                <Camera className="w-3.5 h-3.5" />
              </button>
            )}

            <button
              onClick={switchCamera}
              className="p-1.5 rounded-lg bg-neutral-900 border border-white/10 text-neutral-300 hover:text-white cursor-pointer"
              title="Flip Front/Rear camera"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={onClose}
              className="p-1.5 rounded-lg bg-neutral-900 border border-white/10 text-neutral-300 hover:text-white cursor-pointer"
              title="Exit Chill Mode"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Main Content Grid */}
        <div className="flex-1 grid grid-cols-12 gap-3 p-3 min-h-0 overflow-hidden">
          {/* Left: Live Surroundings Camera Feed */}
          <div className="col-span-12 md:col-span-7 relative rounded-xl border border-white/15 bg-black overflow-hidden flex items-center justify-center min-h-[210px]">
            {cameraError ? (
              <div className="text-center p-5 space-y-3">
                <Camera className="w-9 h-9 text-neutral-500 mx-auto" />
                <p className="text-xs text-neutral-300 max-w-xs">{cameraError}</p>
                <div className="flex items-center justify-center gap-2 flex-wrap">
                  <button
                    data-camera-trigger="true"
                    onClick={() => handleRetryFromClick()}
                    className="px-4 py-1.5 rounded-lg text-xs bg-neutral-800 hover:bg-neutral-700 text-white cursor-pointer"
                  >
                    Retry Camera
                  </button>
                  {isRunningInIframe() && typeof window !== 'undefined' && (
                    <a
                      href={window.location.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-sky-400 hover:bg-sky-300 text-black"
                    >
                      Open in New Tab
                    </a>
                  )}
                </div>
              </div>
            ) : (
              <>
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className="w-full h-full object-cover"
                />

                {!cameraReady && (
                  <div className="absolute inset-0 bg-black/80 flex flex-col items-center justify-center gap-3 p-4 text-center z-10">
                    <Camera className="w-8 h-8 text-neutral-300" />
                    <p className="text-xs text-neutral-300">
                      {cameraConnecting
                        ? 'Starting camera for Chill Mode…'
                        : 'Allow camera access to scan surroundings'}
                    </p>
                    <button
                      data-camera-trigger="true"
                      onClick={() => handleRetryFromClick()}
                      className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-black hover:bg-neutral-200 cursor-pointer"
                    >
                      Allow Camera
                    </button>
                  </div>
                )}

                {/* Overlay Identity Badge */}
                <div className="absolute top-2.5 left-2.5 z-10 flex items-center gap-2">
                  {matchedPerson ? (
                    <div className="px-2.5 py-1 rounded-lg bg-emerald-950/90 border border-emerald-500/60 text-emerald-200 text-xs font-bold flex items-center gap-1.5 shadow-lg">
                      <UserCheck className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Face Matched: {matchedPerson}</span>
                    </div>
                  ) : faceDetected ? (
                    <div className="px-2.5 py-1 rounded-lg bg-neutral-900/90 border border-white/20 text-neutral-200 text-xs font-medium flex items-center gap-1.5">
                      <Eye className="w-3.5 h-3.5 text-neutral-400" />
                      <span>Face detected (not in /faces)</span>
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </div>

          {/* Right: Detected Items, Scene Summary & Recognized Faces */}
          <div className="col-span-12 md:col-span-5 flex flex-col gap-2.5 min-h-0 overflow-y-auto pr-0.5">
            {/* Live Scene Summary */}
            <div className="rounded-xl bg-neutral-900/70 border border-white/10 p-3 space-y-1.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">
                Room Vibe &amp; Observation
              </div>
              <p className="text-xs text-white leading-relaxed">{sceneSummary}</p>
              {lastRemark && (
                <p className="text-[11px] text-neutral-300 italic border-t border-white/10 pt-1.5">
                  “{lastRemark}”
                </p>
              )}
            </div>

            {/* Detected Objects Grid */}
            <div className="rounded-xl bg-neutral-900/70 border border-white/10 p-3 flex-1 min-h-[120px] flex flex-col">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">
                  Detected Items ({detectedItems.length})
                </span>
              </div>

              {detectedItems.length === 0 ? (
                <div className="flex-1 flex items-center justify-center text-xs text-neutral-500 italic">
                  Scanning visible items in frame...
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-1.5 overflow-y-auto">
                  {detectedItems.map((item, idx) => (
                    <div
                      key={`${item}-${idx}`}
                      className="px-2.5 py-2 rounded-lg bg-black/80 border border-white/10 text-xs font-medium text-neutral-100 truncate"
                    >
                      {item}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Recognized Faces Log */}
            <div className="rounded-xl bg-neutral-900/70 border border-white/10 p-3">
              <div className="text-[10px] font-bold uppercase tracking-wider text-neutral-400 mb-1.5">
                Spotted Faces (/faces)
              </div>
              {spottedFaces.length === 0 ? (
                <p className="text-[11px] text-neutral-500">
                  Put named photos (e.g. pranav.png) in laptop /faces folder to recognize automatically.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {spottedFaces.map((f) => (
                    <div
                      key={f.name}
                      className="px-2.5 py-1 rounded-lg bg-emerald-950/60 border border-emerald-700/50 text-[11px] font-semibold text-emerald-200 flex items-center gap-1"
                    >
                      <UserCheck className="w-3 h-3 text-emerald-400" />
                      <span>{f.name}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
