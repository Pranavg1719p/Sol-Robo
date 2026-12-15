import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Crosshair,
  Gamepad2,
  Zap,
  Volume2,
  VolumeX,
  Smartphone,
  Copy,
  Check,
  RotateCcw,
  Radio,
  ArrowLeft,
  Mic,
  Camera,
  RefreshCw,
  AlertTriangle,
} from 'lucide-react';
import { GameSubMode, HardwareCommand } from '../types';
import { getMuteState, setSectionMuted, subscribeMutes, voiceController, speechRecognizer } from '../utils/speech';
import { webSerialHardware } from '../utils/webSerialHardware';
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
import { pushOledEyeState } from '../utils/oledSync';
import { getBackendBaseUrl, isHostedUiOnlyOrigin } from '../utils/backendConfig';

export type { GameSubMode };
type ObjectDetectPhase = 'awaiting_object' | 'scanning' | 'locked';

interface GameModeModalProps {
  isOpen: boolean;
  initialSubMode?: GameSubMode;
  onSubModeChange?: (sub: GameSubMode) => void;
  onClose: () => void;
}

interface DetectionBox {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

interface ObstacleEntry {
  label: string;
  zone: 'left' | 'center' | 'right';
  severity: 'low' | 'high';
  avoidAction?: 'veer_left' | 'veer_right' | 'reverse' | 'clear';
  x: number;
  y: number;
  w: number;
  h: number;
}

interface EspRouteScanResult {
  photoSrc: string;
  sceneSummary: string;
  longRouteStraight: boolean;
  routeAlert: string;
  recommendedTurn: 'FORWARD' | 'LEFT' | 'RIGHT' | 'BACKWARD';
  obstacles: ObstacleEntry[];
  updatedAt: number;
}

function classifyRequestedTarget(transcript: string): {
  kind: 'gf_joke' | 'object';
  cleanedObject: string;
} {
  const clean = transcript.trim().replace(/[.!?।]+$/, '');
  const lower = clean.toLowerCase();

  if (
    lower.includes('gf') ||
    lower.includes('girlfriend') ||
    lower.includes('bandi') ||
    lower.includes('setting')
  ) {
    return { kind: 'gf_joke', cleanedObject: clean };
  }

  const stripped = lower
    .replace(/^(?:find|search|locate|look for|dhundh|dhoondh|dhundho|dhoondho|mujhe|mere|mera|meri|my|a|an|the|ek)\s+/i, '')
    .replace(/\s+(?:dhoondh|dhundh|dhoondho|dhundho|find|search|chahiye|kahan hai|kaha hai|nikalo|lao)$/i, '')
    .trim();

  return { kind: 'object', cleanedObject: stripped || clean };
}

export const GameModeModal: React.FC<GameModeModalProps> = ({
  isOpen,
  initialSubMode = 'menu',
  onSubModeChange,
  onClose,
}) => {
  const [subMode, setSubMode] = useState<GameSubMode>(initialSubMode);
  const [detectPhase, setDetectPhase] = useState<ObjectDetectPhase>('scanning');
  const [targetObjectName, setTargetObjectName] = useState<string>('bottle');
  const [detectedLabel, setDetectedLabel] = useState<string>('');
  const [visionError, setVisionError] = useState<string | null>(null);
  const [promptLine, setPromptLine] = useState<string>('Batao kya dhoondhna hai? (Default: bottle)');
  const [customObjectInput, setCustomObjectInput] = useState<string>('');
  const [isVoiceListening, setIsVoiceListening] = useState(false);
  const [useAiFallback, setUseAiFallback] = useState(false);
  const [followingBottle, setFollowingBottle] = useState(false);
  const [followDistanceM, setFollowDistanceM] = useState<number | null>(null);
  const [routeLegInfo, setRouteLegInfo] = useState<{
    index: number;
    totalLegs: number;
    label: string;
    dir: string;
    targetMeters: number;
    traveledMeters: number;
  } | null>(null);
  const [nearestObsDistM, setNearestObsDistM] = useState<number>(2.5);

  const [visionMuted, setVisionMuted] = useState<boolean>(() => {
    const m = getMuteState();
    return Boolean(m.globalMuted || m.sectionMutes.vision);
  });

  // Route & Obstacle Scan
  const [esp32CamOnline, setEsp32CamOnline] = useState(false);
  const [espRouteScan, setEspRouteScan] = useState<EspRouteScanResult | null>(null);
  const [isScanningEsp32, setIsScanningEsp32] = useState(false);

  // Live Cam Close-Range Avoidance Status
  const [avoidanceBanner, setAvoidanceBanner] = useState<string>('');
  const [phoneCamFacing, setPhoneCamFacing] = useState<'environment' | 'user'>('environment');
  const [phoneCamReady, setPhoneCamReady] = useState(false);
  const [phoneCamError, setPhoneCamError] = useState<string | null>(null);
  const [phoneCamRetryNonce, setPhoneCamRetryNonce] = useState(0);
  const [hasMultiCam, setHasMultiCam] = useState(false);
  const phoneVideoRef = useRef<HTMLVideoElement | null>(null);
  const phoneStreamRef = useRef<MediaStream | null>(null);

  const [targetBox, setTargetBox] = useState<DetectionBox | null>(null);
  const [hwState, setHwState] = useState<HardwareCommand>({
    dir: 'STOP',
    leftMotor: 0,
    rightMotor: 0,
    laser: false,
    pan: 90,
    tilt: 90,
    source: 'idle',
    speedScale: 0.8,
    timestamp: Date.now(),
  });
  const [hwClientsCount, setHwClientsCount] = useState(0);
  const [controllerClientsCount, setControllerClientsCount] = useState(0);

  const [controllerUrlHttp, setControllerUrlHttp] = useState('');
  const [copiedCtrlUrl, setCopiedCtrlUrl] = useState(false);

  const viewerWsRef = useRef<WebSocket | null>(null);
  const camSenderWsRef = useRef<WebSocket | null>(null);
  const patrolTimerRef = useRef<any>(null);
  const espScanTimerRef = useRef<any>(null);
  const camStreamTimerRef = useRef<any>(null);
  const inFlightRef = useRef(false);
  const espScanInFlightRef = useRef(false);
  const lockedRef = useRef(false);
  const victoryPlayedRef = useRef(false);
  const victoryAudioRef = useRef<HTMLAudioElement | null>(null);
  const lastSpokenRouteAlertAtRef = useRef(0);

  const subModeRef = useRef<GameSubMode>(subMode);
  subModeRef.current = subMode;
  const detectPhaseRef = useRef<ObjectDetectPhase>(detectPhase);
  detectPhaseRef.current = detectPhase;
  const isOpenRef = useRef<boolean>(isOpen);
  isOpenRef.current = isOpen;
  const visionMutedRef = useRef(visionMuted);
  visionMutedRef.current = visionMuted;

  useEffect(() => {
    return subscribeMutes((m) => {
      setVisionMuted(Boolean(m.globalMuted || m.sectionMutes.vision));
    });
  }, []);

  useEffect(() => {
    setSubMode(initialSubMode);
    if (initialSubMode === 'object_detection' && isOpen) {
      lockedRef.current = false;
      victoryPlayedRef.current = false;
      setTargetObjectName('bottle');
      setDetectPhase('scanning');
      setFollowingBottle(false);
      setFollowDistanceM(null);
      setTargetBox(null);
      setPromptLine('Fixed Road Patrol • Local Cam Active');
      setDetectedLabel('');
      setVisionError(null);
      setEspRouteScan(null);
      setAvoidanceBanner('');
      fetch('/api/game/reset-route', { method: 'POST' }).catch(() => {});
    }
  }, [initialSubMode, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const savedBackend = getBackendBaseUrl();
    if (typeof window !== 'undefined' && (isHostedUiOnlyOrigin() || savedBackend)) {
      const vercelCtrl = `${window.location.origin}/?mode=controller${
        savedBackend ? `&backend=${encodeURIComponent(savedBackend)}` : ''
      }`;
      setControllerUrlHttp(vercelCtrl);
    } else {
      fetch('/api/network-info')
        .then((r) => r.json())
        .then((info) => {
          const preferred = info.publicControllerUrl || info.controllerUrlHttp;
          if (preferred) setControllerUrlHttp(preferred);
        })
        .catch(() => {});
    }

    const audio = new Audio('/mill_gaya_bada_w.wav');
    audio.preload = 'auto';
    victoryAudioRef.current = audio;
  }, [isOpen]);

  const changeSubMode = (next: GameSubMode) => {
    setSubMode(next);
    onSubModeChange?.(next);
  };

  const stopAllHardware = async () => {
    const stopCmd = {
      dir: 'STOP' as const,
      leftMotor: 0,
      rightMotor: 0,
      laser: false,
      pan: 90,
      tilt: 90,
      source: 'idle' as const,
    };
    if (webSerialHardware.getIsConnected()) {
      await webSerialHardware.sendCommand(stopCmd);
    }
    fetch('/api/hardware/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stopCmd),
    }).catch(() => {});
  };

