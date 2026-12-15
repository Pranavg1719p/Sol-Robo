import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  ArrowLeft,
  Music,
  Play,
  Square,
  Grid3X3,
  Hand,
  Camera,
  RotateCcw,
  RefreshCw,
  Crosshair,
  Gamepad2,
  Volume2,
  VolumeX,
  Trophy,
  Music2,
} from 'lucide-react';
import { EyeMood, FunSubMode, OledEyeAnim, HardwareDirection } from '../types';
import { SolStatusVisual } from './SolStatusVisual';
import { pushOledEyeState } from '../utils/oledSync';
import { danceAudio, DANCE_TRACKS, DanceTelemetry, DanceTrackId } from '../utils/danceAudio';
import { PIANO_SCALES, pianoAudio, PianoScaleId, PianoToneId } from '../utils/pianoAudio';
import {
  AirPianoTracker,
  FingerSlotState,
  PianoMappingOrder,
  PianoSensitivity,
} from '../utils/airPianoTracker';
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
import { webSerialHardware } from '../utils/webSerialHardware';

export type { FunSubMode };

interface FunModeModalProps {
  isOpen: boolean;
  initialSubMode?: FunSubMode;
  danceTrack?: DanceTrackId;
  onDanceTrackChange?: (track: DanceTrackId) => void;
  remoteDancePlaying?: boolean;
  onDancePlayingChange?: (playing: boolean) => void;
  onSubModeChange?: (sub: FunSubMode) => void;
  onClose: () => void;
  onSwitchToGameMode?: (mode: 'object_detection' | 'control_me') => void;
}

type TttCell = 'X' | 'O' | null;
type RpsMove = 'rock' | 'paper' | 'scissors';

const WIN_LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

function checkTttWinner(board: TttCell[]): { winner: 'X' | 'O' | 'draw' | null; line: number[] | null } {
  for (const line of WIN_LINES) {
    const [a, b, c] = line;
    if (board[a] && board[a] === board[b] && board[a] === board[c]) {
      return { winner: board[a], line };
    }
  }
  if (board.every((cell) => cell !== null)) {
    return { winner: 'draw', line: null };
  }
  return { winner: null, line: null };
}

function chooseSolTttMove(board: TttCell[], fairPlay: boolean): number {
  const empty = board.map((v, i) => (v === null ? i : -1)).filter((i) => i !== -1);
  if (empty.length === 0) return -1;

  for (const idx of empty) {
    const copy = [...board];
    copy[idx] = 'O';
    if (checkTttWinner(copy).winner === 'O') return idx;
  }

  if (!fairPlay || Math.random() > 0.35) {
    for (const idx of empty) {
      const copy = [...board];
      copy[idx] = 'X';
      if (checkTttWinner(copy).winner === 'X') return idx;
    }
  }

  if (board[4] === null && (!fairPlay || Math.random() > 0.4)) return 4;
  return empty[Math.floor(Math.random() * empty.length)];
}

async function sendMotorDrive(
  dir: HardwareDirection,
  leftMotor: number,
  rightMotor: number,
  eyeAnim?: OledEyeAnim,
  lookX = 0,
  lookY = 0,
  pan = 90,
  tilt = 90,
  opts?: {
    source?: 'autonomous' | 'dance' | 'idle';
    raghavMode?: boolean;
    raghavPhaseMs?: number;
    speedScale?: number;
  }
) {
  const raghavActive = Boolean(opts?.raghavMode);
  const src = opts?.source ?? 'autonomous';
  const cmd = {
    dir,
    leftMotor,
    rightMotor,
    laser: false,
    pan,
    tilt,
    source: src,
    speedScale: opts?.speedScale ?? (src === 'dance' ? 0.56 : 0.8),
    raghavMode: raghavActive,
    raghavPhaseMs: opts?.raghavPhaseMs ?? 0,
  };
  try {
    const resp = await fetch('/api/hardware/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...cmd, eyeAnim, lookX, lookY }),
    });
    if (resp.ok) {
      const governed = await resp.json();
      if (webSerialHardware.getIsConnected() && !raghavActive && governed) {
        void webSerialHardware.sendCommand(governed);
      }
      return;
    }
  } catch {
    // Non-fatal offline
  }
  if (webSerialHardware.getIsConnected() && !raghavActive) {
    void webSerialHardware.sendCommand({
      ...cmd,
      leftMotor: Math.round(cmd.leftMotor * (cmd.speedScale || 0.8)),
      rightMotor: Math.round(cmd.rightMotor * (cmd.speedScale || 0.8)),
    });
  }
}

const RpsGestureGlyph: React.FC<{ move: RpsMove | null; size?: 'sm' | 'lg' }> = ({ move, size = 'lg' }) => {
  const dim = size === 'lg' ? 'w-12 h-12' : 'w-6 h-6';
  if (move === 'rock') {
    return (
      <svg viewBox="0 0 64 64" className={dim}>
        <rect x="14" y="18" width="36" height="30" rx="11" fill="#e5e5e5" stroke="#ffffff" strokeWidth="2.5" />
        <line x1="25" y1="18" x2="25" y2="30" stroke="#171717" strokeWidth="2.5" strokeLinecap="round" />
        <line x1="33" y1="18" x2="33" y2="30" stroke="#171717" strokeWidth="2.5" strokeLinecap="round" />
        <line x1="41" y1="18" x2="41" y2="30" stroke="#171717" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
    );
  }
  if (move === 'paper') {
    return (
      <svg viewBox="0 0 64 64" className={dim}>
        <rect x="15" y="10" width="34" height="44" rx="6" fill="#f5f5f5" stroke="#d4d4d4" strokeWidth="2.5" />
        <line x1="22" y1="22" x2="42" y2="22" stroke="#404040" strokeWidth="3" strokeLinecap="round" />
        <line x1="22" y1="31" x2="42" y2="31" stroke="#404040" strokeWidth="3" strokeLinecap="round" />
        <line x1="22" y1="40" x2="35" y2="40" stroke="#404040" strokeWidth="3" strokeLinecap="round" />
      </svg>
    );
  }
  if (move === 'scissors') {
    return (
      <svg viewBox="0 0 64 64" className={dim}>
        <line x1="18" y1="14" x2="44" y2="42" stroke="#ffffff" strokeWidth="4.5" strokeLinecap="round" />
        <line x1="46" y1="14" x2="20" y2="42" stroke="#a3a3a3" strokeWidth="4.5" strokeLinecap="round" />
        <circle cx="20" cy="48" r="6.5" fill="none" stroke="#ffffff" strokeWidth="3" />
        <circle cx="44" cy="48" r="6.5" fill="none" stroke="#a3a3a3" strokeWidth="3" />
      </svg>
    );
  }
  return <span className="text-xl font-mono text-neutral-600">—</span>;
};

