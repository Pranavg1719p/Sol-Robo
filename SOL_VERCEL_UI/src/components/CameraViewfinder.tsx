import React, { useEffect, useRef, useState } from 'react';
import { Camera, X, RefreshCw, Eye, Mic, MicOff } from 'lucide-react';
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
import { speechRecognizer, voiceController } from '../utils/speech';

interface CameraViewfinderProps {
  isOpen: boolean;
  onClose: () => void;
  onCaptureImage: (base64Image: string, spokenQuestion?: string) => void;
  isAnalyzing?: boolean;
}

const PURE_TRIGGER_WORDS = new Set([
  'photo',
  'click',
  'click photo',
  'take photo',
  'capture',
  'snap',
  'photo lo',
  'photo khicho',
]);

export const CameraViewfinder: React.FC<CameraViewfinderProps> = ({
  isOpen,
  onClose,
  onCaptureImage,
  isAnalyzing = false,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraConnecting, setCameraConnecting] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [hasMultiCam, setHasMultiCam] = useState(false);

  const [micActive, setMicActive] = useState(false);
  const [micWaiting, setMicWaiting] = useState(false);
  const [heardTranscript, setHeardTranscript] = useState('');

  const activeSessionRef = useRef<number>(0);
  const voiceCaptureLockRef = useRef<boolean>(false);
  const isAnalyzingRef = useRef<boolean>(isAnalyzing);
  isAnalyzingRef.current = isAnalyzing;

  useEffect(() => {
    if (!isAnalyzing) {
      voiceCaptureLockRef.current = false;
    }
  }, [isAnalyzing]);

  useEffect(() => {
    if (!isOpen) {
      activeSessionRef.current++;
      voiceCaptureLockRef.current = false;
      stopCamera();
      speechRecognizer.stop();
      setCameraReady(false);
      setCameraConnecting(false);
      setMicActive(false);
      setMicWaiting(false);
      setHeardTranscript('');
      return;
    }

    void startCamera();

    return () => {
      activeSessionRef.current++;
      stopCamera();
    };
  }, [isOpen, facingMode]);

  const startVoiceInCam = () => {
    if (!speechRecognizer.isSupported()) return;
    speechRecognizer.setWakeWordActive(false);
    speechRecognizer.setCallbacks(
      (transcript, isFinal) => {
        const clean = transcript.trim();
        if (!clean) return;
        setHeardTranscript(clean);

        if (!isFinal) return;
        const lower = clean.toLowerCase();

        if (
          lower === 'close' ||
          lower === 'exit' ||
          lower === 'back' ||
          lower.includes('band karo') ||
          lower.includes('close camera')
        ) {
          voiceController.speak('Camera band kar raha hoon.');
          onClose();
          return;
        }

        if (lower.includes('switch camera') || lower.includes('flip') || lower.includes('palto')) {
          switchCamera();
          return;
        }

        if (!isAnalyzingRef.current && !voiceCaptureLockRef.current && clean.length >= 2) {
          voiceCaptureLockRef.current = true;
          speechRecognizer.pause();
          const spokenQuestion = PURE_TRIGGER_WORDS.has(lower) ? undefined : clean;
          captureFrame(spokenQuestion);
        }
      },
      () => {
        setMicActive(false);
      },
      (listening) => {
        setMicActive(listening);
      }
    );
    speechRecognizer.start(true);
  };

  // Auto-enable mic 2.5 seconds after camera preview becomes ready so user can speak e.g. "bro ye kya hai bata"
  useEffect(() => {
    if (!isOpen || !cameraReady || !speechRecognizer.isSupported()) {
      setMicWaiting(false);
      return;
    }

    setMicWaiting(true);
    const timer = setTimeout(() => {
      setMicWaiting(false);
      startVoiceInCam();
    }, 2500);

    return () => {
      clearTimeout(timer);
      setMicWaiting(false);
      speechRecognizer.stop();
      setMicActive(false);
    };
  }, [isOpen, cameraReady]);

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
        width: 1280,
        height: 720,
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
            setCameraError('Camera disconnected — tap Retry Camera.');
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

  const stopCamera = () => {
    detachVideoElement(videoRef.current);
    if (streamRef.current) {
      releaseCameraStream(streamRef.current);
      streamRef.current = null;
    }
  };

  const captureFrame = (spokenQuestion?: string) => {
    if (!videoRef.current || isAnalyzingRef.current) return;
    const video = videoRef.current;
    if (video.videoWidth === 0 || video.videoHeight === 0) return;

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    speechRecognizer.stop();
    setMicActive(false);
    onCaptureImage(dataUrl, spokenQuestion);
  };

  const switchCamera = () => {
    setPreferredCameraDeviceId(null);
    setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
  };

  const handleRetryFromClick = (overrideDeviceId?: string | null) => {
    stopCamera();
    prewarmCameraFromClick(facingMode, true, overrideDeviceId);
    void startCamera(overrideDeviceId, true);
  };

  const toggleMic = () => {
    if (!speechRecognizer.isSupported()) return;
    if (micActive) {
      speechRecognizer.stop();
      setMicActive(false);
    } else {
      startVoiceInCam();
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex items-center justify-center p-3 animate-fade-in safe-left safe-right safe-top safe-bottom">
      <div className="relative w-full max-w-2xl h-[92vh] max-h-[420px] bg-neutral-950 rounded-2xl border border-white/20 overflow-hidden flex flex-col justify-between shadow-2xl">
        {/* Top HUD Bar */}
        <div className="relative z-10 flex items-center justify-between px-4 py-2.5 bg-gradient-to-b from-black/85 to-transparent">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-white glow-silver animate-ping" />
            <span className="text-xs font-semibold tracking-wider uppercase text-neutral-200 flex items-center gap-1.5">
              <Eye className="w-3.5 h-3.5" />
              SOL Smart Cam
            </span>
          </div>

          <div className="flex items-center gap-2">
            {speechRecognizer.isSupported() && (
              <button
                onClick={toggleMic}
                className={`px-2.5 py-1 rounded-full text-[10px] font-semibold border transition-all cursor-pointer flex items-center gap-1 ${
                  micActive
                    ? 'bg-white text-black border-white'
                    : 'bg-black/60 border-white/15 text-neutral-300 hover:text-white'
                }`}
                title="Toggle Hands-Free Mic"
              >
                {micActive ? <Mic className="w-3 h-3 animate-pulse" /> : <MicOff className="w-3 h-3" />}
                <span>{micActive ? 'Mic ON' : micWaiting ? 'Mic 2s…' : 'Mic OFF'}</span>
              </button>
            )}

            {hasMultiCam && (
              <button
                onClick={() => {
                  void cycleCameraDevice(streamRef.current).then((next) => {
                    handleRetryFromClick(next?.deviceId || null);
                  });
                }}
                className="px-2 py-1 rounded-full bg-black/60 hover:bg-neutral-800 text-[10px] font-mono text-sky-300 hover:text-white transition-all cursor-pointer flex items-center gap-1"
                title="Cycle webcam device"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>Cam</span>
              </button>
            )}
            <button
              onClick={switchCamera}
              className="p-1.5 rounded-full bg-black/60 hover:bg-neutral-800 text-neutral-300 hover:text-white transition-all cursor-pointer"
              title="Flip Front/Rear camera"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-full bg-black/60 hover:bg-neutral-800 text-neutral-300 hover:text-white transition-all cursor-pointer"
              title="Close camera"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Video feed & Scanner HUD */}
        <div className="relative flex-1 w-full h-full flex items-center justify-center overflow-hidden bg-black">
          {cameraError ? (
            <div className="text-center p-6 space-y-3">
              <Camera className="w-10 h-10 text-neutral-500 mx-auto" />
              <p className="text-xs text-neutral-300 max-w-xs">{cameraError}</p>
              <div className="flex items-center justify-center gap-2 flex-wrap">
                <button
                  data-camera-trigger="true"
                  onClick={() => handleRetryFromClick()}
                  className="px-4 py-1.5 rounded-lg text-xs bg-neutral-800 hover:bg-neutral-700 text-white transition-all cursor-pointer"
                >
                  Retry Camera
                </button>
                {isRunningInIframe() && typeof window !== 'undefined' && (
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-sky-400 hover:bg-sky-300 text-black transition-all"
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

              {/* HUD Reticle Corners */}
              <div className="absolute inset-8 pointer-events-none">
                <div className="absolute top-0 left-0 w-8 h-8 border-t-2 border-l-2 border-white glow-svg-silver" />
                <div className="absolute top-0 right-0 w-8 h-8 border-t-2 border-r-2 border-white glow-svg-silver" />
                <div className="absolute bottom-0 left-0 w-8 h-8 border-b-2 border-l-2 border-white glow-svg-silver" />
                <div className="absolute bottom-0 right-0 w-8 h-8 border-b-2 border-r-2 border-white glow-svg-silver" />
              </div>

              {heardTranscript && (
                <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 px-3 py-1 rounded-lg bg-black/80 border border-white/20 text-[11px] text-white max-w-[85%] truncate">
                  “{heardTranscript}”
                </div>
              )}

              {!cameraReady && (
                <div className="absolute inset-0 bg-black/75 flex flex-col items-center justify-center gap-3 z-20 p-4 text-center">
                  <Camera className="w-8 h-8 text-neutral-300" />
                  <p className="text-xs text-neutral-300">
                    {cameraConnecting
                      ? 'Starting live device camera — allow browser popup if shown'
                      : "Allow camera permission if prompt didn't appear"}
                  </p>
                  <button
                    data-camera-trigger="true"
                    onClick={() => handleRetryFromClick()}
                    className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-black hover:bg-neutral-200 transition-all cursor-pointer"
                  >
                    Allow Camera
                  </button>
                </div>
              )}

              {isAnalyzing && (
                <div className="absolute inset-0 bg-black/65 backdrop-blur-xs flex flex-col items-center justify-center space-y-2 z-20">
                  <div className="w-8 h-8 border-2 border-white border-t-transparent rounded-full animate-spin glow-silver" />
                  <p className="text-xs font-medium text-white tracking-wider glow-text-silver">
                    Checking /faces &amp; inspecting photo…
                  </p>
                </div>
              )}
            </>
          )}
        </div>

        {/* Bottom Control Bar */}
        <div className="relative z-10 flex items-center justify-between gap-2 px-4 py-2.5 bg-gradient-to-t from-black/95 to-transparent">
          <span className="text-[11px] text-neutral-400 truncate">
            {isAnalyzing
              ? 'Analyzing photo + identity…'
              : micActive
              ? 'Say e.g. "bro ye kya hai bata" or tap Click Photo'
              : micWaiting
              ? 'Mic starting in 2s — or tap Click Photo'
              : 'Point camera & tap Click Photo'}
          </span>

          <button
            onClick={() => captureFrame()}
            disabled={isAnalyzing || !cameraReady}
            className="flex items-center gap-2 px-4 py-1.5 rounded-full text-xs font-semibold bg-white text-black hover:bg-neutral-200 active:scale-95 transition-all shadow-lg glow-silver disabled:opacity-50 cursor-pointer shrink-0"
          >
            <Camera className="w-3.5 h-3.5" />
            <span>Click Photo</span>
          </button>
        </div>
      </div>
    </div>
  );
};