  const stopPhoneCam = () => {
    clearInterval(camStreamTimerRef.current);
    if (camSenderWsRef.current) {
      camSenderWsRef.current.close();
      camSenderWsRef.current = null;
    }
    detachVideoElement(phoneVideoRef.current);
    if (phoneStreamRef.current) {
      releaseCameraStream(phoneStreamRef.current);
      phoneStreamRef.current = null;
    }
    setPhoneCamReady(false);
  };

  // Captures live Phone Camera frame every 4 seconds for Long Route + Obstacle Awareness (zero ESP32-CAM required)
  const runPhoneRouteScan = async () => {
    if (espScanInFlightRef.current) return;
    const vid = phoneVideoRef.current;
    if (!vid || vid.readyState < 2) {
      setEsp32CamOnline(false);
      return;
    }

    const c = document.createElement('canvas');
    c.width = 480;
    c.height = 360;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(vid, 0, 0, 480, 360);
    const imageBase64 = c.toDataURL('image/jpeg', 0.72);
    if (!imageBase64 || imageBase64.length < 120) return;

    espScanInFlightRef.current = true;
    setIsScanningEsp32(true);
    try {
      const res = await fetch('/api/game/scan-path-photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64,
          strictEsp32: false,
          requestedTarget: targetObjectName,
          useAiFallback,
        }),
      });
      const data = await res.json();
      setEsp32CamOnline(Boolean(data.camOnline || phoneCamReady));

      if (data.ok && data.scan) {
        const result: EspRouteScanResult = {
          photoSrc: data.photoDataUrl || imageBase64,
          sceneSummary: data.scan.sceneSummary || 'Fixed Road + Local Obstacle Scan Clear',
          longRouteStraight: data.scan.longRouteStraight !== false,
          routeAlert: data.scan.routeAlert || '',
          recommendedTurn: data.scan.recommendedTurn || 'FORWARD',
          obstacles: Array.isArray(data.scan.obstacles) ? data.scan.obstacles : [],
          updatedAt: Date.now(),
        };
        setEspRouteScan(result);

        // Speak obstacle alert calmly ONLY when <= 1m obstacle blocks fixed road
        const alertText = result.routeAlert || (!result.longRouteStraight ? 'Obstacle <= 1m, direction badal raha hoon.' : '');
        const now = Date.now();
        if (alertText && !visionMutedRef.current && now - lastSpokenRouteAlertAtRef.current > 8500) {
          lastSpokenRouteAlertAtRef.current = now;
          voiceController.speak(alertText, { section: 'vision' });
        }
      }
    } catch {
      // Non-fatal
    } finally {
      espScanInFlightRef.current = false;
      setIsScanningEsp32(false);
    }
  };

  // Hardware Telemetry WS + OLED Mode Sync (independent of camera facing flip)
  useEffect(() => {
    if (!isOpen || subMode === 'menu') {
      clearInterval(patrolTimerRef.current);
      clearInterval(espScanTimerRef.current);
      if (viewerWsRef.current) {
        viewerWsRef.current.close();
        viewerWsRef.current = null;
      }
      if (isOpen && subMode === 'menu') {
        void pushOledEyeState('idle', 0, 0);
      }
      return;
    }

    let closedByEffect = false;
    let reconnectTimer: any = null;
    lockedRef.current = false;
    victoryPlayedRef.current = false;
    setTargetBox(null);

    const connectViewerWs = () => {
      if (closedByEffect) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/sentinel?role=robot_viewer`);
      viewerWsRef.current = ws;

      ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'hw_state' && msg.data) {
            if (msg.data.command) {
              setHwState(msg.data.command);
              if (webSerialHardware.getIsConnected()) {
                void webSerialHardware.sendCommand(msg.data.command);
              }
            }
            if (typeof msg.data.connectedHardwareClients === 'number') setHwClientsCount(msg.data.connectedHardwareClients);
            if (typeof msg.data.controllerClients === 'number') setControllerClientsCount(msg.data.controllerClients);
            if (typeof msg.data.esp32CamOnline === 'boolean') setEsp32CamOnline(msg.data.esp32CamOnline);
          } else if (msg.type === 'speak_on_iphone' && msg.text) {
            voiceController.speak(String(msg.text), { section: 'vision' });
          }
        } catch {
          // Ignore malformed packet
        }
      };

      ws.onclose = () => {
        if (!closedByEffect) {
          reconnectTimer = setTimeout(connectViewerWs, 1500);
        }
      };
    };

    connectViewerWs();

    if (subMode === 'control_me') {
      void pushOledEyeState('control', 0, 0);
    } else if (subMode === 'object_detection') {
      void pushOledEyeState('study', 0, 0);
    }

    return () => {
      closedByEffect = true;
      clearTimeout(reconnectTimer);
      clearInterval(patrolTimerRef.current);
      clearInterval(espScanTimerRef.current);
      if (viewerWsRef.current) {
        viewerWsRef.current.close();
        viewerWsRef.current = null;
      }
      void stopAllHardware();
    };
  }, [isOpen, subMode]);

  // Phone Camera + Live FPV Stream (runs cleanly on camera flip without resetting OLED or stopping motors)
  useEffect(() => {
    if (!isOpen || subMode === 'menu') {
      stopPhoneCam();
      return;
    }

    let cancelled = false;

    const startPhoneCamera = async (attempt = 0) => {
      setPhoneCamError(null);
      detachVideoElement(phoneVideoRef.current);
      if (phoneStreamRef.current) {
        releaseCameraStream(phoneStreamRef.current);
        phoneStreamRef.current = null;
      }
      try {
        const stream = await acquireCameraStream({
          facingMode: phoneCamFacing,
          width: 640,
          height: 480,
          priority: 'foreground',
        });
        if (cancelled) {
          releaseCameraStream(stream);
          return;
        }
        phoneStreamRef.current = stream;
        attachStreamToVideo(phoneVideoRef.current, stream, {
          onTrackEnded: () => {
            if (!cancelled) {
              setPhoneCamReady(false);
              setPhoneCamError('Camera disconnected — tap Retry Camera.');
            }
          },
        });
        setPhoneCamReady(true);
        setEsp32CamOnline(true);
        void listVideoInputDevices().then((cams) => {
          if (!cancelled) setHasMultiCam(cams.length > 1);
        });

        if (subMode === 'control_me' || subMode === 'object_detection') {
          const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
          const camWs = new WebSocket(`${protocol}//${window.location.host}/ws/sentinel?role=robot_cam`);
          camSenderWsRef.current = camWs;

          const sendCanvas = document.createElement('canvas');
          sendCanvas.width = 320;
          sendCanvas.height = 240;
          const sendCtx = sendCanvas.getContext('2d');

          camStreamTimerRef.current = setInterval(() => {
            const vid = phoneVideoRef.current;
            if (!vid || vid.readyState < 2 || !sendCtx) return;
            if (!camSenderWsRef.current || camSenderWsRef.current.readyState !== WebSocket.OPEN) return;
            if (camSenderWsRef.current.bufferedAmount > 90_000) return;

            sendCtx.drawImage(vid, 0, 0, 320, 240);
            sendCanvas.toBlob(
              (blob) => {
                if (blob && camSenderWsRef.current?.readyState === WebSocket.OPEN) {
                  camSenderWsRef.current.send(blob);
                }
              },
              'image/jpeg',
              0.62
            );
          }, 125);
        }
      } catch (err) {
        if (cancelled || isCameraAbortError(err)) return;
        const name = (err as { name?: string })?.name || '';
        if (attempt === 0 && (name === 'NotReadableError' || name === 'TrackStartError')) {
          setTimeout(() => {
            if (!cancelled) void startPhoneCamera(1);
          }, 650);
          return;
        }
        setPhoneCamError(formatCameraError(err));
      }
    };

    void startPhoneCamera(0);

    return () => {
      cancelled = true;
      stopPhoneCam();
    };
  }, [isOpen, subMode, phoneCamFacing, phoneCamRetryNonce]);

  useEffect(() => {
    if (!isOpen || subMode !== 'object_detection') return;
    if (detectPhase === 'awaiting_object') {
      setPromptLine('Batao kya dhoondhna hai? (Any object)');
      void pushOledEyeState('study', 0, 0);
      if (!visionMutedRef.current) {
        voiceController.speak('Batao kya dhoondhna hai?', {
          section: 'vision',
          onEnd: () => {
            if (isOpenRef.current && subModeRef.current === 'object_detection') {
              speechRecognizer.start(true);
            }
          },
        });
      }
    }
  }, [isOpen, subMode, detectPhase]);

  const handleRequestedObject = async (rawQuery: string) => {
    const trimmed = rawQuery.trim();
    if (!trimmed) return;

    speechRecognizer.pause();
    const { kind, cleanedObject } = classifyRequestedTarget(trimmed);

    if (kind === 'gf_joke') {
      const joke = 'Vo to bhagwan ne hi nahi di, use main kaha se dhundu!';
      setPromptLine(joke);
      voiceController.speak(joke, {
        section: 'vision',
        onEnd: () => {
          if (isOpenRef.current && subModeRef.current === 'object_detection') {
            speechRecognizer.start(true);
          }
        },
      });
      return;
    }

    setTargetObjectName(cleanedObject);
    setDetectedLabel('');
    setVisionError(null);
    lockedRef.current = false;
    victoryPlayedRef.current = false;
    setFollowingBottle(false);
    setFollowDistanceM(null);
    setTargetBox(null);
    setAvoidanceBanner('');
    setDetectPhase('scanning');
    setPromptLine(`Fixed Road + Searching: ${cleanedObject}`);
    void pushOledEyeState('study', 0, 0);
    fetch('/api/game/reset-route', { method: 'POST' }).catch(() => {});
    setTimeout(() => void runPhoneRouteScan(), 250);
  };

  // Zero-AI Local Laptop Cam Fixed-Road Patrol + 1m Obstacle Trigger + Bottle Follow-to-Reach Loop
  useEffect(() => {
    if (!isOpen || subMode !== 'object_detection' || detectPhase !== 'scanning') {
      clearInterval(patrolTimerRef.current);
      clearInterval(espScanTimerRef.current);
      return;
    }

    const capturePhoneFrameBase64 = (): string | null => {
      const vid = phoneVideoRef.current;
      if (!vid || vid.readyState < 2) return null;
      const c = document.createElement('canvas');
      c.width = 480;
      c.height = 360;
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(vid, 0, 0, 480, 360);
      return c.toDataURL('image/jpeg', 0.72);
    };

    const runDetectionTick = async () => {
      if (inFlightRef.current || lockedRef.current) return;
      const livePhoneBase64 = capturePhoneFrameBase64();
      if (!livePhoneBase64) return;

      inFlightRef.current = true;
      try {
        const resp = await fetch('/api/game/detect-object', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            imageBase64: livePhoneBase64,
            useEsp32Cam: false,
            patrolActive: !lockedRef.current,
            targetType: targetObjectName,
            useAiFallback,
          }),
        });
        const data = await resp.json();

        // Local CV never blocks on missing .env AI key
        if (!resp.ok) {
          setVisionError(data?.error || `Vision server HTTP ${resp.status}`);
        } else {
          setVisionError(null);
        }

        if (data.hardware) {
          setHwState(data.hardware);
          if (webSerialHardware.getIsConnected()) {
            void webSerialHardware.sendCommand(data.hardware);
          }
        }

        if (data.routeLeg) {
          setRouteLegInfo(data.routeLeg);
        }
        if (typeof data.nearestObstacleDistM === 'number') {
          setNearestObsDistM(data.nearestObstacleDistM);
        }

        if (data.avoidanceActive) {
          const msg =
            data.obstacleAlert ||
            `Obstacle <= 1m: ${data.avoidanceDir === 'VEER_LEFT' ? 'Turning Left' : data.avoidanceDir === 'REVERSE' ? 'Reversing' : 'Turning Right'}`;
          setAvoidanceBanner(msg);
        } else {
          setAvoidanceBanner('');
        }

        // Update preview card smoothly with live local obstacle boxes
        setEspRouteScan((prev) => ({
          photoSrc: livePhoneBase64,
          sceneSummary: data.sceneSummary || prev?.sceneSummary || 'Fixed Road • Local Cam Active',
          longRouteStraight: data.wayClear !== false,
          routeAlert: data.obstacleAlert || '',
          recommendedTurn: data.hardware?.dir && data.hardware.dir !== 'STOP' ? data.hardware.dir : 'FORWARD',
          obstacles: Array.isArray(data.obstacles) ? data.obstacles : prev?.obstacles || [],
          updatedAt: Date.now(),
        }));

        // Bottle / Target seen in frame -> Follow robot all the way till bottle!
        if (data.following && data.box && !data.reached && !data.found) {
          setFollowingBottle(true);
          setFollowDistanceM(typeof data.targetDistanceM === 'number' ? data.targetDistanceM : null);
          const rawBox = data.box as DetectionBox;
          const displayBox =
            phoneCamFacing === 'user'
              ? {
                  ...rawBox,
                  x: Math.max(0, Math.min(0.95, 1 - rawBox.x - rawBox.w)),
                  cx: Math.max(0, Math.min(1, 1 - rawBox.cx)),
                }
              : rawBox;
          setTargetBox(displayBox);
        } else if (!data.found && !data.reached) {
          setFollowingBottle(false);
          setFollowDistanceM(null);
          setTargetBox(null);
        }

        // Reached right in front of the bottle -> STOP + Laser ON + Say "Mill gayaa!"
        if (data.found || data.reached) {
          lockedRef.current = true;
          setFollowingBottle(false);
          setDetectPhase('locked');
          const foundName = String(data.detectedLabel || targetObjectName);
          setDetectedLabel(foundName);
          setPromptLine(`Reached: ${foundName} — Mill gayaa!`);
          if (data.box) {
            const rawBox = data.box as DetectionBox;
            const displayBox =
              phoneCamFacing === 'user'
                ? {
                    ...rawBox,
                    x: Math.max(0, Math.min(0.95, 1 - rawBox.x - rawBox.w)),
                    cx: Math.max(0, Math.min(1, 1 - rawBox.cx)),
                  }
                : rawBox;
            setTargetBox(displayBox);
          }
          void pushOledEyeState('win', 0, 0);

          if (!victoryPlayedRef.current) {
            victoryPlayedRef.current = true;
            if (!visionMutedRef.current) {
              try {
                if (victoryAudioRef.current) {
                  victoryAudioRef.current.currentTime = 0;
                  await victoryAudioRef.current.play().catch(() => {});
                }
              } catch {
                // Ignore
              }
              setTimeout(() => {
                voiceController.speak('Mill gayaa!', { section: 'vision' });
              }, 260);
            }
          }
        }
      } catch (err) {
        setVisionError((err as Error)?.message || 'Unable to reach laptop backend.');
      } finally {
        inFlightRef.current = false;
      }
    };

    const initTimeout = setTimeout(() => void runDetectionTick(), 280);
    // Fast 340ms local CV loop (zero API cost!)
    patrolTimerRef.current = setInterval(() => void runDetectionTick(), 340);

    return () => {
      clearTimeout(initTimeout);
      clearInterval(patrolTimerRef.current);
      clearInterval(espScanTimerRef.current);
    };
  }, [isOpen, subMode, detectPhase, targetObjectName, phoneCamFacing, useAiFallback]);

  // Voice navigation inside modal (deferred until camera is active/error-resolved AND mic permission already granted)
  useEffect(() => {
    if (!isOpen || subMode === 'menu' || (!phoneCamReady && !phoneCamError) || !speechRecognizer.isSupported()) return;
    let cancelled = false;

    const armVoiceIfPermitted = async () => {
      try {
        const perms = navigator.permissions;
        if (perms?.query) {
          const st = await perms.query({ name: 'microphone' as PermissionName });
          if (st.state !== 'granted') return;
        } else {
          return;
        }
      } catch {
        return;
      }
      if (cancelled) return;

      speechRecognizer.setWakeWordActive(false);
      speechRecognizer.setCallbacks(
        (transcript, isFinal) => {
          if (!isFinal) return;
          const clean = transcript.trim();
          const lower = clean.toLowerCase();
          if (!clean) return;

          if (
            lower.includes('close game') ||
            lower.includes('exit game') ||
            lower === 'close' ||
            lower === 'exit' ||
            lower.includes('band karo')
          ) {
            handleExitModal();
            return;
          }

          if (lower === 'back' || lower.includes('wapas') || lower.includes('menu')) {
            void stopAllHardware();
            setDetectPhase('awaiting_object');
            changeSubMode('menu');
            return;
          }

          if (subModeRef.current === 'object_detection') {
            if (lower.includes('search again') || lower.includes('firse') || lower.includes('new target')) {
              void handleResumeSearch();
              return;
            }
            if (detectPhaseRef.current === 'awaiting_object' || lower.length > 2) {
              void handleRequestedObject(clean);
            }
          }
        },
        () => setIsVoiceListening(false),
        (listening) => setIsVoiceListening(listening)
      );

      speechRecognizer.start(true);
    };

    void armVoiceIfPermitted();
    return () => {
      cancelled = true;
      speechRecognizer.stop();
      setIsVoiceListening(false);
    };
  }, [isOpen, subMode, phoneCamReady, phoneCamError]);

  const handleExitModal = () => {
    clearInterval(patrolTimerRef.current);
    clearInterval(espScanTimerRef.current);
    stopPhoneCam();
    speechRecognizer.stop();
    void stopAllHardware();
    void pushOledEyeState('idle', 0, 0);
    setDetectPhase('awaiting_object');
    changeSubMode('menu');
    onClose();
  };

  const handleResumeSearch = async () => {
    lockedRef.current = false;
    victoryPlayedRef.current = false;
    setFollowingBottle(false);
    setFollowDistanceM(null);
    setEspRouteScan(null);
    setAvoidanceBanner('');
    setVisionError(null);
    setDetectedLabel('');
    setTargetBox(null);
    setDetectPhase('scanning');
    await fetch('/api/game/reset-route', { method: 'POST' }).catch(() => {});
    await stopAllHardware();
  };

  const visionCmdRef = useRef({
    handleRequestedObject,
    handleResumeSearch,
    runPhoneRouteScan,
  });
  visionCmdRef.current = {
    handleRequestedObject,
    handleResumeSearch,
    runPhoneRouteScan,
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleCmd = (cmd: { action?: string; target?: string; ts?: number } | null) => {
      if (!cmd) return;
      if (cmd.action === 'VISION_TARGET' && cmd.target) {
        void visionCmdRef.current.handleRequestedObject(String(cmd.target));
      } else if (cmd.action === 'VISION_RESET') {
        void visionCmdRef.current.handleResumeSearch();
      } else if (cmd.action === 'FLIP_VISION_CAM') {
        setPhoneCamFacing((f) => (f === 'environment' ? 'user' : 'environment'));
      } else if (cmd.action === 'VISION_SCAN_NOW') {
        void visionCmdRef.current.runPhoneRouteScan();
      }
    };
    const pending = (window as unknown as { __solPendingCmd?: { action?: string; target?: string; ts?: number } }).__solPendingCmd;
    if (pending && typeof pending.ts === 'number' && Date.now() - pending.ts < 1500) {
      handleCmd(pending);
    }
    const onCustom = (e: Event) => handleCmd((e as CustomEvent).detail);
    window.addEventListener('sol-chest-command', onCustom);
    return () => window.removeEventListener('sol-chest-command', onCustom);
  }, [isOpen]);

  const copyControllerUrl = () => {
    if (!controllerUrlHttp) return;
    navigator.clipboard?.writeText(controllerUrlHttp);
    setCopiedCtrlUrl(true);
    setTimeout(() => setCopiedCtrlUrl(false), 2000);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/92 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 safe-left safe-right safe-top safe-bottom font-sans">
      <div className="relative w-full max-w-[900px] h-[94vh] max-h-[430px] bg-neutral-950 rounded-[28px] border border-white/15 p-3 sm:p-5 flex flex-col justify-between overflow-hidden shadow-2xl">
        {/* Top Header */}
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/10">
          <div className="flex items-center gap-2.5">
            {subMode !== 'menu' && (
              <button
                onClick={() => {
                  void stopAllHardware();
                  setDetectPhase('awaiting_object');
                  changeSubMode('menu');
                }}
                className="p-1.5 rounded-full bg-neutral-900 hover:bg-neutral-800 border border-white/15 text-neutral-300 hover:text-white cursor-pointer"
                title="Back to Menu"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <div className="flex items-center gap-2">
              <Gamepad2 className="w-4 h-4 text-sky-400" />
              <h2 className="text-xs sm:text-sm font-bold tracking-wider uppercase font-mono text-white">
                {subMode === 'menu'
                  ? 'Robot Vision & RC Drive'
                  : subMode === 'object_detection'
                  ? 'Fixed Road + Local Cam Obstacle & Bottle Follow'
                  : 'Control Me • Live FPV'}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setSectionMuted('vision', !visionMuted)}
              className={`min-h-[36px] px-2.5 py-1 rounded-xl border text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                visionMuted
                  ? 'bg-red-950/70 border-red-700/60 text-red-200'
                  : 'bg-neutral-900 hover:bg-neutral-800 border-white/15 text-neutral-200'
              }`}
              title={visionMuted ? 'Unmute Vision Voice' : 'Mute Vision Voice'}
            >
              {visionMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{visionMuted ? 'Muted' : 'Voice'}</span>
            </button>

            <button
              onClick={handleExitModal}
              className="w-9 h-9 rounded-full bg-neutral-900 border border-white/15 text-neutral-300 hover:text-white hover:bg-neutral-800 flex items-center justify-center cursor-pointer"
              title="Exit"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* MENU */}
        {subMode === 'menu' && (
          <div className="flex-1 grid grid-cols-2 gap-4 items-center py-3 px-1 sm:px-4">
            <button
              data-camera-trigger="true"
              onClick={() => {
                prewarmCameraFromClick(phoneCamFacing, true);
                lockedRef.current = false;
                victoryPlayedRef.current = false;
                setTargetObjectName('bottle');
                setDetectPhase('scanning');
                changeSubMode('object_detection');
              }}
              className="group h-full max-h-[240px] rounded-2xl bg-black hover:bg-neutral-900 border border-white/10 hover:border-sky-400/60 p-4 sm:p-5 flex flex-col items-center justify-center text-center gap-3 transition-all cursor-pointer active:scale-[0.98]"
            >
              <div className="w-12 h-12 rounded-2xl bg-sky-950/60 border border-sky-500/40 flex items-center justify-center">
                <Crosshair className="w-6 h-6 text-sky-300" />
              </div>
              <div className="space-y-1">
                <div className="text-sm sm:text-base font-bold text-white">1. Object Detection</div>
                <p className="text-[11px] text-neutral-400 leading-snug">
                  Runs Fixed Road (10m fwd, right, left) using local laptop cam. Avoids &lt;=1m obstacles &amp; follows bottle till &quot;Mill gayaa!&quot;.
                </p>
              </div>
              <span className="px-3.5 py-1.5 rounded-xl bg-white text-black text-[11px] font-bold font-mono">
                Start Fixed Road &amp; Cam
              </span>
            </button>

            <button
              data-camera-trigger="true"
              onClick={() => {
                prewarmCameraFromClick(phoneCamFacing, true);
                changeSubMode('control_me');
              }}
              className="group h-full max-h-[240px] rounded-2xl bg-black hover:bg-neutral-900 border border-white/10 hover:border-emerald-400/60 p-4 sm:p-5 flex flex-col items-center justify-center text-center gap-3 transition-all cursor-pointer active:scale-[0.98]"
            >
              <div className="w-12 h-12 rounded-2xl bg-emerald-950/60 border border-emerald-500/40 flex items-center justify-center">
                <Gamepad2 className="w-6 h-6 text-emerald-300" />
              </div>
              <div className="space-y-1">
                <div className="text-sm sm:text-base font-bold text-white">2. Control Me</div>
                <p className="text-[11px] text-neutral-400 leading-snug">
                  Streams live iPhone FPV video to your 2nd phone Master Controller.
                </p>
              </div>
              <span className="px-3.5 py-1.5 rounded-xl bg-white text-black text-[11px] font-bold font-mono">
                Open Live Drive
              </span>
            </button>
          </div>
        )}

        {/* MODE 1: DUAL CAMERA OBJECT DETECTION & OBSTACLE AVOIDANCE */}
        {subMode === 'object_detection' && (
          <div className="flex-1 grid grid-cols-12 gap-3 min-h-0 py-2 items-stretch">
            {/* Left: Live iPhone Camera Close-Range Obstacle Avoidance */}
            <div className="col-span-6 relative rounded-2xl bg-black border border-white/10 overflow-hidden flex items-center justify-center">
              <video
                ref={phoneVideoRef}
                autoPlay
                playsInline
                muted
                className={`w-full h-full object-cover ${phoneCamFacing === 'user' ? 'scale-x-[-1]' : ''}`}
              />
              {!phoneCamReady && (
                <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center bg-black/80 gap-2 z-10">
                  <Camera className="w-7 h-7 text-neutral-500" />
                  <p className="text-xs font-mono text-neutral-300 max-w-xs">{phoneCamError || 'Starting Camera…'}</p>
                  <div className="flex items-center gap-2 flex-wrap justify-center">
                    <button
                      data-camera-trigger="true"
                      onClick={() => {
                        stopPhoneCam();
                        prewarmCameraFromClick(phoneCamFacing, true);
                        setPhoneCamError(null);
                        setPhoneCamRetryNonce((n) => n + 1);
                      }}
                      className="px-3 py-1 rounded-xl bg-white hover:bg-neutral-200 text-black text-xs font-mono font-bold cursor-pointer flex items-center gap-1"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>{phoneCamError ? 'Retry Camera' : 'Allow Camera'}</span>
                    </button>
                    {phoneCamError && isRunningInIframe() && typeof window !== 'undefined' && (
                      <a
                        href={window.location.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3 py-1 rounded-xl bg-sky-400 hover:bg-sky-300 text-black text-xs font-mono font-bold"
                      >
                        Open in New Tab
                      </a>
                    )}
                  </div>
                </div>
              )}

              {visionError && detectPhase === 'scanning' && (
                <div className="absolute top-10 inset-x-3 z-20 px-2.5 py-1.5 rounded-xl bg-red-950/90 border border-red-500/70 text-[11px] font-mono text-red-100 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  <span className="truncate">{visionError}</span>
                </div>
              )}

              {avoidanceBanner && detectPhase === 'scanning' && !visionError && (
                <div className="absolute top-10 inset-x-3 z-20 px-2.5 py-1.5 rounded-xl bg-amber-950/90 border border-amber-500/70 text-[11px] font-mono text-amber-100 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="truncate">{avoidanceBanner}</span>
                </div>
              )}

              {detectPhase === 'scanning' && (
                <div className="absolute bottom-2.5 inset-x-3 z-20 px-2.5 py-1.5 rounded-xl bg-black/85 border border-white/15 flex items-center justify-between gap-2 text-[10px] font-mono">
                  <span className={`truncate font-bold ${followingBottle ? 'text-emerald-300' : 'text-sky-300'}`}>
                    {followingBottle
                      ? `FOLLOWING ${targetObjectName.toUpperCase()} (${followDistanceM ? `${followDistanceM.toFixed(1)}m` : 'CLOSING IN'})`
                      : routeLegInfo
                      ? `ROAD ${routeLegInfo.index}/${routeLegInfo.totalLegs}: ${routeLegInfo.label}`
                      : `FIXED ROAD • FINDING ${targetObjectName.toUpperCase()}`}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => setUseAiFallback((v) => !v)}
                      className={`px-2 py-0.5 rounded text-[9px] font-bold cursor-pointer border ${
                        useAiFallback
                          ? 'bg-sky-500 text-black border-sky-400'
                          : 'bg-neutral-900 text-neutral-300 border-white/15'
                      }`}
                      title="Keep OFF for 100% offline Local CV. Turn ON only if AI help is needed."
                    >
                      {useAiFallback ? 'AI Assist: ON' : 'No-AI Local'}
                    </button>
                    <button
                      onClick={() => setDetectPhase('awaiting_object')}
                      className="px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-[9px] cursor-pointer"
                    >
                      Target
                    </button>
                  </div>
                </div>
              )}

              {detectPhase === 'awaiting_object' && (
                <div className="absolute inset-x-3 bottom-3 z-20 p-2.5 rounded-2xl bg-black/88 border border-white/20 backdrop-blur-sm space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold text-white">
                    <div className="flex items-center gap-2 min-w-0">
                      <Mic className={`w-3.5 h-3.5 shrink-0 ${isVoiceListening ? 'text-emerald-400 animate-pulse' : 'text-white'}`} />
                      <span className="truncate">{promptLine}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDetectPhase('scanning')}
                      className="px-2 py-0.5 rounded bg-neutral-800 text-[10px] text-neutral-200 cursor-pointer shrink-0"
                    >
                      Resume {targetObjectName}
                    </button>
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const val = customObjectInput.trim();
                      if (!val) return;
                      setCustomObjectInput('');
                      void handleRequestedObject(val);
                    }}
                    className="flex items-center gap-1.5"
                  >
                    <input
                      id="sol-vision-target-input"
                      name="visionTarget"
                      type="text"
                      aria-label="Object to find"
                      autoComplete="off"
                      value={customObjectInput}
                      onChange={(e) => setCustomObjectInput(e.target.value)}
                      placeholder="Target object (default: bottle, cup, phone…)"
                      className="flex-1 px-2.5 py-1.5 rounded-xl bg-neutral-900 border border-white/15 text-xs text-white placeholder-neutral-500 focus:outline-none focus:border-white"
                    />
                    <button type="submit" className="px-3 py-1.5 rounded-xl bg-white text-black text-xs font-bold cursor-pointer">
                      Start
                    </button>
                  </form>
                </div>
              )}

              {detectPhase === 'scanning' && followingBottle && targetBox && (
                <div
                  className="absolute border-2 border-emerald-400 shadow-[0_0_16px_rgba(52,211,153,0.7)] pointer-events-none"
                  style={{
                    left: `${targetBox.x * 100}%`,
                    top: `${targetBox.y * 100}%`,
                    width: `${targetBox.w * 100}%`,
                    height: `${targetBox.h * 100}%`,
                  }}
                >
                  <div className="px-1.5 py-0.5 bg-emerald-500 text-black text-[9px] font-mono font-bold inline-flex items-center gap-1">
                    <span>FOLLOWING {targetObjectName.toUpperCase()} {followDistanceM ? `(${followDistanceM.toFixed(1)}m)` : ''}</span>
                  </div>
                </div>
              )}

              {detectPhase === 'locked' && targetBox && (
                <div
                  className="absolute border-2 border-red-500 shadow-[0_0_20px_rgba(239,68,68,0.85)] pointer-events-none"
                  style={{
                    left: `${targetBox.x * 100}%`,
                    top: `${targetBox.y * 100}%`,
                    width: `${targetBox.w * 100}%`,
                    height: `${targetBox.h * 100}%`,
                  }}
                >
                  <div className="px-1.5 py-0.5 bg-red-600 text-white text-[9px] font-mono font-bold inline-flex items-center gap-1">
                    <Zap className="w-3 h-3" />
                    <span>MILL GAYAA! • {(detectedLabel || targetObjectName).toUpperCase()}</span>
                  </div>
                </div>
              )}

              <div className="absolute top-2 left-2 right-2 flex items-center justify-between pointer-events-none">
                <span className="px-2 py-0.5 rounded-full bg-black/75 border border-white/15 text-[10px] font-mono text-white">
                  LIVE DEVICE CAM
                </span>
                <div className="flex items-center gap-1.5 pointer-events-auto">
                  {hasMultiCam && (
                    <button
                      onClick={() => {
                        void cycleCameraDevice(phoneStreamRef.current).then(() => {
                          setPhoneCamRetryNonce((n) => n + 1);
                        });
                      }}
                      className="px-2 py-0.5 rounded-full bg-black/80 border border-white/15 text-[10px] font-mono text-sky-300 flex items-center gap-1 cursor-pointer"
                    >
                      <Camera className="w-3 h-3" />
                      <span>Cam</span>
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setPreferredCameraDeviceId(null);
                      setPhoneCamFacing((f) => (f === 'environment' ? 'user' : 'environment'));
                    }}
                    className="px-2 py-0.5 rounded-full bg-black/80 border border-white/15 text-[10px] font-mono text-white flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Flip</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Right Column: 4s Phone Camera Long-Route & Obstacle Scanner */}
            <div className="col-span-6 flex flex-col justify-between gap-2 bg-black rounded-2xl border border-white/10 p-2.5 min-h-0">
              <div className="flex-1 relative rounded-xl bg-neutral-950 border border-white/10 overflow-hidden flex items-center justify-center min-h-0">
                {espRouteScan ? (
                  <>
                    <img src={espRouteScan.photoSrc} alt="Phone Cam 4s Route Scan" className="w-full h-full object-cover opacity-85" />
                    {espRouteScan.obstacles.map((ob, idx) => (
                      <div
                        key={idx}
                        className={`absolute border pointer-events-none ${
                          ob.severity === 'high' ? 'border-red-500 bg-red-500/15' : 'border-amber-400 bg-amber-400/10'
                        }`}
                        style={{
                          left: `${ob.x * 100}%`,
                          top: `${ob.y * 100}%`,
                          width: `${ob.w * 100}%`,
                          height: `${ob.h * 100}%`,
                        }}
                      >
                        <span className="px-1 bg-black/85 text-[8px] font-mono text-white uppercase">
                          {ob.label} ({ob.zone})
                        </span>
                      </div>
                    ))}
                    <div className="absolute top-1.5 left-1.5 right-1.5 flex items-center justify-between gap-1">
                      <span
                        className={`px-2 py-0.5 rounded text-[9px] font-mono font-bold ${
                          espRouteScan.longRouteStraight ? 'bg-emerald-950/90 text-emerald-300' : 'bg-red-950/90 text-red-200'
                        }`}
                      >
                        {espRouteScan.longRouteStraight ? 'STRAIGHT ROUTE CLEAR' : 'ROUTE BLOCKED / CURVED'}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-black/80 text-[9px] font-mono text-white">
                        {espRouteScan.recommendedTurn}
                      </span>
                    </div>
                    <div className="absolute bottom-1.5 left-1.5 right-1.5 px-2 py-1 rounded bg-black/85 border border-white/15 text-[10px] font-mono text-neutral-200 truncate">
                      {espRouteScan.routeAlert || espRouteScan.sceneSummary}
                    </div>
                  </>
                ) : (
                  <div className="text-center p-3 space-y-2">
                    <p className="text-[11px] font-mono text-neutral-300">
                      Phone Cam 4s Route Check ({phoneCamReady ? 'CAM Online' : 'Starting Cam…'})
                    </p>
                    <button
                      onClick={() => void runPhoneRouteScan()}
                      disabled={isScanningEsp32 || !phoneCamReady}
                      className="px-3 py-1.5 rounded-xl bg-white text-black text-[11px] font-bold font-mono cursor-pointer disabled:opacity-50"
                    >
                      {isScanningEsp32 ? 'Scanning Route…' : 'Scan Route Now'}
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-3 gap-1.5 font-mono text-[10px]">
                <div className="p-1.5 rounded-lg bg-neutral-950 border border-white/10 text-center">
                  <span className="text-neutral-500 block">DRIVE</span>
                  <span className="text-white font-bold">{hwState.dir}</span>
                </div>
                <div className="p-1.5 rounded-lg bg-neutral-950 border border-white/10 text-center">
                  <span className="text-neutral-500 block">OBSTACLE</span>
                  <span className={`font-bold ${nearestObsDistM <= 1.0 ? 'text-amber-300' : 'text-emerald-300'}`}>
                    {nearestObsDistM.toFixed(1)}m {nearestObsDistM <= 1.0 ? '<=1m' : 'OK'}
                  </span>
                </div>
                <div className="p-1.5 rounded-lg bg-neutral-950 border border-white/10 text-center">
                  <span className="text-neutral-500 block">TARGET</span>
                  <span className={`font-bold ${detectPhase === 'locked' ? 'text-red-400' : followingBottle ? 'text-emerald-300' : 'text-sky-300'}`}>
                    {detectPhase === 'locked' ? 'REACHED' : followingBottle ? 'FOLLOW' : 'PATROL'}
                  </span>
                </div>
              </div>

              {detectPhase === 'locked' && (
                <button
                  onClick={() => void handleResumeSearch()}
                  className="py-2 rounded-xl bg-white text-black text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Restart Fixed Road Patrol</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* MODE 2: CONTROL ME (LIVE iPHONE CAM -> 2ND PHONE CONTROLLER) */}
        {subMode === 'control_me' && (
          <div className="flex-1 grid grid-cols-12 gap-3 min-h-0 py-2 items-stretch">
            <div className="col-span-6 relative rounded-2xl bg-black border border-white/10 overflow-hidden flex items-center justify-center">
              <video
                ref={phoneVideoRef}
                autoPlay
                playsInline
                muted
                className={`w-full h-full object-cover ${phoneCamFacing === 'user' ? 'scale-x-[-1]' : ''}`}
              />
              {!phoneCamReady && (
                <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center bg-black/80 gap-2 z-10">
                  <Camera className="w-8 h-8 text-neutral-600 mx-auto" />
                  <p className="text-xs font-mono text-neutral-300 max-w-xs">{phoneCamError || 'Starting Camera Stream…'}</p>
                  <div className="flex items-center gap-2 flex-wrap justify-center">
                    <button
                      data-camera-trigger="true"
                      onClick={() => {
                        stopPhoneCam();
                        prewarmCameraFromClick(phoneCamFacing, true);
                        setPhoneCamError(null);
                        setPhoneCamRetryNonce((n) => n + 1);
                      }}
                      className="px-3 py-1 rounded-xl bg-white hover:bg-neutral-200 text-black text-xs font-mono font-bold cursor-pointer flex items-center gap-1"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>{phoneCamError ? 'Retry Camera' : 'Allow Camera'}</span>
                    </button>
                    {phoneCamError && isRunningInIframe() && typeof window !== 'undefined' && (
                      <a
                        href={window.location.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3 py-1 rounded-xl bg-sky-400 hover:bg-sky-300 text-black text-xs font-mono font-bold"
                      >
                        Open in New Tab
                      </a>
                    )}
                  </div>
                </div>
              )}
              <div className="absolute top-2 left-2 right-2 flex items-center justify-between">
                <div className="px-2.5 py-1 rounded-full bg-black/75 border border-white/15 text-[10px] font-mono text-emerald-300 flex items-center gap-1.5">
                  <Radio className="w-3 h-3 animate-pulse" />
                  <span>{phoneCamReady ? 'LIVE CAM ON' : 'STARTING…'}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {hasMultiCam && (
                    <button
                      onClick={() => {
                        void cycleCameraDevice(phoneStreamRef.current).then(() => {
                          setPhoneCamRetryNonce((n) => n + 1);
                        });
                      }}
                      className="px-2 py-1 rounded-full bg-black/80 border border-white/15 text-[10px] font-mono text-sky-300 flex items-center gap-1 cursor-pointer"
                    >
                      <Camera className="w-3 h-3" />
                      <span>Cam</span>
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setPreferredCameraDeviceId(null);
                      setPhoneCamFacing((f) => (f === 'environment' ? 'user' : 'environment'));
                    }}
                    className="px-2.5 py-1 rounded-full bg-black/80 border border-white/15 text-[10px] font-mono text-white flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>{phoneCamFacing === 'environment' ? 'Rear' : 'Front'}</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="col-span-6 flex flex-col justify-between gap-2 bg-black rounded-2xl border border-white/10 p-3">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-white font-mono">
                    <Smartphone className="w-4 h-4 text-sky-400" />
                    <span>Master Controller Link</span>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-mono border ${
                      controllerClientsCount > 0
                        ? 'bg-emerald-950/70 border-emerald-600 text-emerald-300'
                        : 'bg-neutral-900 border-white/15 text-neutral-400'
                    }`}
                  >
                    {controllerClientsCount > 0 ? `${controllerClientsCount} Linked` : 'Waiting'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 bg-neutral-950 border border-white/15 rounded-xl px-2.5 py-1.5">
                  <code className="text-[11px] text-white font-mono flex-1 truncate select-all">
                    {controllerUrlHttp || 'http://<LAPTOP_IP>:3000/?mode=controller'}
                  </code>
                  <button
                    onClick={copyControllerUrl}
                    className="px-2 py-1 rounded-lg bg-white text-black text-[10px] font-bold flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    {copiedCtrlUrl ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedCtrlUrl ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>

                <p className="text-[10px] text-neutral-400 leading-snug">
                  Open this URL on your 2nd phone to switch all chest modes, mutes, meditation, dance &amp; drive motors live.
                </p>
              </div>

              <div className="grid grid-cols-3 gap-1.5 font-mono text-[10px]">
                <div className="p-2 rounded-xl bg-neutral-950 border border-white/10 text-center">
                  <span className="text-neutral-500 block">DRIVE</span>
                  <span className="text-white font-bold text-xs">{hwState.dir}</span>
                </div>
                <div className="p-2 rounded-xl bg-neutral-950 border border-white/10 text-center">
                  <span className="text-neutral-500 block">LASER</span>
                  <span className={`font-bold text-xs ${hwState.laser ? 'text-red-400' : 'text-neutral-400'}`}>
                    {hwState.laser ? 'ON' : 'OFF'}
                  </span>
                </div>
                <div className="p-2 rounded-xl bg-neutral-950 border border-white/10 text-center">
                  <span className="text-neutral-500 block">CHASSIS</span>
                  <span className={`font-bold text-xs ${hwClientsCount > 0 ? 'text-emerald-300' : 'text-amber-300'}`}>
                    {hwClientsCount > 0 ? 'ONLINE' : 'STANDBY'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-between text-[10px] text-neutral-500 font-mono pt-1 border-t border-white/10">
          <span className="flex items-center gap-1">
            <Mic className={`w-3 h-3 ${isVoiceListening ? 'text-emerald-400 animate-pulse' : ''}`} />
            <span>{isVoiceListening ? 'Voice Active — Say "Back" or "Band karo"' : 'SOL Vision Ready'}</span>
          </span>
          <span>Phone Cam 4s Route + Differential Motor Avoidance</span>
        </div>
      </div>
    </div>
  );
};
