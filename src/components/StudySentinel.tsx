import React, { useState, useEffect, useRef } from 'react';
import {
  ShieldAlert,
  ShieldOff,
  UserCheck,
  Volume2,
  VolumeX,
  UserX,
  Camera,
  PauseCircle,
  Timer,
  Crosshair,
  Server,
  ScanFace,
  Check,
  RefreshCw,
} from 'lucide-react';
import { alertAudioEngine } from '../utils/audioAlert';
import { getMuteState, setSectionMuted, subscribeMutes, voiceController } from '../utils/speech';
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
} from '../utils/cameraManager';

interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  score: number;
  label?: string;
  isRecognized?: boolean;
  distance?: number;
}

type TrackingStatus = 'loading' | 'studying' | 'away' | 'intruder';

interface StudySentinelProps {
  onAlertChange: (isAlert: boolean) => void;
  isAlert: boolean;
  alarmEnabled?: boolean;
  onToggleAlarm?: (enabled: boolean) => void;
  cameraSuspended?: boolean;
  onUserTrack?: (target: { x: number; y: number } | null) => void;
  onProductiveTick?: (seconds: number, isTracking: boolean) => void;
}

export function formatProductiveTime(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hrs > 0) {
    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs
      .toString()
      .padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export const StudySentinel: React.FC<StudySentinelProps> = ({
  onAlertChange,
  isAlert,
  alarmEnabled = true,
  onToggleAlarm,
  cameraSuspended = false,
  onUserTrack,
  onProductiveTick,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioTagRef = useRef<HTMLAudioElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraConnecting, setCameraConnecting] = useState(false);
  const [cameraError, setCameraError] = useState(false);
  const [cameraErrorMsg, setCameraErrorMsg] = useState<string>('');
  const [hasMultiCam, setHasMultiCam] = useState(false);
  const [serverConnected, setServerConnected] = useState(false);
  const [trackingStatus, setTrackingStatus] = useState<TrackingStatus>('loading');
  const [detectedCount, setDetectedCount] = useState<number>(0);
  const [inferenceMs, setInferenceMs] = useState<number>(0);
  const [clearProgress, setClearProgress] = useState<number>(0);

  const [userBox, setUserBox] = useState<NormalizedBox | null>(null);
  const [intruderBox, setIntruderBox] = useState<NormalizedBox | null>(null);
  const [productiveSeconds, setProductiveSeconds] = useState<number>(0);
  const [enrolledCount, setEnrolledCount] = useState<number>(0);
  const [ownerName, setOwnerName] = useState<string>('Pranav');
  const [recognizedUser, setRecognizedUser] = useState<boolean>(false);

  const [isEnrolling, setIsEnrolling] = useState<boolean>(false);
  const [enrollToast, setEnrollToast] = useState<string | null>(null);
  const [audioBlocked, setAudioBlocked] = useState<boolean>(false);
  const [studyMuted, setStudyMuted] = useState<boolean>(() => {
    const m = getMuteState();
    return Boolean(m.globalMuted || m.sectionMutes.study);
  });

  const isAlertRef = useRef<boolean>(isAlert);
  isAlertRef.current = isAlert;
  const awaitingServerReplyRef = useRef<boolean>(false);

  useEffect(() => {
    return subscribeMutes((m) => {
      setStudyMuted(Boolean(m.globalMuted || m.sectionMutes.study));
    });
  }, []);

  // Bind persistent <audio> element to alertAudioEngine & clean up on unmount
  useEffect(() => {
    alertAudioEngine.bindElement(audioTagRef.current);
    return () => {
      alertAudioEngine.stop();
    };
  }, []);

  // Control alarm audio playback strictly based on isAlert AND alarmEnabled AND !studyMuted
  const effectiveAlertModal = isAlert && alarmEnabled;
  useEffect(() => {
    if (isAlert && alarmEnabled && !studyMuted) {
      alertAudioEngine.start().then((played) => {
        setAudioBlocked(!played);
      });
    } else {
      alertAudioEngine.stop();
      setAudioBlocked(false);
    }
  }, [isAlert, alarmEnabled, studyMuted]);

  // Notify Dashboard cleanly outside state updater callbacks
  const isProductive = trackingStatus === 'studying' && !isAlert && cameraActive;
  useEffect(() => {
    onProductiveTick?.(productiveSeconds, isProductive);
  }, [productiveSeconds, isProductive]);

  // Apply detection result sent back from the Laptop Server
  const applyLaptopResult = (result: any) => {
    if (!result) return;
    awaitingServerReplyRef.current = false;

    const status: TrackingStatus = result.trackingStatus || 'away';
    setTrackingStatus(status);
    setDetectedCount(result.detectedCount || 0);
    setUserBox(result.userBox || null);
    setIntruderBox(result.intruderBox || null);
    setInferenceMs(result.inferenceMs || 0);
    setClearProgress(result.clearProgress || 0);
    if (typeof result.enrolledCount === 'number') setEnrolledCount(result.enrolledCount);
    if (typeof result.ownerName === 'string') setOwnerName(result.ownerName);
    if (typeof result.recognizedUser === 'boolean') setRecognizedUser(result.recognizedUser);

    if (typeof result.productiveSeconds === 'number') {
      setProductiveSeconds(result.productiveSeconds);
    }

    if (result.userBox && status === 'studying') {
      onUserTrack?.({
        x: (result.userBox.cx - 0.5) * 2,
        y: (result.userBox.cy - 0.5) * 2,
      });
    } else if (status === 'away') {
      onUserTrack?.(null);
    }

    const nextAlert = Boolean(result.isAlert);
    if (nextAlert !== isAlertRef.current) {
      onAlertChange(nextAlert);
    }
  };

  // Connect WebSocket to the Laptop Server (/ws/sentinel?role=iphone)
  useEffect(() => {
    let closedByUnmount = false;
    let reconnectTimer: any;

    const connectWs = () => {
      if (closedByUnmount) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws/sentinel?role=iphone`;

      try {
        const ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';

        ws.onopen = () => {
          setServerConnected(true);
          awaitingServerReplyRef.current = false;
        };

        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === 'sentinel_result') {
              applyLaptopResult(msg.data);
            } else if (msg.type === 'speak_on_iphone' && msg.text) {
              voiceController.speak(String(msg.text), { section: 'study' });
            } else if (msg.type === 'state_sync' && msg.data) {
              if (typeof msg.data.enrolledCount === 'number') {
                setEnrolledCount(msg.data.enrolledCount);
              }
              if (typeof msg.data.ownerName === 'string') {
                setOwnerName(msg.data.ownerName);
              }
            }
          } catch {
            // Ignore
          }
        };

        ws.onclose = () => {
          setServerConnected(false);
          wsRef.current = null;
          if (!closedByUnmount) {
            reconnectTimer = setTimeout(connectWs, 1500);
          }
        };

        ws.onerror = () => {
          ws.close();
        };

        wsRef.current = ws;
      } catch {
        reconnectTimer = setTimeout(connectWs, 2000);
      }
    };

    connectWs();

    return () => {
      closedByUnmount = true;
      clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, []);

  // Keep webcam stream permanently attached to the videoRef with playsInline for iOS Standalone PWA
  const ensureVideoStreamAttached = () => {
    if (videoRef.current && streamRef.current) {
      attachStreamToVideo(videoRef.current, streamRef.current);
    }
  };

  const startSentinelCamera = async (overrideDeviceId?: string | null) => {
    setCameraConnecting(true);
    setCameraError(false);
    setCameraErrorMsg('');
    detachVideoElement(videoRef.current);
    if (streamRef.current) {
      releaseCameraStream(streamRef.current);
      streamRef.current = null;
    }
    prewarmCameraFromClick('user', true, overrideDeviceId);
    try {
      const stream = await acquireCameraStream({
        facingMode: 'user',
        deviceId: overrideDeviceId,
        width: 1280,
        height: 720,
        priority: 'foreground',
      });
      streamRef.current = stream;
      setCameraActive(true);
      setCameraError(false);
      setCameraErrorMsg('');
      attachStreamToVideo(videoRef.current, stream, {
        onTrackEnded: () => {
          setCameraActive(false);
          setCameraError(true);
          setCameraErrorMsg('Webcam stopped unexpectedly — tap Retry Cam.');
        },
      });
      void listVideoInputDevices().then((cams) => setHasMultiCam(cams.length > 1));
    } catch (err) {
      if (isCameraAbortError(err)) return;
      console.info('Live Sentinel camera unavailable:', err);
      setCameraError(true);
      setCameraErrorMsg(formatCameraError(err));
      setCameraActive(false);
      setTrackingStatus('away');
    } finally {
      setCameraConnecting(false);
    }
  };

  // Start live device webcam feed (suspends cleanly when GameMode or CameraViewfinder needs camera)
  useEffect(() => {
    if (cameraSuspended) {
      detachVideoElement(videoRef.current);
      if (streamRef.current) {
        releaseCameraStream(streamRef.current);
        streamRef.current = null;
      }
      setCameraActive(false);
      setCameraConnecting(false);
      return;
    }

    let isMounted = true;
    setCameraConnecting(true);

    const initCamera = async (attempt = 0) => {
      try {
        const stream = await acquireCameraStream({
          facingMode: 'user',
          width: 1280,
          height: 720,
          priority: 'foreground',
        });

        if (!isMounted) {
          releaseCameraStream(stream);
          return;
        }

        streamRef.current = stream;
        setCameraActive(true);
        setCameraConnecting(false);
        setCameraError(false);
        setCameraErrorMsg('');
        attachStreamToVideo(videoRef.current, stream, {
          onTrackEnded: () => {
            if (isMounted) {
              setCameraActive(false);
              setCameraError(true);
              setCameraErrorMsg('Webcam stopped unexpectedly — tap Retry Cam.');
            }
          },
        });
        void listVideoInputDevices().then((cams) => {
          if (isMounted) setHasMultiCam(cams.length > 1);
        });
      } catch (err) {
        if (!isMounted || isCameraAbortError(err)) {
          if (isMounted) setCameraConnecting(false);
          return;
        }
        const name = (err as { name?: string })?.name || '';
        if (attempt === 0 && (name === 'NotReadableError' || name === 'TrackStartError')) {
          setTimeout(() => {
            if (isMounted) void initCamera(1);
          }, 650);
          return;
        }
        console.info('Live Sentinel camera unavailable:', err);
        setCameraConnecting(false);
        setCameraError(true);
        setCameraErrorMsg(formatCameraError(err));
        setCameraActive(false);
        setTrackingStatus('away');
      }
    };

    void initCamera(0);

    return () => {
      isMounted = false;
      detachVideoElement(videoRef.current);
      if (streamRef.current) {
        releaseCameraStream(streamRef.current);
        streamRef.current = null;
      }
    };
  }, [cameraSuspended]);

  useEffect(() => {
    ensureVideoStreamAttached();
  }, [isAlert]);

  // Stream crisp 384x216 JPEG frames from iPhone camera -> Laptop Server for Face Detection & Recognition
  useEffect(() => {
    if (!cameraActive) return;

    if (!captureCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = 384;
      c.height = 216;
      captureCanvasRef.current = c;
    }

    const interval = setInterval(() => {
      ensureVideoStreamAttached();
      const video = videoRef.current;
      const canvas = captureCanvasRef.current;
      if (!video || !canvas || video.readyState < 2 || video.videoWidth === 0) return;
      if (awaitingServerReplyRef.current) return;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, 384, 216);

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        awaitingServerReplyRef.current = true;
        setTimeout(() => {
          awaitingServerReplyRef.current = false;
        }, 1400);

        canvas.toBlob(
          (blob) => {
            if (!blob || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
              awaitingServerReplyRef.current = false;
              return;
            }
            blob.arrayBuffer().then((buf) => {
              if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                wsRef.current.send(buf);
              }
            });
          },
          'image/jpeg',
          0.72
        );
      } else {
        awaitingServerReplyRef.current = true;
        const dataUrl = canvas.toDataURL('image/jpeg', 0.68);
        fetch('/api/sentinel/frame', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageBase64: dataUrl }),
        })
          .then((r) => r.json())
          .then((res) => applyLaptopResult(res))
          .catch(() => {
            awaitingServerReplyRef.current = false;
          });
      }
    }, 240);

    return () => clearInterval(interval);
  }, [cameraActive]);

  const enrollMyFace = async () => {
    await alertAudioEngine.unlock();
    if (!videoRef.current || !captureCanvasRef.current) return;

    setIsEnrolling(true);
    setEnrollToast('Scanning Face...');

    try {
      const ctx = captureCanvasRef.current.getContext('2d');
      let imageBase64: string | undefined;
      if (ctx && videoRef.current.readyState >= 2) {
        ctx.drawImage(videoRef.current, 0, 0, 384, 216);
        imageBase64 = captureCanvasRef.current.toDataURL('image/jpeg', 0.85);
      }

      const resp = await fetch('/api/sentinel/enroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: ownerName || 'Pranav', imageBase64 }),
      });
      const data = await resp.json();
      if (data.snapshot) applyLaptopResult(data.snapshot);
      setEnrollToast(data.ok ? `Face ID Saved (${data.enrolledCount})` : data.message || 'Look at cam');
    } catch {
      setEnrollToast('Enrollment failed');
    } finally {
      setIsEnrolling(false);
      setTimeout(() => setEnrollToast(null), 2600);
    }
  };

  const startManualAlert = async () => {
    await alertAudioEngine.unlock();
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'alert', active: true }));
    } else {
      fetch('/api/sentinel/alert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: true }),
      })
        .then((r) => r.json())
        .then(applyLaptopResult)
        .catch(() => {});
    }
    onAlertChange(true);
    setTrackingStatus('intruder');
    setIntruderBox({
      x: 0.34,
      y: 0.22,
      w: 0.32,
      h: 0.42,
      cx: 0.5,
      cy: 0.43,
      score: 0.99,
      label: 'Intruder Alert',
    });
    const played = await alertAudioEngine.start();
    setAudioBlocked(!played);
  };

  const stopAlert = () => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'alert', active: false }));
    } else {
      fetch('/api/sentinel/alert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: false }),
      })
        .then((r) => r.json())
        .then(applyLaptopResult)
        .catch(() => {});
    }
    onAlertChange(false);
    setIntruderBox(null);
    alertAudioEngine.stop();
    setAudioBlocked(false);
  };

  const handleUnblockAudio = async () => {
    await alertAudioEngine.unlock();
    const played = await alertAudioEngine.start();
    setAudioBlocked(!played);
  };

  const studyCmdHandlersRef = useRef({
    enrollMyFace,
    startManualAlert,
    stopAlert,
  });
  studyCmdHandlersRef.current = {
    enrollMyFace,
    startManualAlert,
    stopAlert,
  };

  useEffect(() => {
    const handleCmd = (cmd: { action?: string; ts?: number } | null) => {
      if (!cmd) return;
      if (cmd.action === 'ENROLL_FACE') {
        void studyCmdHandlersRef.current.enrollMyFace();
      } else if (cmd.action === 'TEST_ALERT') {
        void studyCmdHandlersRef.current.startManualAlert();
      } else if (cmd.action === 'DISMISS_ALERT') {
        studyCmdHandlersRef.current.stopAlert();
      }
    };

    const pending = (window as unknown as { __solPendingCmd?: { action?: string; ts?: number } }).__solPendingCmd;
    if (pending && typeof pending.ts === 'number' && Date.now() - pending.ts < 1500) {
      handleCmd(pending);
    }

    const onCustom = (e: Event) => {
      handleCmd((e as CustomEvent).detail);
    };
    window.addEventListener('sol-chest-command', onCustom);
    return () => window.removeEventListener('sol-chest-command', onCustom);
  }, []);

  // Smooth zoom & pan transform locked onto the other person's face during Alert
  const getZoomTransformStyle = (): React.CSSProperties => {
    if (!isAlert || !intruderBox) {
      return {
        transform: 'scale(1) translate(0%, 0%)',
        transformOrigin: 'center center',
      };
    }

    const zoomScale = Math.min(3.1, Math.max(2.1, 0.36 / Math.max(intruderBox.w, 0.11)));
    const maxShiftPct = ((zoomScale - 1) / (2 * zoomScale)) * 100;
    const rawTxPct = (0.5 - intruderBox.cx) * 100;
    const rawTyPct = (0.5 - intruderBox.cy) * 100;

    const txPct = Math.max(-maxShiftPct, Math.min(maxShiftPct, rawTxPct));
    const tyPct = Math.max(-maxShiftPct, Math.min(maxShiftPct, rawTyPct));

    return {
      transform: `scale(${zoomScale.toFixed(2)}) translate(${txPct.toFixed(2)}%, ${tyPct.toFixed(2)}%)`,
      transformOrigin: 'center center',
    };
  };

  return (
    <>
      {/* Persistent DOM <audio> tag for iOS Safari / Standalone PWA alarm unlocking */}
      <audio ref={audioTagRef} src="/jaldi_hato_loop.mp3" loop preload="auto" playsInline className="hidden" />

      <div
        className={
          effectiveAlertModal
            ? 'fixed inset-0 z-50 bg-black/95 flex flex-col items-center justify-between p-2 sm:p-4 animate-fade-in safe-left safe-right safe-top safe-bottom'
            : 'relative z-20 glass-panel rounded-2xl p-2 sm:p-2.5 border border-neutral-800 bg-neutral-950/80 glow-silver w-full max-w-[240px] sm:max-w-[270px] flex flex-col gap-1.5 shadow-xl transition-all hover:border-neutral-700'
        }
      >
        {effectiveAlertModal && (
          <>
            <div className="absolute inset-0 pointer-events-none border-8 border-red-600 animate-pulse glow-red" />
            <div className="absolute inset-0 pointer-events-none bg-radial from-transparent via-red-950/40 to-red-900/60" />

            <div className="relative z-20 w-full max-w-4xl flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-red-950/90 border border-red-500 rounded-2xl mb-1 glow-red">
              <div className="flex items-center gap-3">
                <span className="p-1.5 rounded-full bg-red-600 text-white animate-bounce">
                  <ShieldAlert className="w-5 h-5 stroke-[2.5]" />
                </span>
                <div>
                  <h2 className="text-xs sm:text-sm font-black tracking-widest text-white uppercase font-mono animate-pulse">
                    {intruderBox?.label === 'Stranger'
                      ? 'UNRECOGNIZED PERSON // FACE ID MISMATCH'
                      : 'OTHER PERSON DETECTED // LAPTOP AI ZOOM LOCK'}
                  </h2>
                  <p className="text-[11px] font-bold text-red-200 tracking-wide font-mono flex items-center gap-1.5">
                    <Volume2 className="w-3.5 h-3.5 animate-ping" />
                    AUDIO LOOP: "JALDI WAHA SE HATO!" • TIME PAUSED
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {audioBlocked && (
                  <button
                    onClick={handleUnblockAudio}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-400 text-black font-black animate-bounce text-xs uppercase cursor-pointer"
                  >
                    <Volume2 className="w-4 h-4" />
                    <span>Tap to Unmute Siren</span>
                  </button>
                )}

                <button
                  onClick={stopAlert}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-white text-red-700 font-extrabold hover:bg-red-100 active:scale-95 transition-all text-xs uppercase tracking-wider shadow-lg glow-red cursor-pointer"
                >
                  <UserX className="w-4 h-4" />
                  <span>Intruder Left</span>
                </button>
              </div>
            </div>
          </>
        )}

        {!effectiveAlertModal && (
          <div className="flex items-center justify-between text-[10px] font-mono w-full gap-1">
            <div className="flex items-center gap-1.5 text-neutral-300 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  trackingStatus === 'studying'
                    ? 'bg-emerald-400 animate-ping'
                    : trackingStatus === 'away'
                    ? 'bg-amber-400'
                    : 'bg-neutral-400 animate-pulse'
                }`}
              />
              <span className="font-bold tracking-wider uppercase text-white truncate">
                {isAlert && !alarmEnabled
                  ? 'Stranger (Alarm Off)'
                  : trackingStatus === 'studying'
                  ? recognizedUser
                    ? `${ownerName} Verified`
                    : 'Tracking You'
                  : trackingStatus === 'away'
                  ? 'Out of Frame'
                  : 'Face AI...'}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={() => setSectionMuted('study', !studyMuted)}
                className={`px-1.5 py-0.5 rounded text-[9px] font-bold transition-all cursor-pointer flex items-center border ${
                  studyMuted
                    ? 'bg-red-950/70 border-red-700 text-red-300'
                    : 'bg-neutral-900 border-neutral-700 text-neutral-300 hover:text-white'
                }`}
                title={studyMuted ? 'Unmute Study Voice' : 'Mute Study Voice'}
              >
                {studyMuted ? <VolumeX className="w-2.5 h-2.5" /> : <Volume2 className="w-2.5 h-2.5" />}
              </button>

              {onToggleAlarm && (
                <button
                  onClick={() => {
                    const next = !alarmEnabled;
                    onToggleAlarm(next);
                    if (!next) {
                      alertAudioEngine.stop();
                    }
                  }}
                  className={`px-1.5 py-0.5 rounded text-[9px] font-bold transition-all cursor-pointer flex items-center gap-0.5 border ${
                    alarmEnabled
                      ? 'bg-amber-950/70 border-amber-600/70 text-amber-200'
                      : 'bg-neutral-900 border-neutral-700 text-neutral-400'
                  }`}
                  title="Turn Jaldi Waha Se Hato Alarm ON/OFF"
                >
                  {alarmEnabled ? <ShieldAlert className="w-2.5 h-2.5" /> : <ShieldOff className="w-2.5 h-2.5" />}
                  <span>{alarmEnabled ? 'Hato:ON' : 'Hato:OFF'}</span>
                </button>
              )}

              <button
                onClick={enrollMyFace}
                disabled={!cameraActive || isEnrolling}
                className={`px-1.5 py-0.5 rounded text-[9px] font-bold transition-all active:scale-95 cursor-pointer flex items-center gap-0.5 border ${
                  enrolledCount > 0
                    ? 'bg-emerald-950/80 border-emerald-700 text-emerald-300 hover:bg-emerald-900'
                    : 'bg-white text-black border-white hover:bg-neutral-200 animate-pulse'
                }`}
                title="Enroll your Face ID on the Server"
              >
                {enrolledCount > 0 ? <Check className="w-2.5 h-2.5" /> : <ScanFace className="w-2.5 h-2.5" />}
                <span>{enrolledCount > 0 ? 'Face' : 'Enroll'}</span>
              </button>

              {hasMultiCam && (
                <button
                  onClick={() => {
                    void cycleCameraDevice(streamRef.current).then((next) => {
                      void startSentinelCamera(next?.deviceId || null);
                    });
                  }}
                  className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-neutral-900 border border-neutral-700 text-sky-300 hover:text-white cursor-pointer flex items-center"
                  title="Switch Webcam"
                >
                  <RefreshCw className="w-2.5 h-2.5" />
                </button>
              )}

              {alarmEnabled && (
                <button
                  onClick={startManualAlert}
                  className="px-1.5 py-0.5 rounded text-[9px] bg-red-600/90 hover:bg-red-500 text-white font-bold tracking-tight transition-all active:scale-95 cursor-pointer"
                  title="Test Intruder Alarm"
                >
                  Test
                </button>
              )}
            </div>
          </div>
        )}

        {/* PERSISTENT SINGLE VIDEO & ZOOM STAGE */}
        <div
          className={
            effectiveAlertModal
              ? 'relative w-full max-w-3xl aspect-video max-h-[78vh] bg-neutral-900 rounded-3xl overflow-hidden border-4 border-red-600 shadow-2xl flex items-center justify-center glow-red'
              : 'relative w-full aspect-video max-h-[92px] bg-neutral-900 rounded-xl overflow-hidden border border-neutral-800 flex items-center justify-center'
          }
        >
          <div
            className="relative w-full h-full transition-transform duration-300 ease-out flex items-center justify-center"
            style={getZoomTransformStyle()}
          >
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              onLoadedMetadata={ensureVideoStreamAttached}
              className={`w-full h-full object-cover ${
                effectiveAlertModal ? 'filter contrast-125 saturate-150 brightness-105' : ''
              }`}
            />

            {!effectiveAlertModal && userBox && trackingStatus === 'studying' && (
              <div
                className="absolute pointer-events-none border border-emerald-400/90 rounded-sm transition-all duration-150"
                style={{
                  left: `${userBox.x * 100}%`,
                  top: `${userBox.y * 100}%`,
                  width: `${userBox.w * 100}%`,
                  height: `${userBox.h * 100}%`,
                }}
              >
                <span className="absolute -top-3.5 left-0 px-1 bg-emerald-500 text-black text-[7px] font-mono font-bold rounded-xs uppercase">
                  {userBox.label || 'YOU'}
                </span>
              </div>
            )}

            {effectiveAlertModal && intruderBox && (
              <div
                className="absolute pointer-events-none transition-all duration-200 flex items-center justify-center"
                style={{
                  left: `${intruderBox.x * 100}%`,
                  top: `${intruderBox.y * 100}%`,
                  width: `${intruderBox.w * 100}%`,
                  height: `${intruderBox.h * 100}%`,
                }}
              >
                <div className="absolute -inset-2 border-2 border-red-500 rounded-md glow-red animate-pulse" />
                <div className="w-3 h-3 rounded-full bg-red-500/80 border border-white animate-ping" />
                <span className="absolute -bottom-5 px-1.5 py-0.5 rounded bg-red-600 text-white text-[8px] font-mono font-black tracking-wider whitespace-nowrap shadow">
                  {intruderBox.label === 'Stranger' ? 'STRANGER LOCKED' : 'INTRUDER LOCKED'}
                </span>
              </div>
            )}
          </div>

          {enrollToast && !effectiveAlertModal && (
            <div className="absolute inset-x-2 top-1/2 -translate-y-1/2 z-20 px-2 py-1 rounded-lg bg-black/90 border border-white/40 text-center text-[10px] font-mono font-bold text-white shadow-lg">
              {enrollToast}
            </div>
          )}

          {!cameraActive && !cameraError && (
            <button
              data-camera-trigger="true"
              onClick={() => void startSentinelCamera()}
              className="absolute inset-0 bg-neutral-950/85 flex flex-col items-center justify-center text-center p-2 cursor-pointer gap-1 z-10"
            >
              <Camera className="w-4 h-4 text-white animate-pulse" />
              <span className="text-[9px] font-mono font-bold text-white underline">
                {cameraConnecting ? 'Starting Live Cam (Allow Popup)…' : 'Tap to Allow Camera'}
              </span>
            </button>
          )}

          {cameraError && (
            <div className="absolute inset-0 bg-neutral-950/95 flex flex-col items-center justify-center text-center p-1.5 gap-1 z-20 overflow-y-auto">
              <div className="flex items-center gap-1.5 flex-wrap justify-center">
                <button
                  data-camera-trigger="true"
                  onClick={() => void startSentinelCamera()}
                  className="px-2 py-0.5 rounded bg-white text-black text-[9px] font-mono font-bold hover:bg-neutral-200 cursor-pointer"
                >
                  Retry Cam
                </button>
                {isRunningInIframe() && typeof window !== 'undefined' && (
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2 py-0.5 rounded bg-sky-400 text-black text-[9px] font-mono font-bold hover:bg-sky-300"
                  >
                    Open Tab
                  </a>
                )}
              </div>
              {cameraErrorMsg && (
                <span className="text-[8px] font-mono text-neutral-300 leading-tight px-1 break-words">
                  {cameraErrorMsg}
                </span>
              )}
            </div>
          )}

          {!effectiveAlertModal && (
            <>
              <div className="absolute inset-0 pointer-events-none border border-white/10 rounded-xl">
                <div className="absolute top-1 left-1 w-2 h-2 border-t border-l border-white/60" />
                <div className="absolute top-1 right-1 w-2 h-2 border-t border-r border-white/60" />
                <div className="absolute bottom-1 left-1 w-2 h-2 border-b border-l border-white/60" />
                <div className="absolute bottom-1 right-1 w-2 h-2 border-b border-r border-white/60" />
              </div>

              <div className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/80 text-[8px] font-mono text-neutral-300 flex items-center gap-1 border border-neutral-800">
                <Server className={`w-2.5 h-2.5 ${serverConnected ? 'text-emerald-400' : 'text-amber-400'}`} />
                <span>{serverConnected ? `Face AI ${inferenceMs}ms` : 'Syncing'}</span>
              </div>

              <div
                className={`absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/85 text-[8px] font-mono flex items-center gap-1 border ${
                  trackingStatus === 'studying'
                    ? 'text-emerald-300 border-emerald-800/60'
                    : 'text-amber-300 border-amber-800/60'
                }`}
              >
                {trackingStatus === 'studying' ? (
                  <>
                    <UserCheck className="w-2.5 h-2.5" />
                    <span>{recognizedUser ? 'Face Match' : 'Studying'}</span>
                  </>
                ) : (
                  <>
                    <PauseCircle className="w-2.5 h-2.5" />
                    <span>Away • Paused</span>
                  </>
                )}
              </div>
            </>
          )}

          {effectiveAlertModal && (
            <>
              <div className="absolute inset-0 pointer-events-none bg-red-600/15 mix-blend-screen" />
              <div className="absolute top-3 right-3 z-20 flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-red-950/90 border border-red-500 text-[10px] font-mono font-bold text-red-100">
                <Crosshair className="w-3.5 h-3.5 text-red-400 animate-spin" />
                <span>FACE ZOOM LOCK</span>
              </div>

              <div className="absolute bottom-3 left-4 z-20 flex items-center gap-2 bg-black/85 px-3 py-1 rounded-lg border border-red-500/50">
                <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-ping" />
                <span className="text-[11px] font-mono text-red-200">
                  {clearProgress > 0
                    ? `Intruder leaving... calming down (${clearProgress}%)`
                    : `${detectedCount >= 2 ? `${detectedCount} faces in frame` : 'Unrecognized person locked'} — zooming`}
                </span>
              </div>
            </>
          )}
        </div>

        {!effectiveAlertModal && (
          <div className="flex items-center justify-between text-[9px] text-neutral-400 font-mono w-full px-0.5">
            <div className="flex items-center gap-1 text-neutral-300">
              <Timer
                className={`w-3 h-3 ${
                  trackingStatus === 'studying' ? 'text-emerald-400' : 'text-amber-400'
                }`}
              />
              <span>Productive:</span>
            </div>
            <span
              className={`font-bold tabular-nums ${
                trackingStatus === 'studying' ? 'text-white' : 'text-amber-300'
              }`}
            >
              {formatProductiveTime(productiveSeconds)}{' '}
              {trackingStatus === 'away' ? '(Paused)' : ''}
            </span>
          </div>
        )}
      </div>
    </>
  );
};