export const FunModeModal: React.FC<FunModeModalProps> = ({
  isOpen,
  initialSubMode = 'menu',
  danceTrack: externalDanceTrack,
  onDanceTrackChange,
  remoteDancePlaying,
  onDancePlayingChange,
  onSubModeChange,
  onClose,
  onSwitchToGameMode,
}) => {
  const [subMode, setSubMode] = useState<FunSubMode>(initialSubMode);
  const [eyeMood, setEyeMood] = useState<EyeMood>('normal');
  const [lookTarget, setLookTarget] = useState<{ x: number; y: number } | null>(null);
  const [funMuted, setFunMuted] = useState<boolean>(() => {
    const m = getMuteState();
    return Boolean(m.globalMuted || m.sectionMutes.fun);
  });

  // Dance Mode State
  const [isDancing, setIsDancing] = useState(false);
  const [danceTrack, setDanceTrack] = useState<DanceTrackId>(externalDanceTrack || 'bezubaan_slowed');
  const [danceBars, setDanceBars] = useState<number[]>([22, 28, 35, 25, 35, 28, 22, 20, 26, 30]);
  const [danceMoveLabel, setDanceMoveLabel] = useState('READY');
  const [danceSectionLabel, setDanceSectionLabel] = useState('SELECT TRACK & PLAY');
  const danceVideoRef = useRef<HTMLVideoElement | null>(null);

  // Tic-Tac-Toe State
  const [tttBoard, setTttBoard] = useState<TttCell[]>(Array(9).fill(null));
  const [tttResult, setTttResult] = useState<'X' | 'O' | 'draw' | null>(null);
  const [tttWinLine, setTttWinLine] = useState<number[] | null>(null);
  const [tttFairCasual, setTttFairCasual] = useState(true);
  const [tttScore, setTttScore] = useState({ you: 0, sol: 0, draw: 0 });

  // Rock Paper Scissors State
  const [rpsYou, setRpsYou] = useState<RpsMove | null>(null);
  const [rpsSol, setRpsSol] = useState<RpsMove | null>(null);
  const [rpsVerdict, setRpsVerdict] = useState<string>('Choose Move or Scan Hand');
  const [rpsOutcome, setRpsOutcome] = useState<'win' | 'lose' | 'tie' | null>(null);
  const [rpsScore, setRpsScore] = useState({ you: 0, sol: 0, draw: 0 });
  const [rpsCamActive, setRpsCamActive] = useState(false);
  const [rpsCamError, setRpsCamError] = useState<string | null>(null);
  const [rpsScanningCam, setRpsScanningCam] = useState(false);
  const [rpsCountdown, setRpsCountdown] = useState<number | null>(null);
  const rpsVideoRef = useRef<HTMLVideoElement | null>(null);
  const rpsStreamRef = useRef<MediaStream | null>(null);

  // 10-Finger Both-Hands Air Piano State
  const [pianoScale, setPianoScale] = useState<PianoScaleId>('c_major');
  const [pianoTone, setPianoTone] = useState<PianoToneId>('grand');
  const [pianoOctave, setPianoOctave] = useState<-1 | 0 | 1>(0);
  const [pianoSustain, setPianoSustain] = useState(true);
  const [pianoFacing, setPianoFacing] = useState<'user' | 'environment'>('user');
  const [pianoSensitivity, setPianoSensitivity] = useState<PianoSensitivity>('normal');
  const [pianoMapping, setPianoMapping] = useState<PianoMappingOrder>('spatial');
  const [pianoHandCount, setPianoHandCount] = useState(0);
  const [pianoCamReady, setPianoCamReady] = useState(false);
  const [pianoReady, setPianoReady] = useState(false);
  const [pianoError, setPianoError] = useState<string | null>(null);
  const [pianoRetryNonce, setPianoRetryNonce] = useState(0);
  const [hasMultiCam, setHasMultiCam] = useState(false);
  const [pianoActiveKeys, setPianoActiveKeys] = useState<boolean[]>(() => new Array(10).fill(false));
  const [pianoLastNote, setPianoLastNote] = useState('Show both hands (10 fingers) & curl to play');
  const pianoVideoRef = useRef<HTMLVideoElement | null>(null);
  const pianoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pianoStreamRef = useRef<MediaStream | null>(null);
  const pianoTrackerRef = useRef<AirPianoTracker | null>(null);
  const lastPianoEyeSyncRef = useRef<number>(0);

  const pianoScaleRef = useRef(pianoScale);
  pianoScaleRef.current = pianoScale;
  const pianoToneRef = useRef(pianoTone);
  pianoToneRef.current = pianoTone;
  const pianoOctaveRef = useRef(pianoOctave);
  pianoOctaveRef.current = pianoOctave;
  const pianoSustainRef = useRef(pianoSustain);
  pianoSustainRef.current = pianoSustain;
  const pianoSensitivityRef = useRef(pianoSensitivity);
  pianoSensitivityRef.current = pianoSensitivity;
  const pianoMappingRef = useRef(pianoMapping);
  pianoMappingRef.current = pianoMapping;

  const funMutedRef = useRef(funMuted);
  funMutedRef.current = funMuted;

  useEffect(() => {
    return subscribeMutes((m) => {
      setFunMuted(Boolean(m.globalMuted || m.sectionMutes.fun));
    });
  }, []);

  const lastExternalTrackRef = useRef<DanceTrackId | undefined>(externalDanceTrack);
  const lastRemotePlayingRef = useRef<boolean | undefined>(remoteDancePlaying);

  useEffect(() => {
    if (isOpen) {
      setSubMode(initialSubMode);
    }
  }, [isOpen, initialSubMode]);

  useEffect(() => {
    if (!externalDanceTrack || externalDanceTrack === lastExternalTrackRef.current) return;
    lastExternalTrackRef.current = externalDanceTrack;
    if (externalDanceTrack !== danceTrack) {
      setDanceTrack(externalDanceTrack);
      if (isDancing) {
        void startDanceWithTrack(externalDanceTrack);
      }
    }
  }, [externalDanceTrack, danceTrack, isDancing]);

  useEffect(() => {
    if (typeof remoteDancePlaying !== 'boolean') return;
    if (remoteDancePlaying === lastRemotePlayingRef.current) return;
    lastRemotePlayingRef.current = remoteDancePlaying;
    if (!isOpen || subMode !== 'dance') return;
    if (remoteDancePlaying && !isDancing) {
      void startDanceWithTrack(danceTrack);
    } else if (!remoteDancePlaying && isDancing) {
      stopDance();
    }
  }, [remoteDancePlaying, isOpen, subMode, isDancing, danceTrack]);

  const changeSubMode = (next: FunSubMode) => {
    setSubMode(next);
    onSubModeChange?.(next);
  };

  const syncEye = (anim: OledEyeAnim, moodVal: EyeMood, lx = 0, ly = 0) => {
    setEyeMood(moodVal);
    setLookTarget(lx === 0 && ly === 0 ? null : { x: lx / 100, y: ly / 100 });
    void pushOledEyeState(anim, lx, ly);
  };

  const stopRpsCam = () => {
    detachVideoElement(rpsVideoRef.current);
    if (rpsStreamRef.current) {
      releaseCameraStream(rpsStreamRef.current);
      rpsStreamRef.current = null;
    }
    setRpsCamActive(false);
    setRpsCamError(null);
    setRpsCountdown(null);
  };

  const stopPianoCam = () => {
    pianoTrackerRef.current?.dispose();
    pianoTrackerRef.current = null;
    pianoAudio.stopAll();
    detachVideoElement(pianoVideoRef.current);
    if (pianoStreamRef.current) {
      releaseCameraStream(pianoStreamRef.current);
      pianoStreamRef.current = null;
    }
    setPianoHandCount(0);
    setPianoCamReady(false);
    setPianoReady(false);
    setPianoActiveKeys(new Array(10).fill(false));
  };

  const cleanupAllFun = (resetEye = false) => {
    danceAudio.stop();
    setIsDancing(false);
    onDancePlayingChange?.(false);
    stopRpsCam();
    stopPianoCam();
    if (webSerialHardware.getIsConnected()) {
      void webSerialHardware.sendRawLine('STOP_DANCE');
    }
    void sendMotorDrive('STOP', 0, 0, resetEye ? 'idle' : undefined, 0, 0, 90, 90, {
      source: 'idle',
      raghavMode: false,
    });
  };

  useEffect(() => {
    if (!isOpen) {
      cleanupAllFun(false);
      return;
    }

    if (subMode === 'menu') {
      danceAudio.stop();
      setIsDancing(false);
      stopRpsCam();
      stopPianoCam();
      syncEye('idle', 'normal');
      if (webSerialHardware.getIsConnected()) {
        void webSerialHardware.sendRawLine('STOP_DANCE');
      }
      void sendMotorDrive('STOP', 0, 0, 'idle', 0, 0, 90, 90, { source: 'idle', raghavMode: false });
    } else if (subMode === 'dance') {
      voiceController.stop();
      stopRpsCam();
      stopPianoCam();
      syncEye('dance', 'dance');
    } else if (subMode === 'tictactoe') {
      danceAudio.stop();
      setIsDancing(false);
      stopRpsCam();
      stopPianoCam();
      syncEye('tictactoe', 'curious');
    } else if (subMode === 'rps') {
      danceAudio.stop();
      setIsDancing(false);
      stopPianoCam();
      syncEye('rps', 'curious');
    } else if (subMode === 'piano') {
      danceAudio.stop();
      voiceController.stop();
      setIsDancing(false);
      stopRpsCam();
      pianoAudio.unlock();
      syncEye('dance', 'happy');
    }
  }, [isOpen, subMode]);

  // DANCE MODE CHOREOGRAPHY (PURE MUSIC + SYNCED MOVES)
  const startDanceWithTrack = async (trackId: DanceTrackId) => {
    danceAudio.unlock();
    voiceController.stop();
    lastExternalTrackRef.current = trackId;
    lastRemotePlayingRef.current = true;
    setDanceTrack(trackId);
    onDanceTrackChange?.(trackId);
    setIsDancing(true);
    onDancePlayingChange?.(true);
    syncEye('dance', 'dance');

    if (webSerialHardware.getIsConnected()) {
      void webSerialHardware.sendRawLine('STOP_DANCE');
    }

    const ok = await danceAudio.start(trackId, {
      videoEl: danceVideoRef.current,
      onFrame: (tel: DanceTelemetry, shouldSendCommand: boolean) => {
        setDanceBars(tel.bars);
        setDanceMoveLabel(tel.moveLabel);
        setDanceSectionLabel(tel.sectionLabel);
        const lx = Math.max(-100, Math.min(100, Math.round((tel.pan - 90) * 2)));
        const ly = Math.max(-100, Math.min(100, Math.round((tel.tilt - 90) * 2)));
        setLookTarget({ x: lx / 100, y: ly / 100 });
        if (shouldSendCommand) {
          void sendMotorDrive(tel.dir, tel.leftMotor, tel.rightMotor, 'dance', lx, ly, tel.pan, tel.tilt, {
            source: 'dance',
            raghavMode: false,
            raghavPhaseMs: 0,
          });
        }
      },
    });

    if (!ok) {
      lastRemotePlayingRef.current = false;
      setIsDancing(false);
      onDancePlayingChange?.(false);
      setDanceMoveLabel('TAP PLAY TO START');
      if (webSerialHardware.getIsConnected()) {
        void webSerialHardware.sendRawLine('STOP_DANCE');
      }
      void sendMotorDrive('STOP', 0, 0, 'dance', 0, 0, 90, 90, { source: 'idle', raghavMode: false });
    }
  };

  const stopDance = () => {
    danceAudio.stop();
    lastRemotePlayingRef.current = false;
    setIsDancing(false);
    onDancePlayingChange?.(false);
    setDanceMoveLabel('PAUSED');
    setDanceSectionLabel('SELECT TRACK & PLAY');
    setDanceBars([22, 28, 35, 25, 35, 28, 22, 20, 26, 30]);
    syncEye('dance', 'happy');
    if (webSerialHardware.getIsConnected()) {
      void webSerialHardware.sendRawLine('STOP_DANCE');
    }
    void sendMotorDrive('STOP', 0, 0, 'dance', 0, 0, 90, 90, { source: 'idle', raghavMode: false });
  };

  const toggleDance = () => {
    if (isDancing) {
      stopDance();
      return;
    }
    void startDanceWithTrack(danceTrack);
  };

  // TIC-TAC-TOE HANDLER
  const handleTttCell = (idx: number) => {
    if (tttBoard[idx] !== null || tttResult !== null) return;
    const next = [...tttBoard];
    next[idx] = 'X';
    const pCheck = checkTttWinner(next);
    if (pCheck.winner) {
      setTttBoard(next);
      setTttResult(pCheck.winner);
      setTttWinLine(pCheck.line);
      if (pCheck.winner === 'X') {
        setTttScore((s) => ({ ...s, you: s.you + 1 }));
        syncEye('sad', 'sad');
        if (!funMutedRef.current) voiceController.speak('Arre yaar! Tum jeet gaye!', { section: 'fun' });
        void sendMotorDrive('LEFT', -150, 150, 'sad');
        setTimeout(() => void sendMotorDrive('STOP', 0, 0, 'sad'), 380);
      } else {
        setTttScore((s) => ({ ...s, draw: s.draw + 1 }));
        syncEye('wink', 'wink');
      }
      return;
    }

    const aiIdx = chooseSolTttMove(next, tttFairCasual);
    if (aiIdx >= 0) next[aiIdx] = 'O';
    const aCheck = checkTttWinner(next);
    setTttBoard(next);
    if (aCheck.winner) {
      setTttResult(aCheck.winner);
      setTttWinLine(aCheck.line);
      if (aCheck.winner === 'O') {
        setTttScore((s) => ({ ...s, sol: s.sol + 1 }));
        syncEye('win', 'win');
        if (!funMutedRef.current) voiceController.speak('SOL jeet gaya!', { section: 'fun' });
        void sendMotorDrive('RIGHT', 160, -160, 'win');
        setTimeout(() => void sendMotorDrive('STOP', 0, 0, 'win'), 420);
      } else if (aCheck.winner === 'draw') {
        setTttScore((s) => ({ ...s, draw: s.draw + 1 }));
        syncEye('confused', 'wink');
      }
    } else {
      syncEye('tictactoe', 'curious');
    }
  };

  const resetTtt = () => {
    setTttBoard(Array(9).fill(null));
    setTttResult(null);
    setTttWinLine(null);
    syncEye('tictactoe', 'happy');
  };

  // ROCK PAPER SCISSORS HANDLERS
  const resolveRpsRound = (youMove: RpsMove) => {
    const choices: RpsMove[] = ['rock', 'paper', 'scissors'];
    const solMove = choices[Math.floor(Math.random() * choices.length)];
    setRpsYou(youMove);
    setRpsSol(solMove);
    setRpsOutcome(null);

    const solEyeMap: Record<RpsMove, OledEyeAnim> = {
      rock: 'rps_rock',
      paper: 'rps_paper',
      scissors: 'rps_scissors',
    };
    syncEye(solEyeMap[solMove], 'curious');

    setTimeout(() => {
      if (youMove === solMove) {
        setRpsOutcome('tie');
        setRpsVerdict(`TIE — Both chose ${solMove.toUpperCase()}`);
        setRpsScore((s) => ({ ...s, draw: s.draw + 1 }));
        syncEye(solEyeMap[solMove], 'wink');
      } else if (
        (youMove === 'rock' && solMove === 'scissors') ||
        (youMove === 'paper' && solMove === 'rock') ||
        (youMove === 'scissors' && solMove === 'paper')
      ) {
        setRpsOutcome('win');
        setRpsVerdict(`YOU WIN — ${youMove.toUpperCase()} beats ${solMove.toUpperCase()}`);
        setRpsScore((s) => ({ ...s, you: s.you + 1 }));
        syncEye('confused', 'sad');
        if (!funMutedRef.current) voiceController.speak('Arre! Main haar gaya!', { section: 'fun' });
      } else {
        setRpsOutcome('lose');
        setRpsVerdict(`SOL WINS — ${solMove.toUpperCase()} beats ${youMove.toUpperCase()}`);
        setRpsScore((s) => ({ ...s, sol: s.sol + 1 }));
        syncEye('win', 'win');
        if (!funMutedRef.current) voiceController.speak('Jeet gaya SOL!', { section: 'fun' });
      }
    }, 520);
  };

  useEffect(() => {
    if (rpsCamActive && rpsVideoRef.current && rpsStreamRef.current) {
      attachStreamToVideo(rpsVideoRef.current, rpsStreamRef.current);
    }
  }, [rpsCamActive]);

  const toggleRpsCamera = async () => {
    if (rpsCamActive) {
      stopRpsCam();
      return;
    }
    setRpsCamError(null);
    prewarmCameraFromClick('user', true);
    try {
      const stream = await acquireCameraStream({
        facingMode: 'user',
        width: 640,
        height: 480,
        priority: 'foreground',
      });
      rpsStreamRef.current = stream;
      setRpsCamActive(true);
      setRpsCamError(null);
      requestAnimationFrame(() => {
        if (rpsVideoRef.current) {
          attachStreamToVideo(rpsVideoRef.current, stream, {
            onTrackEnded: () => {
              setRpsCamActive(false);
              setRpsCamError('Camera disconnected — tap Hand Cam to restart');
            },
          });
        }
      });
    } catch (err) {
      if (!isCameraAbortError(err)) {
        const msg = formatCameraError(err);
        setRpsCamError(msg);
        setRpsVerdict(msg);
      }
    }
  };

  const captureAndDetectRpsHand = async (withFastCountdown = false) => {
    const vid = rpsVideoRef.current;
    if (!vid || vid.readyState < 2 || rpsScanningCam) return;

    if (withFastCountdown) {
      for (const n of [2, 1]) {
        setRpsCountdown(n);
        await new Promise((r) => setTimeout(r, 380));
      }
      setRpsCountdown(null);
    }

    setRpsScanningCam(true);
    setRpsVerdict('Detecting hand…');
    try {
      // Capture centered hand region (256x192 low latency!)
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 192;
      const ctx = c.getContext('2d');
      if (ctx) {
        const vw = vid.videoWidth || 640;
        const vh = vid.videoHeight || 480;
        const cw = vw * 0.72;
        const ch = vh * 0.72;
        ctx.drawImage(vid, (vw - cw) / 2, (vh - ch) / 2, cw, ch, 0, 0, 256, 192);
      }
      const b64 = c.toDataURL('image/jpeg', 0.68);
      const res = await fetch('/api/game/rps-detect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: b64 }),
      });
      const data = await res.json();
      if (data.gesture === 'rock' || data.gesture === 'paper' || data.gesture === 'scissors') {
        resolveRpsRound(data.gesture);
      } else {
        setRpsVerdict('Hand center box me rakho aur dubara Scan tap karo.');
      }
    } catch {
      setRpsVerdict('Scan retry — hold hand inside guide box.');
    } finally {
      setRpsScanningCam(false);
    }
  };

  const getActivePianoKeys = () => {
    return PIANO_SCALES[pianoScaleRef.current].keys;
  };

  const triggerPianoSlot = (slotIndex: number, velocity = 0.9, fingerLabel?: string) => {
    const keys = getActivePianoKeys();
    const keyDef = keys[slotIndex];
    if (!keyDef) return;
    pianoAudio.triggerKey(
      slotIndex,
      keyDef.frequencies,
      pianoToneRef.current,
      pianoSustainRef.current,
      velocity,
      pianoOctaveRef.current
    );
    setPianoActiveKeys((prev) => prev.map((v, i) => (i === slotIndex ? true : v)));
    setPianoLastNote(fingerLabel ? `${keyDef.label} (${fingerLabel})` : `${keyDef.label} (${keyDef.subLabel})`);

    const now = Date.now();
    if (now - lastPianoEyeSyncRef.current > 240) {
      lastPianoEyeSyncRef.current = now;
      const lx = Math.round(((slotIndex - 4.5) / 4.5) * 75);
      syncEye('dance', 'happy', lx, 15);
    }
  };

  const releasePianoSlot = (slotIndex: number) => {
    pianoAudio.releaseKey(slotIndex, pianoSustainRef.current);
    setPianoActiveKeys((prev) => prev.map((v, i) => (i === slotIndex ? false : v)));
  };

  useEffect(() => {
    if (!isOpen || subMode !== 'piano') {
      stopPianoCam();
      return;
    }

    let cancelled = false;
    setPianoError(null);
    setPianoCamReady(false);
    setPianoReady(false);
    setPianoLastNote('Starting live camera…');

    const startAirPiano = async () => {
      try {
        const stream = await acquireCameraStream({
          facingMode: pianoFacing,
          width: 640,
          height: 480,
          priority: 'foreground',
        });
        if (cancelled) {
          releaseCameraStream(stream);
          return;
        }
        pianoStreamRef.current = stream;
        if (pianoVideoRef.current) {
          attachStreamToVideo(pianoVideoRef.current, stream, {
            onFrameReady: () => {
              if (!cancelled) setPianoCamReady(true);
            },
            onTrackEnded: () => {
              if (!cancelled) {
                setPianoCamReady(false);
                setPianoError('Camera stopped unexpectedly — tap Retry Camera.');
              }
            },
          });
        }
        setPianoCamReady(true);
        setPianoLastNote('Camera live • Loading 10-finger AI…');
        void listVideoInputDevices().then((cams) => {
          if (!cancelled) setHasMultiCam(cams.length > 1);
        });

        if (cancelled || !pianoVideoRef.current || !pianoCanvasRef.current) return;

        const tracker = new AirPianoTracker();
        pianoTrackerRef.current = tracker;
        const latestSlotsRef: { current: FingerSlotState[] } = { current: [] };

        await tracker.start({
          videoEl: pianoVideoRef.current,
          canvasEl: pianoCanvasRef.current,
          mirrored: pianoFacing === 'user',
          getKeyLabels: () => getActivePianoKeys().map((k) => k.label),
          getSensitivity: () => pianoSensitivityRef.current,
          getMappingOrder: () => pianoMappingRef.current,
          onReady: () => {
            if (!cancelled) {
              setPianoReady(true);
              setPianoLastNote('Raise 1 or 2 hands — curl any of 10 fingers');
            }
          },
          onError: () => {
            if (!cancelled) {
              // Keep live video visible even if WebGL hand-tracker fails; bottom 10 keys stay playable
              setPianoReady(false);
              setPianoLastNote('Hand tracker unavailable — tap 10 keys below');
            }
          },
          onStatus: (handCount, slots) => {
            if (cancelled) return;
            latestSlotsRef.current = slots;
            setPianoHandCount((prev) => (prev !== handCount ? handCount : prev));
          },
          onNotePress: (slotIndex, velocity, fingerMeta) => {
            if (cancelled) return;
            const slotMeta = fingerMeta || latestSlotsRef.current.find((s) => s.slotIndex === slotIndex);
            const label = slotMeta ? `${slotMeta.handSide} ${slotMeta.fingerName}` : undefined;
            triggerPianoSlot(slotIndex, velocity, label);
          },
          onNoteRelease: (slotIndex) => {
            if (cancelled) return;
            releasePianoSlot(slotIndex);
          },
        });
      } catch (err) {
        if (!cancelled && !isCameraAbortError(err)) {
          setPianoCamReady(false);
          setPianoError(formatCameraError(err));
          setPianoLastNote('Touch/Click 10 keys ready');
        }
      }
    };

    void startAirPiano();
    return () => {
      cancelled = true;
      stopPianoCam();
    };
  }, [isOpen, subMode, pianoFacing, pianoRetryNonce]);

  const funCmdRef = useRef({
    handleTttCell,
    resetTtt,
    resolveRpsRound,
    toggleRpsCamera,
    captureAndDetectRpsHand,
    triggerPianoSlot,
    releasePianoSlot,
  });
  funCmdRef.current = {
    handleTttCell,
    resetTtt,
    resolveRpsRound,
    toggleRpsCamera,
    captureAndDetectRpsHand,
    triggerPianoSlot,
    releasePianoSlot,
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleCmd = (cmd: { action?: string; index?: number; move?: RpsMove; countdown?: boolean; ts?: number } | null) => {
      if (!cmd) return;
      if (cmd.action === 'TTT_MOVE' && typeof cmd.index === 'number') {
        funCmdRef.current.handleTttCell(cmd.index);
      } else if (cmd.action === 'TTT_RESET') {
        funCmdRef.current.resetTtt();
      } else if (cmd.action === 'TTT_TOGGLE_AI') {
        setTttFairCasual((v) => !v);
      } else if (cmd.action === 'RPS_THROW' && (cmd.move === 'rock' || cmd.move === 'paper' || cmd.move === 'scissors')) {
        funCmdRef.current.resolveRpsRound(cmd.move);
      } else if (cmd.action === 'RPS_CAM_TOGGLE') {
        void funCmdRef.current.toggleRpsCamera();
      } else if (cmd.action === 'RPS_SCAN') {
        void funCmdRef.current.captureAndDetectRpsHand(Boolean(cmd.countdown));
      } else if (cmd.action === 'PIANO_KEY' && typeof cmd.index === 'number') {
        const idx = cmd.index;
        funCmdRef.current.triggerPianoSlot(idx, 0.95, 'Remote');
        setTimeout(() => funCmdRef.current.releasePianoSlot(idx), 240);
      } else if (cmd.action === 'PIANO_BANK_TOGGLE' || cmd.action === 'PIANO_OCTAVE_CYCLE') {
        setPianoOctave((o) => (o === 0 ? 1 : o === 1 ? -1 : 0));
      } else if (cmd.action === 'PIANO_TONE_CYCLE') {
        setPianoTone((t) => (t === 'grand' ? 'epiano' : t === 'epiano' ? 'synth' : t === 'synth' ? 'flute' : 'grand'));
      } else if (cmd.action === 'FLIP_PIANO_CAM') {
        setPianoFacing((f) => (f === 'user' ? 'environment' : 'user'));
      }
    };
    const pending = (window as unknown as { __solPendingCmd?: { action?: string; index?: number; move?: RpsMove; countdown?: boolean; ts?: number } }).__solPendingCmd;
    if (pending && typeof pending.ts === 'number' && Date.now() - pending.ts < 1500) {
      handleCmd(pending);
    }
    const onCustom = (e: Event) => handleCmd((e as CustomEvent).detail);
    window.addEventListener('sol-chest-command', onCustom);
    return () => window.removeEventListener('sol-chest-command', onCustom);
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/92 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 safe-left safe-right safe-top safe-bottom font-sans">
      <div className="relative w-full max-w-[900px] h-[94vh] max-h-[430px] bg-neutral-950 rounded-[26px] border border-white/15 p-3 sm:p-4 flex flex-col justify-between overflow-hidden shadow-2xl">
        {/* TOP HEADER */}
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/10">
          <div className="flex items-center gap-2">
            {subMode !== 'menu' && (
              <button
                onClick={() => changeSubMode('menu')}
                className="min-h-[36px] min-w-[36px] p-1.5 rounded-full bg-neutral-900 hover:bg-neutral-800 border border-white/15 text-neutral-200 cursor-pointer flex items-center justify-center"
                title="Back to Fun Hub"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <h2 className="text-xs sm:text-sm font-bold tracking-wider uppercase font-mono text-white">
              {subMode === 'menu'
                ? 'SOL Fun Mode'
                : subMode === 'dance'
                ? 'Dance Stage'
                : subMode === 'piano'
                ? 'Air Piano (10 Fingers)'
                : subMode === 'tictactoe'
                ? 'Tic-Tac-Toe Arena'
                : 'Rock Paper Scissors'}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setSectionMuted('fun', !funMuted)}
              className={`min-h-[36px] px-2.5 py-1 rounded-xl border text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                funMuted
                  ? 'bg-red-950/70 border-red-700/60 text-red-200'
                  : 'bg-neutral-900 hover:bg-neutral-800 border-white/15 text-neutral-200'
              }`}
              title={funMuted ? 'Unmute Fun Mode' : 'Mute Fun Mode'}
            >
              {funMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{funMuted ? 'Muted' : 'Voice'}</span>
            </button>

            <button
              onClick={() => {
                cleanupAllFun(true);
                void pushOledEyeState('idle', 0, 0);
                onClose();
              }}
              className="w-9 h-9 rounded-full bg-neutral-900 hover:bg-neutral-800 border border-white/15 text-neutral-300 hover:text-white flex items-center justify-center cursor-pointer"
              title="Exit Fun Mode"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* HUB MENU */}
        {subMode === 'menu' && (
          <div className="flex-1 flex flex-col justify-between py-2 gap-2.5 min-h-0">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 flex-1">
              <button
                onClick={() => changeSubMode('dance')}
                className="rounded-2xl bg-black hover:bg-neutral-900 border border-neutral-800 hover:border-white/50 p-2.5 flex flex-col items-center justify-center text-center gap-1.5 transition-all cursor-pointer active:scale-[0.98]"
              >
                <div className="w-10 h-10 rounded-xl bg-neutral-900 border border-neutral-700 flex items-center justify-center">
                  <Music className="w-4.5 h-4.5 text-white" />
                </div>
                <div className="text-xs font-bold text-white">Dance Stage</div>
                <p className="text-[10px] text-neutral-400 leading-tight">
                  Bezubaan slow-mo &amp; beat wheels
                </p>
              </button>

              <button
                data-camera-trigger="true"
                onClick={() => {
                  prewarmCameraFromClick(pianoFacing, true);
                  changeSubMode('piano');
                }}
                className="rounded-2xl bg-black hover:bg-neutral-900 border border-neutral-800 hover:border-sky-400/60 p-2.5 flex flex-col items-center justify-center text-center gap-1.5 transition-all cursor-pointer active:scale-[0.98]"
              >
                <div className="w-10 h-10 rounded-xl bg-sky-950/60 border border-sky-500/40 flex items-center justify-center">
                  <Music2 className="w-4.5 h-4.5 text-sky-300" />
                </div>
                <div className="text-xs font-bold text-white">Air Piano</div>
                <p className="text-[10px] text-neutral-400 leading-tight">
                  All 10 fingers dual-hand air keys
                </p>
              </button>

              <button
                onClick={() => changeSubMode('tictactoe')}
                className="rounded-2xl bg-black hover:bg-neutral-900 border border-neutral-800 hover:border-white/50 p-2.5 flex flex-col items-center justify-center text-center gap-1.5 transition-all cursor-pointer active:scale-[0.98]"
              >
                <div className="w-10 h-10 rounded-xl bg-neutral-900 border border-neutral-700 flex items-center justify-center">
                  <Grid3X3 className="w-4.5 h-4.5 text-neutral-200" />
                </div>
                <div className="text-xs font-bold text-white">Tic-Tac-Toe</div>
                <p className="text-[10px] text-neutral-400 leading-tight">
                  Live SOL eye 3×3 arena
                </p>
              </button>

              <button
                onClick={() => changeSubMode('rps')}
                className="rounded-2xl bg-black hover:bg-neutral-900 border border-neutral-800 hover:border-white/50 p-2.5 flex flex-col items-center justify-center text-center gap-1.5 transition-all cursor-pointer active:scale-[0.98]"
              >
                <div className="w-10 h-10 rounded-xl bg-neutral-900 border border-neutral-700 flex items-center justify-center">
                  <Hand className="w-4.5 h-4.5 text-neutral-200" />
                </div>
                <div className="text-xs font-bold text-white">R-P-S</div>
                <p className="text-[10px] text-neutral-400 leading-tight">
                  Fast hand cam or tap battle
                </p>
              </button>
            </div>

            {onSwitchToGameMode && (
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/10">
                <span className="text-[11px] font-mono text-neutral-400">Robot Vision &amp; RC:</span>
                <div className="flex items-center gap-2">
                  <button
                    data-camera-trigger="true"
                    onClick={() => {
                      prewarmCameraFromClick('environment', true);
                      cleanupAllFun();
                      onSwitchToGameMode('object_detection');
                    }}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-white/15 text-xs font-mono text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Crosshair className="w-3.5 h-3.5 text-neutral-300" />
                    <span>Object Detection</span>
                  </button>
                  <button
                    data-camera-trigger="true"
                    onClick={() => {
                      prewarmCameraFromClick('environment', true);
                      cleanupAllFun();
                      onSwitchToGameMode('control_me');
                    }}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-white/15 text-xs font-mono text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Gamepad2 className="w-3.5 h-3.5 text-neutral-300" />
                    <span>Control Me</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 1. CLEAN FULL-WIDTH DANCE STAGE (UNWANTED SIDEBAR REMOVED) */}
        {subMode === 'dance' && (
          <div className="flex-1 flex flex-col justify-between gap-2.5 py-2 min-h-0">
            {/* Top Track Chooser */}
            <div className="grid grid-cols-2 gap-2.5">
              {DANCE_TRACKS.map((trk) => {
                const selected = danceTrack === trk.id;
                return (
                  <button
                    key={trk.id}
                    onClick={() => {
                      if (isDancing && trk.id !== danceTrack) {
                        void startDanceWithTrack(trk.id);
                      } else {
                        setDanceTrack(trk.id);
                        onDanceTrackChange?.(trk.id);
                      }
                    }}
                    className={`p-2.5 rounded-2xl border text-left cursor-pointer transition-all flex items-center justify-between gap-2 ${
                      selected
                        ? 'bg-white text-black border-white shadow-lg'
                        : 'bg-black text-neutral-200 border-white/10 hover:border-white/30'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-mono font-black truncate">{trk.title}</div>
                      <p className={`text-[10px] truncate ${selected ? 'text-neutral-700' : 'text-neutral-500'}`}>
                        {trk.subtitle}
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-lg text-[9px] font-mono font-bold shrink-0 ${
                        selected ? 'bg-black text-white' : 'bg-neutral-900 text-neutral-300'
                      }`}
                    >
                      {trk.badge}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Center Full-Width Rhythm Visualizer */}
            <div className="flex-1 min-h-0 rounded-2xl bg-black border border-white/10 px-4 py-2 flex items-center justify-between gap-4 relative overflow-hidden">
              <div className="flex items-center gap-4 z-10">
                <SolStatusVisual mood={isDancing ? 'dance' : 'happy'} size="md" label={isDancing ? 'GROOVE' : 'BEAT'} />
              </div>

              <video
                ref={danceVideoRef}
                src="/assets/aistudio/WhatsApp_Video_2026-11-21_at_3.02.39_PM_45aa8a6c.mp4"
                playsInline
                muted
                loop
                preload="auto"
                className={
                  danceTrack === 'uploaded_video'
                    ? 'h-full max-h-[125px] aspect-video rounded-xl object-cover border border-white/15 bg-black shrink-0 z-10'
                    : 'w-px h-px opacity-0 pointer-events-none absolute -z-10'
                }
              />

              <div className="flex-1 h-full flex flex-col justify-between py-1 z-10">
                <div className="flex items-center justify-between text-[10px] font-mono">
                  <span className="text-neutral-400 truncate">{danceSectionLabel}</span>
                  <span className="text-neutral-200 font-bold shrink-0">{danceMoveLabel}</span>
                </div>
                <div className="flex-1 flex items-end justify-center gap-1.5 pt-2">
                  {danceBars.map((hPct, idx) => (
                    <div
                      key={idx}
                      className="flex-1 max-w-[22px] rounded-t-md bg-gradient-to-t from-neutral-500 to-white transition-all duration-75"
                      style={{ height: `${isDancing ? hPct : 16}%`, opacity: isDancing ? 0.95 : 0.25 }}
                    />
                  ))}
                </div>
              </div>
            </div>

            {/* Bottom Play/Stop Control */}
            <button
              onClick={toggleDance}
              className={`min-h-[44px] w-full py-2.5 rounded-2xl font-mono text-xs font-black flex items-center justify-center gap-2 cursor-pointer transition-all whitespace-nowrap ${
                isDancing
                  ? 'bg-red-600 hover:bg-red-500 text-white'
                  : 'bg-white hover:bg-neutral-200 text-black'
              }`}
            >
              {isDancing ? <Square className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current" />}
              <span>
                {isDancing
                  ? 'STOP DANCE'
                  : danceTrack === 'bezubaan_slowed'
                  ? 'PLAY BEZUBAAN SLOW-MO'
                  : 'PLAY ONGZY BONGZY'}
              </span>
            </button>
          </div>
        )}

        {/* 2. REDESIGNED TIC-TAC-TOE ARENA */}
        {subMode === 'tictactoe' && (
          <div className="flex-1 grid grid-cols-12 gap-3 py-2 min-h-0 items-stretch">
            <div className="col-span-6 rounded-2xl bg-black border border-white/10 p-3 flex items-center justify-center">
              <div className="grid grid-cols-3 gap-2.5 w-52 h-52 sm:w-56 sm:h-56">
                {tttBoard.map((cell, i) => {
                  const isWinCell = tttWinLine?.includes(i);
                  return (
                    <button
                      key={i}
                      onClick={() => handleTttCell(i)}
                      className={`rounded-2xl border flex items-center justify-center transition-all cursor-pointer active:scale-95 ${
                        isWinCell
                          ? 'bg-white/15 border-white shadow-[0_0_20px_rgba(255,255,255,0.28)]'
                          : 'bg-neutral-950 border-white/10 hover:border-white/35'
                      }`}
                    >
                      {cell === 'X' && (
                        <svg viewBox="0 0 40 40" className="w-9 h-9">
                          <line x1="9" y1="9" x2="31" y2="31" stroke="#ffffff" strokeWidth="5" strokeLinecap="round" />
                          <line x1="31" y1="9" x2="9" y2="31" stroke="#ffffff" strokeWidth="5" strokeLinecap="round" />
                        </svg>
                      )}
                      {cell === 'O' && (
                        <svg viewBox="0 0 40 40" className="w-9 h-9">
                          <circle cx="20" cy="20" r="11.5" fill="none" stroke="#a3a3a3" strokeWidth="5" />
                        </svg>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="col-span-6 flex flex-col justify-between gap-2 bg-black rounded-2xl border border-white/10 p-3">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-mono font-bold text-white flex items-center gap-1.5">
                  <Trophy className="w-3.5 h-3.5 text-neutral-300" />
                  <span>
                    {tttResult === 'X'
                      ? 'YOU WON!'
                      : tttResult === 'O'
                      ? 'SOL WON!'
                      : tttResult === 'draw'
                      ? 'MATCH DRAW'
                      : 'YOUR TURN (X)'}
                  </span>
                </span>
                <button
                  onClick={() => setTttFairCasual((v) => !v)}
                  className="px-2.5 py-1 rounded-lg bg-neutral-900 border border-white/15 text-[10px] font-mono text-neutral-300 cursor-pointer"
                >
                  {tttFairCasual ? 'Casual AI' : 'Pro AI'}
                </button>
              </div>

              <div className="flex-1 flex items-center justify-center">
                <SolStatusVisual mood={eyeMood} size="sm" label={tttResult === 'O' ? 'SOL WIN' : tttResult === 'X' ? 'YOU WIN' : 'TTT'} />
              </div>

              <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-xs">
                <div className="p-2 rounded-xl bg-neutral-950 border border-white/10">
                  <span className="text-[9px] text-neutral-300 block">YOU (X)</span>
                  <span className="font-bold text-white">{tttScore.you}</span>
                </div>
                <div className="p-2 rounded-xl bg-neutral-950 border border-white/10">
                  <span className="text-[9px] text-neutral-500 block">DRAW</span>
                  <span className="font-bold text-neutral-300">{tttScore.draw}</span>
                </div>
                <div className="p-2 rounded-xl bg-neutral-950 border border-white/10">
                  <span className="text-[9px] text-neutral-400 block">SOL (O)</span>
                  <span className="font-bold text-white">{tttScore.sol}</span>
                </div>
              </div>

              <button
                onClick={resetTtt}
                className="min-h-[40px] w-full py-2 rounded-xl bg-white hover:bg-neutral-200 text-black text-xs font-bold font-mono flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{tttResult ? 'Play Again' : 'Reset Board'}</span>
              </button>
            </div>
          </div>
        )}

        {/* 4. REDESIGNED ROCK PAPER SCISSORS WITH FAST CALIBRATED HAND CAM */}
        {subMode === 'rps' && (
          <div className="flex-1 grid grid-cols-12 gap-3 py-2 min-h-0 items-stretch">
            <div className="col-span-7 rounded-2xl bg-black border border-white/10 p-3 flex flex-col justify-between gap-2">
              <div className="flex items-center justify-between text-xs font-mono gap-2">
                <span
                  className={`font-bold truncate ${
                    rpsOutcome === 'win'
                      ? 'text-white'
                      : rpsOutcome === 'lose'
                      ? 'text-neutral-300'
                      : 'text-neutral-200'
                  }`}
                >
                  {rpsVerdict}
                </span>
                <button
                  data-camera-trigger="true"
                  onClick={toggleRpsCamera}
                  className={`min-h-[34px] px-2.5 py-1 rounded-lg border text-[11px] flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap ${
                    rpsCamActive
                      ? 'bg-white text-black border-white'
                      : 'bg-neutral-900 border-white/15 text-white'
                  }`}
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{rpsCamActive ? 'Hide Cam' : 'Hand Cam'}</span>
                </button>
              </div>

              {rpsCamError && !rpsCamActive && (
                <div className="rounded-xl bg-red-950/75 border border-red-500/40 px-2.5 py-1.5 flex items-center justify-between gap-2 text-[10px] font-mono text-red-100">
                  <span className="truncate">{rpsCamError}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      data-camera-trigger="true"
                      onClick={toggleRpsCamera}
                      className="px-2 py-0.5 rounded bg-white text-black font-bold cursor-pointer"
                    >
                      Allow Cam
                    </button>
                    {isRunningInIframe() && typeof window !== 'undefined' && (
                      <a
                        href={window.location.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2 py-0.5 rounded bg-sky-400 text-black font-bold"
                      >
                        Open Tab
                      </a>
                    )}
                  </div>
                </div>
              )}

              {rpsCamActive ? (
                <div className="relative flex-1 rounded-xl bg-neutral-950 border border-white/10 overflow-hidden flex items-center justify-center min-h-0">
                  <video ref={rpsVideoRef} autoPlay playsInline muted className="w-full h-full object-cover scale-x-[-1]" />
                  {/* Calibrated Hand Alignment Frame */}
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="w-36 h-36 rounded-2xl border-2 border-dashed border-white/75 flex items-center justify-center">
                      {rpsCountdown !== null ? (
                        <span className="text-4xl font-mono font-black text-white drop-shadow-lg">{rpsCountdown}</span>
                      ) : (
                        <span className="text-[10px] font-mono text-neutral-200 bg-black/70 px-2 py-0.5 rounded">
                          HOLD HAND HERE
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="absolute bottom-2 inset-x-2 flex items-center justify-center gap-2">
                    <button
                      onClick={() => void captureAndDetectRpsHand(false)}
                      disabled={rpsScanningCam}
                      className="min-h-[36px] px-4 py-1.5 rounded-xl bg-white hover:bg-neutral-200 text-black font-mono text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      {rpsScanningCam ? 'Detecting…' : 'Instant Scan'}
                    </button>
                    <button
                      onClick={() => void captureAndDetectRpsHand(true)}
                      disabled={rpsScanningCam}
                      className="min-h-[36px] px-3 py-1.5 rounded-xl bg-neutral-800 hover:bg-neutral-700 border border-white/25 text-white font-mono text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      2s Shoot
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3 flex-1 items-center">
                  <div className="h-full rounded-2xl bg-neutral-950 border border-white/10 flex flex-col items-center justify-center gap-1.5 p-2">
                    <span className="text-[10px] font-mono text-neutral-300">YOU</span>
                    <RpsGestureGlyph move={rpsYou} size="lg" />
                    <span className="text-xs font-mono font-bold text-white uppercase">{rpsYou || 'Ready'}</span>
                  </div>
                  <div className="h-full rounded-2xl bg-neutral-950 border border-white/10 flex flex-col items-center justify-center gap-1.5 p-2">
                    <span className="text-[10px] font-mono text-neutral-400">SOL</span>
                    <RpsGestureGlyph move={rpsSol} size="lg" />
                    <span className="text-xs font-mono font-bold text-white uppercase">{rpsSol || 'Ready'}</span>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-3 gap-2">
                {(['rock', 'paper', 'scissors'] as RpsMove[]).map((mv) => (
                  <button
                    key={mv}
                    onClick={() => resolveRpsRound(mv)}
                    className="min-h-[40px] py-1.5 rounded-xl bg-white hover:bg-neutral-200 text-black font-mono text-xs font-black uppercase cursor-pointer active:scale-95 flex items-center justify-center gap-1.5"
                  >
                    <RpsGestureGlyph move={mv} size="sm" />
                    <span>{mv}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="col-span-5 flex flex-col justify-between gap-2 bg-black rounded-2xl border border-white/10 p-3">
              <div className="flex-1 flex items-center justify-center">
                <SolStatusVisual mood={eyeMood} size="sm" label="R-P-S" />
              </div>
              <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-xs">
                <div className="p-2 rounded-xl bg-neutral-950 border border-white/10">
                  <span className="text-[9px] text-neutral-300 block">YOU</span>
                  <span className="font-bold text-white">{rpsScore.you}</span>
                </div>
                <div className="p-2 rounded-xl bg-neutral-950 border border-white/10">
                  <span className="text-[9px] text-neutral-500 block">TIE</span>
                  <span className="font-bold text-neutral-300">{rpsScore.draw}</span>
                </div>
                <div className="p-2 rounded-xl bg-neutral-950 border border-white/10">
                  <span className="text-[9px] text-neutral-400 block">SOL</span>
                  <span className="font-bold text-white">{rpsScore.sol}</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 5. 10-FINGER DUAL-HAND AIR PIANO */}
        {subMode === 'piano' && (
          <div className="flex-1 flex flex-col justify-between gap-2 pt-1.5 min-h-0">
            {/* Top Sound & Tracking Controls Bar */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 shrink-0">
              <div className="flex items-center gap-1">
                {(['c_major', 'pentatonic', 'raag', 'chords'] as PianoScaleId[]).map((sId) => {
                  const active = pianoScale === sId;
                  return (
                    <button
                      key={sId}
                      onClick={() => setPianoScale(sId)}
                      className={`px-2.5 py-1 rounded-lg border text-[10px] font-mono font-bold cursor-pointer transition-all ${
                        active
                          ? 'bg-white text-black border-white'
                          : 'bg-black text-neutral-300 border-white/15 hover:border-white/35'
                      }`}
                    >
                      {PIANO_SCALES[sId].shortName}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1 text-[10px] font-mono">
                <button
                  onClick={() =>
                    setPianoTone((t) =>
                      t === 'grand' ? 'epiano' : t === 'epiano' ? 'synth' : t === 'synth' ? 'flute' : 'grand'
                    )
                  }
                  className={`py-1 px-2 rounded-lg border font-bold cursor-pointer whitespace-nowrap ${
                    pianoTone === 'flute'
                      ? 'bg-emerald-400 text-black border-emerald-300'
                      : 'bg-black hover:bg-neutral-900 border-white/15 text-neutral-200'
                  }`}
                >
                  {pianoTone === 'grand'
                    ? 'Grand'
                    : pianoTone === 'epiano'
                    ? 'E-Piano'
                    : pianoTone === 'synth'
                    ? 'Synth'
                    : 'Flute'}
                </button>

                <button
                  onClick={() => setPianoOctave((o) => (o === 0 ? 1 : o === 1 ? -1 : 0))}
                  className={`py-1 px-2 rounded-lg border font-bold cursor-pointer whitespace-nowrap ${
                    pianoOctave !== 0
                      ? 'bg-amber-400 text-black border-amber-300'
                      : 'bg-black border-white/15 text-neutral-200'
                  }`}
                >
                  Oct {pianoOctave === 1 ? '+1' : pianoOctave === -1 ? '-1' : '0'}
                </button>

                <button
                  onClick={() => setPianoSustain((s) => !s)}
                  className={`py-1 px-2 rounded-lg border font-bold cursor-pointer whitespace-nowrap ${
                    pianoSustain
                      ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                      : 'bg-black border-white/15 text-neutral-400'
                  }`}
                >
                  Sustain {pianoSustain ? 'ON' : 'OFF'}
                </button>

                <button
                  onClick={() =>
                    setPianoSensitivity((s) => (s === 'easy' ? 'normal' : s === 'normal' ? 'sharp' : 'easy'))
                  }
                  className="py-1 px-2 rounded-lg bg-black hover:bg-neutral-900 border border-white/15 text-neutral-200 cursor-pointer whitespace-nowrap"
                >
                  Curl: {pianoSensitivity === 'easy' ? 'Easy' : pianoSensitivity === 'normal' ? 'Norm' : 'Deep'}
                </button>

                <button
                  onClick={() => setPianoMapping((m) => (m === 'spatial' ? 'anatomical' : 'spatial'))}
                  className="py-1 px-2 rounded-lg bg-black hover:bg-neutral-900 border border-white/15 text-neutral-200 cursor-pointer whitespace-nowrap"
                >
                  {pianoMapping === 'spatial' ? 'L→R' : 'Hand'}
                </button>

                <button
                  onClick={() => {
                    setPreferredCameraDeviceId(null);
                    setPianoFacing((f) => (f === 'user' ? 'environment' : 'user'));
                  }}
                  className="py-1 px-2 rounded-lg bg-black hover:bg-neutral-900 border border-white/15 text-white flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>{pianoFacing === 'user' ? 'Front' : 'Rear'}</span>
                </button>

                {hasMultiCam && (
                  <button
                    onClick={() => {
                      void cycleCameraDevice(pianoStreamRef.current).then(() => {
                        setPianoRetryNonce((n) => n + 1);
                      });
                    }}
                    className="py-1 px-2 rounded-lg bg-black hover:bg-neutral-900 border border-white/15 text-sky-300 flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    title="Switch webcam device"
                  >
                    <Camera className="w-3 h-3" />
                    <span>Cam</span>
                  </button>
                )}
              </div>
            </div>

            {/* Wide Dual-Hand Camera Feed + 10-Fingertip Canvas Overlay */}
            <div className="relative flex-1 min-h-0 rounded-2xl bg-black border border-white/10 overflow-hidden flex items-center justify-center">
              <video
                ref={pianoVideoRef}
                autoPlay
                playsInline
                muted
                className={`w-full h-full object-cover ${pianoFacing === 'user' ? 'scale-x-[-1]' : ''}`}
              />
              <canvas
                ref={pianoCanvasRef}
                className="absolute inset-0 w-full h-full pointer-events-none"
              />

              {(pianoError || !pianoCamReady) && (
                <div className="absolute inset-0 z-10 bg-black/82 flex flex-col items-center justify-center p-4 text-center gap-2">
                  <Camera className="w-7 h-7 text-neutral-400" />
                  <p className="text-xs font-mono text-neutral-200 max-w-sm">
                    {pianoError || 'Tap Allow Camera if browser permission prompt did not open'}
                  </p>
                  <div className="flex items-center gap-2 flex-wrap justify-center">
                    <button
                      data-camera-trigger="true"
                      onClick={() => {
                        stopPianoCam();
                        prewarmCameraFromClick(pianoFacing, true);
                        setPianoError(null);
                        setPianoRetryNonce((n) => n + 1);
                      }}
                      className="px-3.5 py-1.5 rounded-xl bg-white hover:bg-neutral-200 text-black font-mono text-xs font-bold cursor-pointer flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>{pianoError ? 'Retry Camera' : 'Allow Camera'}</span>
                    </button>
                    {pianoError && isRunningInIframe() && typeof window !== 'undefined' && (
                      <a
                        href={window.location.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3.5 py-1.5 rounded-xl bg-sky-400 hover:bg-sky-300 text-black font-mono text-xs font-bold"
                      >
                        Open in New Tab
                      </a>
                    )}
                  </div>
                </div>
              )}

              {/* Compact Top Tracking Status */}
              <div className="absolute top-2 left-2 right-2 px-2.5 py-1 rounded-xl bg-black/75 border border-white/15 flex items-center justify-between gap-2 text-[10px] font-mono">
                <span className="flex items-center gap-1.5 text-white font-bold truncate">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      pianoHandCount === 2
                        ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]'
                        : pianoHandCount === 1
                        ? 'bg-sky-400 shadow-[0_0_8px_#38bdf8]'
                        : pianoCamReady
                        ? 'bg-amber-400'
                        : 'bg-neutral-500'
                    }`}
                  />
                  <span>
                    {pianoError
                      ? 'Camera Unavailable — Keys Ready'
                      : !pianoCamReady
                      ? 'Starting Live Camera…'
                      : !pianoReady
                      ? 'Camera Live • Loading 10-Finger AI…'
                      : pianoHandCount === 2
                      ? '10 Fingers Active (Both Hands)'
                      : pianoHandCount === 1
                      ? '5 Fingers Active (Show 2nd Hand)'
                      : 'Show Both Hands in Frame'}
                  </span>
                </span>
                <span className="text-sky-300 font-bold truncate">{pianoLastNote}</span>
              </div>
            </div>

            {/* Bottom Full-Width 10-Key Interactive Air Piano Keyboard */}
            <div className="grid grid-cols-10 gap-1 sm:gap-1.5 h-[84px] shrink-0">
              {PIANO_SCALES[pianoScale].keys.map((keyDef, idx) => {
                const pressed = pianoActiveKeys[idx];
                const isLeftHand = idx < 5;
                const fingerTags = ['L5', 'L4', 'L3', 'L2', 'L1', 'R1', 'R2', 'R3', 'R4', 'R5'];
                return (
                  <button
                    key={keyDef.id}
                    onPointerDown={() => triggerPianoSlot(idx, 0.95, 'Touch')}
                    onPointerUp={() => releasePianoSlot(idx)}
                    onPointerLeave={() => {
                      if (pressed) releasePianoSlot(idx);
                    }}
                    className={`rounded-xl border flex flex-col items-center justify-between py-1.5 px-0.5 transition-all duration-75 cursor-pointer select-none ${
                      pressed
                        ? isLeftHand
                          ? 'bg-sky-400 text-black border-white shadow-[0_0_20px_rgba(56,189,248,0.65)] translate-y-[2px]'
                          : 'bg-amber-400 text-black border-white shadow-[0_0_20px_rgba(251,191,36,0.65)] translate-y-[2px]'
                        : isLeftHand
                        ? 'bg-neutral-950 hover:bg-neutral-900 text-white border-sky-500/30'
                        : 'bg-neutral-950 hover:bg-neutral-900 text-white border-amber-500/30'
                    }`}
                  >
                    <span
                      className={`w-4/5 h-1 rounded-full ${
                        pressed
                          ? 'bg-black/40'
                          : isLeftHand
                          ? 'bg-sky-400/50'
                          : 'bg-amber-400/50'
                      }`}
                    />
                    <div className="text-center leading-none">
                      <div className="text-xs sm:text-sm font-mono font-black">{keyDef.label}</div>
                      <div
                        className={`text-[9px] font-mono mt-0.5 ${
                          pressed ? 'text-black/75 font-bold' : 'text-neutral-400'
                        }`}
                      >
                        {keyDef.subLabel}
                      </div>
                    </div>
                    <span
                      className={`text-[8px] font-mono font-bold px-1 rounded ${
                        pressed
                          ? 'bg-black text-white'
                          : isLeftHand
                          ? 'bg-sky-950/70 text-sky-300'
                          : 'bg-amber-950/70 text-amber-300'
                      }`}
                    >
                      {fingerTags[idx]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
