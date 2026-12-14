import React, { useEffect, useRef, useState } from 'react';
import {
  Zap,
  Gauge,
  Volume2,
  VolumeX,
  Camera,
  Radio,
  OctagonX,
  Sliders,
  Gamepad2,
  Eye,
  BookOpen,
  Sparkles,
  Music,
  Music2,
  Play,
  Square,
  Trees,
  Mountain,
  Waves,
  ShieldAlert,
  ShieldOff,
  Crosshair,
  Grid3X3,
  Hand,
  Home,
  CheckCircle2,
  Circle,
  Plus,
  Trash2,
  RotateCcw,
  RefreshCw,
  ScanFace,
  BellRing,
  Send,
  CalendarClock,
  ListChecks,
  Wifi,
  Coffee,
} from 'lucide-react';
import {
  getBackendBaseUrl,
  isHostedUiOnlyOrigin,
  subscribeBackendChange,
} from '../utils/backendConfig';
import { BackendConnectModal } from './BackendConnectModal';
import {
  ChestMode,
  ChestSyncState,
  DanceTrackId,
  FunSubMode,
  GameSubMode,
  HardwareCommand,
  HardwareDirection,
  MeditationEnv,
  OledEyeAnim,
  SolAction,
  TaskItem,
  UpcomingTask,
  VoiceSection,
} from '../types';


type ControllerTab = 'master' | 'drive';

const DEFAULT_CHEST_STATE: ChestSyncState = {
  activeMode: 'dashboard',
  funSubMode: 'menu',
  gameSubMode: 'menu',
  meditationEnv: 'forest',
  meditationActive: false,
  danceTrack: 'bezubaan_slowed',
  dancePlaying: false,
  globalMuted: false,
  sectionMutes: {
    dashboard: false,
    study: false,
    fun: false,
    meditation: false,
    vision: false,
    chill: false,
    assistant: false,
    normal: false,
  },
  studyAlarmEnabled: true,
  updatedAt: Date.now(),
};

const SECTION_LABELS: Array<{ id: VoiceSection; label: string }> = [
  { id: 'dashboard', label: 'Home' },
  { id: 'study', label: 'Study' },
  { id: 'chill', label: 'Chill' },
  { id: 'fun', label: 'Fun' },
  { id: 'meditation', label: 'Meditation' },
  { id: 'vision', label: 'Vision' },
  { id: 'normal', label: 'Normal' },
  { id: 'assistant', label: 'Assistant' },
];

const OLED_EXPRESSIONS: Array<{ anim: OledEyeAnim; label: string }> = [
  { anim: 'idle', label: 'Normal' },
  { anim: 'study', label: 'Study' },
  { anim: 'dance', label: 'Dance' },
  { anim: 'meditate', label: 'Meditate' },
  { anim: 'alert', label: 'Object' },
  { anim: 'rps', label: 'R-P-S' },
  { anim: 'tictactoe', label: 'TTT' },
  { anim: 'control', label: 'Control' },
  { anim: 'win', label: 'Victory' },
  { anim: 'confused', label: 'Confused' },
];

export const AndroidControllerView: React.FC = () => {
  const [activeTab, setActiveTab] = useState<ControllerTab>('master');
  const [wsConnected, setWsConnected] = useState(false);
  const [robotCamOnline, setRobotCamOnline] = useState(false);
  const [hwConnectedCount, setHwConnectedCount] = useState(0);
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [speedScale, setSpeedScale] = useState<number>(0.8);
  const [laserOn, setLaserOn] = useState(false);
  const [activeDir, setActiveDir] = useState<HardwareDirection>('STOP');
  const [knobOffset, setKnobOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [speakText, setSpeakText] = useState('');
  const [chestState, setChestState] = useState<ChestSyncState>(DEFAULT_CHEST_STATE);

  // Live OLED Mirror State
  const [liveEyeAnim, setLiveEyeAnim] = useState<OledEyeAnim>('idle');
  const [liveLookX, setLiveLookX] = useState<number>(0);
  const [liveLookY, setLiveLookY] = useState<number>(0);

  // Tasks, Reminder & Upcoming Synced State
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [reminder, setReminder] = useState('Keep going!');
  const [reminderDraft, setReminderDraft] = useState('Keep going!');
  const [upcomingTask, setUpcomingTask] = useState<UpcomingTask>({
    title: 'Drink Water',
    time: '8:00 PM',
    dateLabel: 'Today',
  });
  const [upcomingTitleDraft, setUpcomingTitleDraft] = useState('Drink Water');
  const [upcomingTimeDraft, setUpcomingTimeDraft] = useState('8:00 PM');
  const [selectedModel, setSelectedModel] = useState('gemini-4-hydrogen');
  const [backendUrl, setBackendUrl] = useState<string>(() => getBackendBaseUrl());
  const [isBackendModalOpen, setIsBackendModalOpen] = useState<boolean>(() => {
    return isHostedUiOnlyOrigin() && !getBackendBaseUrl();
  });

  // Remote Vision & Ask SOL State
  const [visionTargetInput, setVisionTargetInput] = useState('');
  const [askPrompt, setAskPrompt] = useState('');
  const [askLoading, setAskLoading] = useState(false);
  const [askReply, setAskReply] = useState<string | null>(null);
  const [speakAskOnRobot, setSpeakAskOnRobot] = useState(true);

  const wsRef = useRef<WebSocket | null>(null);
  const padRef = useRef<HTMLDivElement | null>(null);
  const lastSentAtRef = useRef<number>(0);
  const prevUrlRef = useRef<string | null>(null);
  const draggingRef = useRef(false);

  // Hydrate chest state, synced tasks/reminder/upcoming + live WebSocket connection
  useEffect(() => {
    const unsubBackend = subscribeBackendChange((next) => {
      setBackendUrl(next);
    });
    return unsubBackend;
  }, []);

  useEffect(() => {
    fetch('/api/chest/state')
      .then((r) => r.json())
      .then((data) => {
        if (data && typeof data === 'object' && data.activeMode) {
          setChestState(data);
        }
      })
      .catch(() => {});

    fetch('/api/state')
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data?.tasks)) setTasks(data.tasks);
        if (typeof data?.reminder === 'string') {
          setReminder(data.reminder);
          setReminderDraft(data.reminder);
        }
        if (data?.upcomingTask) {
          setUpcomingTask(data.upcomingTask);
          setUpcomingTitleDraft(data.upcomingTask.title || '');
          setUpcomingTimeDraft(data.upcomingTask.time || '');
        }
        if (typeof data?.selectedModel === 'string') {
          setSelectedModel(data.selectedModel);
        }
      })
      .catch(() => {});

    let closedByUser = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/sentinel?role=controller`);
      ws.binaryType = 'blob';
      wsRef.current = ws;

      ws.onopen = () => {
        setWsConnected(true);
      };

      ws.onmessage = (event) => {
        if (event.data instanceof Blob) {
          const nextUrl = URL.createObjectURL(event.data);
          if (prevUrlRef.current) {
            URL.revokeObjectURL(prevUrlRef.current);
          }
          prevUrlRef.current = nextUrl;
          setFrameSrc(nextUrl);
          setRobotCamOnline(true);
          return;
        }

        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'hw_state' && msg.data) {
            setHwConnectedCount(Number(msg.data.connectedHardwareClients || 0));
            setRobotCamOnline(Boolean(msg.data.esp32CamOnline || Number(msg.data.robotCamClients || 0) > 0));
            if (msg.data.command) {
              const cmd: HardwareCommand = msg.data.command;
              setLaserOn(Boolean(cmd.laser));
              if (typeof cmd.speedScale === 'number') {
                setSpeedScale(Number(cmd.speedScale.toFixed(2)));
              }
              if (cmd.eyeAnim) setLiveEyeAnim(cmd.eyeAnim);
              if (typeof cmd.lookX === 'number') setLiveLookX(cmd.lookX);
              if (typeof cmd.lookY === 'number') setLiveLookY(cmd.lookY);
            }
          } else if (msg.type === 'chest_state' && msg.data) {
            setChestState(msg.data);
          } else if (msg.type === 'state_sync' && msg.data) {
            if (Array.isArray(msg.data.tasks)) setTasks(msg.data.tasks);
            if (typeof msg.data.reminder === 'string') {
              setReminder(msg.data.reminder);
              setReminderDraft(msg.data.reminder);
            }
            if (msg.data.upcomingTask) {
              setUpcomingTask(msg.data.upcomingTask);
              setUpcomingTitleDraft(msg.data.upcomingTask.title || '');
              setUpcomingTimeDraft(msg.data.upcomingTask.time || '');
            }
            if (typeof msg.data.selectedModel === 'string') {
              setSelectedModel(msg.data.selectedModel);
            }
          }
        } catch {
          // Ignore malformed packet
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!closedByUser) {
          reconnectTimer = setTimeout(connect, 1500);
        }
      };
    };

    connect();

    return () => {
      closedByUser = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (prevUrlRef.current) URL.revokeObjectURL(prevUrlRef.current);
      wsRef.current?.close();
    };
  }, [backendUrl]);

  const pushChestUpdate = (partial: Partial<ChestSyncState>) => {
    setChestState((prev) => ({
      ...prev,
      ...partial,
      sectionMutes: partial.sectionMutes ? { ...prev.sectionMutes, ...partial.sectionMutes } : prev.sectionMutes,
      updatedAt: Date.now(),
    }));

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'chest_state_update', data: partial }));
    } else {
      fetch('/api/chest/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(partial),
      }).catch(() => {});
    }
  };

  const sendChestCommand = (command: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'chest_command', data: command }));
    } else {
      fetch('/api/chest/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(command),
      }).catch(() => {});
    }
  };

  const setOledExpression = (eyeAnim: OledEyeAnim) => {
    setLiveEyeAnim(eyeAnim);
    setLiveLookX(0);
    setLiveLookY(0);
    sendChestCommand({ action: 'SET_OLED_EYE', eyeAnim, lookX: 0, lookY: 0 });
    fetch('/api/game/eye', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eyeAnim, lookX: 0, lookY: 0 }),
    }).catch(() => {});
  };

  const switchChestMode = (activeMode: ChestMode, extra: Partial<ChestSyncState> = {}) => {
    pushChestUpdate({
      activeMode,
      ...(activeMode !== 'meditation' ? { meditationActive: false } : {}),
      ...(activeMode !== 'fun' ? { dancePlaying: false } : {}),
      ...extra,
    });
    const modeEyeMap: Record<ChestMode, OledEyeAnim> = {
      dashboard: 'idle',
      normal: 'idle',
      study: 'study',
      chill: 'idle',
      meditation: 'meditate',
      fun: extra.funSubMode === 'dance' || extra.funSubMode === 'piano' ? 'dance' : 'idle',
      vision: extra.gameSubMode === 'control_me' ? 'control' : extra.gameSubMode === 'object_detection' ? 'study' : 'idle',
    };
    setOledExpression(modeEyeMap[activeMode]);
  };

  const switchFunSub = (funSubMode: FunSubMode) => {
    pushChestUpdate({
      activeMode: 'fun',
      funSubMode,
      ...(funSubMode !== 'dance' ? { dancePlaying: false } : {}),
    });
    const funEyeMap: Record<FunSubMode, OledEyeAnim> = {
      menu: 'idle',
      dance: 'dance',
      piano: 'dance',
      tictactoe: 'tictactoe',
      rps: 'rps',
    };
    setOledExpression(funEyeMap[funSubMode]);
  };

  const switchVisionSub = (gameSubMode: GameSubMode) => {
    pushChestUpdate({
      activeMode: 'vision',
      gameSubMode,
    });
    setOledExpression(
      gameSubMode === 'control_me' ? 'control' : gameSubMode === 'object_detection' ? 'study' : 'idle'
    );
  };

  const toggleSectionMute = (section: VoiceSection) => {
    const nextMuted = !chestState.sectionMutes?.[section];
    pushChestUpdate({
      sectionMutes: {
        ...chestState.sectionMutes,
        [section]: nextMuted,
      },
    });
  };

  // Tasks / Reminder / Upcoming live API mutations
  const persistServerState = (partial: {
    tasks?: TaskItem[];
    reminder?: string;
    upcomingTask?: UpcomingTask;
  }) => {
    fetch('/api/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(partial),
    }).catch(() => {});
  };

  const handleAddTask = (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTaskTitle.trim();
    if (!title) return;
    const nextTasks: TaskItem[] = [
      ...tasks,
      { id: `${Date.now()}`, title, completed: false, createdAt: Date.now() },
    ];
    setTasks(nextTasks);
    setNewTaskTitle('');
    persistServerState({ tasks: nextTasks });
  };

  const handleToggleTask = (id: string) => {
    const nextTasks = tasks.map((t) => (t.id === id ? { ...t, completed: !t.completed } : t));
    setTasks(nextTasks);
    persistServerState({ tasks: nextTasks });
  };

  const handleDeleteTask = (id: string) => {
    const nextTasks = tasks.filter((t) => t.id !== id);
    setTasks(nextTasks);
    persistServerState({ tasks: nextTasks });
  };

  const handleSaveReminder = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = reminderDraft.trim() || 'Keep going!';
    setReminder(trimmed);
    setReminderDraft(trimmed);
    persistServerState({ reminder: trimmed });
  };

  const handleSaveUpcoming = (e: React.FormEvent) => {
    e.preventDefault();
    const nextUpcoming: UpcomingTask = {
      ...upcomingTask,
      title: upcomingTitleDraft.trim() || upcomingTask.title,
      time: upcomingTimeDraft.trim() || upcomingTask.time,
    };
    setUpcomingTask(nextUpcoming);
    persistServerState({ upcomingTask: nextUpcoming });
  };

  const triggerRemoteVisionTarget = (target: string) => {
    const clean = target.trim();
    if (!clean) return;
    switchVisionSub('object_detection');
    setTimeout(() => {
      sendChestCommand({ action: 'VISION_TARGET', target: clean });
    }, 120);
  };

  const handleAskSol = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = askPrompt.trim();
    if (!prompt || askLoading) return;
    setAskLoading(true);
    setAskPrompt('');
    try {
      const resp = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: prompt,
          model: selectedModel,
          currentTasks: tasks,
          currentReminder: reminder,
          currentUpcoming: upcomingTask,
        }),
      });
      const data = await resp.json();
      const text = typeof data?.text === 'string' ? data.text : 'Done!';
      setAskReply(text);

      if (data?.action && typeof data.action === 'object') {
        sendChestCommand({ action: 'HANDLE_SOL_ACTION', solAction: data.action as SolAction });
      }
      sendChestCommand({
        action: 'ASK_SOL_REPLY',
        text,
        speak: speakAskOnRobot && !chestState.globalMuted && !chestState.sectionMutes?.assistant,
      });
    } catch {
      setAskReply('Network issue — try again.');
    } finally {
      setAskLoading(false);
    }
  };

  // Hardware Drive Controls (passes raw -255..255 + speedScale ceiling so server governor scales cleanly once to 20%-30%)
  const sendHardwarePacket = (
    dir: HardwareDirection,
    leftMotor: number,
    rightMotor: number,
    nextLaser = laserOn,
    force = false
  ) => {
    const now = Date.now();
    if (!force && now - lastSentAtRef.current < 55) return;
    lastSentAtRef.current = now;

    const rawLeft = Math.round(leftMotor);
    const rawRight = Math.round(rightMotor);

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'joy',
          dir,
          leftMotor: rawLeft,
          rightMotor: rawRight,
          laser: nextLaser,
          speedScale,
        })
      );
    } else {
      fetch('/api/hardware/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dir,
          leftMotor: rawLeft,
          rightMotor: rawRight,
          laser: nextLaser,
          speedScale,
          source: 'controller',
        }),
      }).catch(() => {});
    }
  };

  const updateFromPointer = (clientX: number, clientY: number) => {
    const el = padRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const maxRadius = rect.width * 0.36;

    let dx = clientX - cx;
    let dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > maxRadius) {
      dx = (dx / dist) * maxRadius;
      dy = (dy / dist) * maxRadius;
    }

    setKnobOffset({ x: dx, y: dy });

    const normX = dx / maxRadius;
    const normY = -dy / maxRadius;

    if (Math.hypot(normX, normY) < 0.16) {
      setActiveDir('STOP');
      sendHardwarePacket('STOP', 0, 0);
      return;
    }

    const rawLeft = Math.max(-1, Math.min(1, normY + normX));
    const rawRight = Math.max(-1, Math.min(1, normY - normX));
    const leftPwm = Math.round(rawLeft * 255);
    const rightPwm = Math.round(rawRight * 255);

    let dir: HardwareDirection = 'FORWARD';
    if (Math.abs(normX) > Math.abs(normY) * 1.1) {
      dir = normX > 0 ? 'RIGHT' : 'LEFT';
    } else {
      dir = normY >= 0 ? 'FORWARD' : 'BACKWARD';
    }
    setActiveDir(dir);
    sendHardwarePacket(dir, leftPwm, rightPwm);
  };

  const releaseJoystick = () => {
    draggingRef.current = false;
    setKnobOffset({ x: 0, y: 0 });
    setActiveDir('STOP');
    sendHardwarePacket('STOP', 0, 0, laserOn, true);
  };

  const toggleLaser = () => {
    const next = !laserOn;
    setLaserOn(next);
    sendHardwarePacket(activeDir, 0, 0, next, true);
  };

  const updateSpeedPercentage = (nextScale: number) => {
    const clamped = Math.max(0.15, Math.min(1, Number(nextScale.toFixed(2))));
    setSpeedScale(clamped);
    fetch('/api/hardware/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speedScale: clamped, source: 'controller' }),
    }).catch(() => {});
  };

  const triggerSpeakOnIphone = (phrase: string) => {
    const text = phrase.trim();
    if (!text) return;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'speak_on_iphone', text }));
    }
  };

  const handleManualSpeak = (e: React.FormEvent) => {
    e.preventDefault();
    if (!speakText.trim()) return;
    triggerSpeakOnIphone(speakText);
    setSpeakText('');
  };

  return (
    <div className="w-screen h-screen bg-black text-neutral-100 flex flex-col justify-between p-2.5 sm:p-4 select-none overflow-hidden font-sans safe-left safe-right safe-top safe-bottom">
      {/* TOP BAR */}
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-neutral-900 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="px-2.5 py-1 rounded-full bg-neutral-950 border border-neutral-800 text-[11px] font-mono font-bold text-white flex items-center gap-1.5 shrink-0">
            <Radio className={`w-3.5 h-3.5 ${wsConnected ? 'text-emerald-400 animate-pulse' : 'text-red-400'}`} />
            <span>SOL MASTER</span>
          </div>

          <span className="hidden md:inline text-[10px] font-mono text-neutral-400 uppercase truncate">
            CHEST: {chestState.activeMode} • OLED: {liveEyeAnim} • HW: {hwConnectedCount > 0 ? 'LINKED' : 'STANDBY'}
          </span>
        </div>

        {/* Tab Switcher */}
        <div className="flex items-center gap-1 p-1 rounded-xl bg-neutral-950 border border-neutral-800 shrink-0">
          <button
            onClick={() => setActiveTab('master')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              activeTab === 'master' ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>All-in-1 Master</span>
          </button>

          <button
            onClick={() => setActiveTab('drive')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              activeTab === 'drive' ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Gamepad2 className="w-3.5 h-3.5" />
            <span>Drive &amp; FPV</span>
          </button>
        </div>

        {/* Global Voice Mute + Laptop Link */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => setIsBackendModalOpen(true)}
            className={`px-2 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap ${
              backendUrl || wsConnected
                ? 'bg-emerald-950/60 border-emerald-700/70 text-emerald-200'
                : 'bg-neutral-950 border-neutral-800 text-neutral-300'
            }`}
            title="Pair Windows / Linux Laptop Backend"
          >
            <Wifi className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{backendUrl ? 'Laptop' : 'Link'}</span>
          </button>

          <button
            onClick={() => pushChestUpdate({ globalMuted: !chestState.globalMuted })}
            className={`px-2.5 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap ${
              chestState.globalMuted
                ? 'bg-red-950/80 border-red-600 text-red-200'
                : 'bg-neutral-950 border-neutral-800 text-neutral-200 hover:border-neutral-600'
            }`}
          >
            {chestState.globalMuted ? (
              <VolumeX className="w-4 h-4 text-red-400" />
            ) : (
              <Volume2 className="w-4 h-4 text-emerald-400" />
            )}
            <span className="hidden sm:inline">{chestState.globalMuted ? 'ALL MUTED' : 'VOICE ON'}</span>
          </button>
        </div>
      </div>

      {/* BODY CONTENT */}
      {activeTab === 'master' ? (
        <div className="flex-1 overflow-y-auto py-2.5 space-y-3 min-h-0 pr-0.5">
          {/* 1. HARDWARE 0.96" OLED MODE SYNC + CHEST MODES */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
            {/* Hardware 0.96" OLED Mode Selector */}
            <div className="lg:col-span-5 rounded-2xl bg-neutral-950 border border-neutral-800 p-3 space-y-2.5 flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                  Hardware 0.96&quot; OLED Sync
                </h3>
                <span className="text-[10px] font-mono text-cyan-300 uppercase">
                  {liveEyeAnim} • {hwConnectedCount > 0 ? 'HW ON' : 'READY'}
                </span>
              </div>

              <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-2 gap-1.5 flex-1">
                {OLED_EXPRESSIONS.map((item) => (
                  <button
                    key={item.anim}
                    onClick={() => setOledExpression(item.anim)}
                    className={`px-2 py-1.5 rounded-lg border text-[10px] font-mono font-bold cursor-pointer transition-colors ${
                      liveEyeAnim === item.anim
                        ? 'bg-cyan-500 text-black border-cyan-300'
                        : 'bg-black border-neutral-800 text-neutral-300 hover:border-neutral-600'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Robot Chest Primary Modes + Quick Triggers */}
            <div className="lg:col-span-7 rounded-2xl bg-neutral-950 border border-neutral-800 p-3 space-y-2.5 flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                  Robot Chest Screen Mode
                </h3>
                <span className="text-[11px] font-mono text-cyan-300 uppercase">
                  Active: {chestState.activeMode}
                </span>
              </div>

              <div className="grid grid-cols-3 sm:grid-cols-7 gap-2">
                <button
                  onClick={() => switchChestMode('dashboard')}
                  className={`min-h-[42px] px-2 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                    chestState.activeMode === 'dashboard'
                      ? 'bg-white text-black border-white'
                      : 'bg-black border-neutral-800 text-neutral-300 hover:border-neutral-600'
                  }`}
                >
                  <Home className="w-4 h-4" />
                  <span>Home</span>
                </button>

                <button
                  onClick={() => switchChestMode('normal')}
                  className={`min-h-[42px] px-2 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                    chestState.activeMode === 'normal'
                      ? 'bg-cyan-500 text-black border-cyan-300'
                      : 'bg-black border-neutral-800 text-neutral-300 hover:border-neutral-600'
                  }`}
                >
                  <Eye className="w-4 h-4" />
                  <span>Normal</span>
                </button>

                <button
                  onClick={() => switchChestMode('study')}
                  className={`min-h-[42px] px-2 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                    chestState.activeMode === 'study'
                      ? 'bg-emerald-500 text-black border-emerald-300'
                      : 'bg-black border-neutral-800 text-neutral-300 hover:border-neutral-600'
                  }`}
                >
                  <BookOpen className="w-4 h-4" />
                  <span>Study</span>
                </button>

                <button
                  onClick={() => switchChestMode('chill')}
                  className={`min-h-[42px] px-2 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                    chestState.activeMode === 'chill'
                      ? 'bg-purple-400 text-black border-purple-200'
                      : 'bg-black border-neutral-800 text-neutral-300 hover:border-neutral-600'
                  }`}
                >
                  <Coffee className="w-4 h-4" />
                  <span>Chill</span>
                </button>

                <button
                  onClick={() => switchChestMode('meditation', { meditationActive: true })}
                  className={`min-h-[42px] px-2 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                    chestState.activeMode === 'meditation'
                      ? 'bg-teal-500 text-black border-teal-300'
                      : 'bg-black border-neutral-800 text-neutral-300 hover:border-neutral-600'
                  }`}
                >
                  <Sparkles className="w-4 h-4" />
                  <span>Meditate</span>
                </button>

                <button
                  onClick={() => switchChestMode('fun', { funSubMode: 'menu' })}
                  className={`min-h-[42px] px-2 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                    chestState.activeMode === 'fun'
                      ? 'bg-amber-400 text-black border-amber-200'
                      : 'bg-black border-neutral-800 text-neutral-300 hover:border-neutral-600'
                  }`}
                >
                  <Zap className="w-4 h-4" />
                  <span>Fun</span>
                </button>

                <button
                  onClick={() => switchChestMode('vision', { gameSubMode: 'menu' })}
                  className={`min-h-[42px] px-2 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
                    chestState.activeMode === 'vision'
                      ? 'bg-sky-400 text-black border-sky-200'
                      : 'bg-black border-neutral-800 text-neutral-300 hover:border-neutral-600'
                  }`}
                >
                  <Crosshair className="w-4 h-4" />
                  <span>Vision</span>
                </button>
              </div>

              {/* Contextual Quick Triggers */}
              <div className="pt-1 border-t border-neutral-900 flex flex-wrap items-center gap-2">
                <button
                  onClick={() => {
                    if (chestState.activeMode !== 'normal') switchChestMode('normal');
                    setTimeout(() => sendChestCommand({ action: 'SPAWN_BUG' }), 100);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-black border border-neutral-700 hover:border-cyan-400 text-[11px] font-bold text-cyan-200 flex items-center gap-1 cursor-pointer"
                >
                  <Crosshair className="w-3.5 h-3.5 text-red-400" />
                  <span>Spawn Bug</span>
                </button>

                <button
                  onClick={() => {
                    if (chestState.activeMode !== 'study') switchChestMode('study');
                    setTimeout(() => sendChestCommand({ action: 'ENROLL_FACE' }), 150);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-black border border-neutral-700 hover:border-emerald-400 text-[11px] font-bold text-emerald-200 flex items-center gap-1 cursor-pointer"
                >
                  <ScanFace className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Enroll Face</span>
                </button>

                <button
                  onClick={() => sendChestCommand({ action: 'TEST_ALERT' })}
                  className="px-2.5 py-1.5 rounded-lg bg-red-950/70 border border-red-700 text-[11px] font-bold text-red-200 flex items-center gap-1 cursor-pointer"
                >
                  <BellRing className="w-3.5 h-3.5" />
                  <span>Test Siren</span>
                </button>

                <button
                  onClick={() => sendChestCommand({ action: 'DISMISS_ALERT' })}
                  className="px-2.5 py-1.5 rounded-lg bg-black border border-neutral-700 text-[11px] font-bold text-neutral-200 cursor-pointer"
                >
                  Dismiss Alert
                </button>

                <button
                  onClick={() => sendChestCommand({ action: 'STOP_ALL_MOTORS' })}
                  className="ml-auto px-2.5 py-1.5 rounded-lg bg-neutral-900 border border-neutral-600 text-[11px] font-bold text-white cursor-pointer"
                >
                  Stop Motors
                </button>
              </div>
            </div>
          </div>

          {/* 2. FUN, GAMES, DANCE & STUDY / MEDITATION */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* FUN HUB + REMOTE GAME PADS */}
            <div className="rounded-2xl bg-neutral-950 border border-neutral-800 p-3 space-y-2.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                Fun, Dance, Piano &amp; Remote Games
              </h3>

              <div className="grid grid-cols-4 gap-1.5">
                <button
                  onClick={() => switchFunSub('dance')}
                  className={`min-h-[38px] px-1.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer ${
                    chestState.activeMode === 'fun' && chestState.funSubMode === 'dance'
                      ? 'bg-white text-black border-white'
                      : 'bg-black border-neutral-800 text-neutral-300'
                  }`}
                >
                  <Music className="w-3.5 h-3.5 shrink-0" />
                  <span>Dance</span>
                </button>

                <button
                  onClick={() => switchFunSub('piano')}
                  className={`min-h-[38px] px-1.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer ${
                    chestState.activeMode === 'fun' && chestState.funSubMode === 'piano'
                      ? 'bg-white text-black border-white'
                      : 'bg-black border-neutral-800 text-neutral-300'
                  }`}
                >
                  <Music2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Piano</span>
                </button>

                <button
                  onClick={() => switchFunSub('tictactoe')}
                  className={`min-h-[38px] px-1.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer ${
                    chestState.activeMode === 'fun' && chestState.funSubMode === 'tictactoe'
                      ? 'bg-white text-black border-white'
                      : 'bg-black border-neutral-800 text-neutral-300'
                  }`}
                >
                  <Grid3X3 className="w-3.5 h-3.5 shrink-0" />
                  <span>TTT</span>
                </button>

                <button
                  onClick={() => switchFunSub('rps')}
                  className={`min-h-[38px] px-1.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer ${
                    chestState.activeMode === 'fun' && chestState.funSubMode === 'rps'
                      ? 'bg-white text-black border-white'
                      : 'bg-black border-neutral-800 text-neutral-300'
                  }`}
                >
                  <Hand className="w-3.5 h-3.5 shrink-0" />
                  <span>RPS</span>
                </button>
              </div>

              {/* Dance Track & Play Controls */}
              <div className="pt-1 border-t border-neutral-900 flex flex-wrap items-center gap-1.5">
                {(['bezubaan_slowed', 'uploaded_video'] as DanceTrackId[]).map((t) => (
                  <button
                    key={t}
                    onClick={() => pushChestUpdate({ activeMode: 'fun', funSubMode: 'dance', danceTrack: t })}
                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                      chestState.danceTrack === t
                        ? 'bg-amber-400 text-black border-amber-300 font-bold'
                        : 'bg-black border-neutral-800 text-neutral-400'
                    }`}
                  >
                    {t === 'bezubaan_slowed' ? 'Bezubaan Slow-Mo' : 'Beat Dance'}
                  </button>
                ))}

                <button
                  onClick={() =>
                    pushChestUpdate({
                      activeMode: 'fun',
                      funSubMode: 'dance',
                      dancePlaying: !chestState.dancePlaying,
                    })
                  }
                  className={`ml-auto px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                    chestState.dancePlaying ? 'bg-red-600 text-white' : 'bg-emerald-500 text-black'
                  }`}
                >
                  {chestState.dancePlaying ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{chestState.dancePlaying ? 'Stop Dance' : 'Play Dance'}</span>
                </button>
              </div>

              {/* Remote Tic-Tac-Toe & RPS Pads */}
              <div className="pt-2 border-t border-neutral-900 grid grid-cols-12 gap-2 items-center">
                <div className="col-span-5 space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] font-mono text-neutral-400">
                    <span>REMOTE TTT</span>
                    <button
                      onClick={() => sendChestCommand({ action: 'TTT_TOGGLE_AI' })}
                      className="underline cursor-pointer text-neutral-300"
                    >
                      AI Mode
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {Array.from({ length: 9 }).map((_, idx) => (
                      <button
                        key={idx}
                        onClick={() => {
                          if (!(chestState.activeMode === 'fun' && chestState.funSubMode === 'tictactoe')) {
                            switchFunSub('tictactoe');
                          }
                          setTimeout(() => sendChestCommand({ action: 'TTT_MOVE', index: idx }), 80);
                        }}
                        className="h-7 rounded-md bg-black hover:bg-neutral-800 border border-neutral-700 text-[10px] font-mono font-bold text-white cursor-pointer"
                      >
                        {idx + 1}
                      </button>
                    ))}
                  </div>
                  <button
                    onClick={() => sendChestCommand({ action: 'TTT_RESET' })}
                    className="w-full py-1 rounded-md bg-neutral-900 border border-neutral-700 text-[10px] font-mono text-neutral-200 cursor-pointer"
                  >
                    Reset TTT
                  </button>
                </div>

                <div className="col-span-7 space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] font-mono text-neutral-400">
                    <span>REMOTE R-P-S</span>
                    <button
                      onClick={() => sendChestCommand({ action: 'RPS_CAM_TOGGLE' })}
                      className="underline cursor-pointer text-neutral-300"
                    >
                      Toggle Hand Cam
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['rock', 'paper', 'scissors'] as const).map((mv) => (
                      <button
                        key={mv}
                        onClick={() => {
                          if (!(chestState.activeMode === 'fun' && chestState.funSubMode === 'rps')) {
                            switchFunSub('rps');
                          }
                          setTimeout(() => sendChestCommand({ action: 'RPS_THROW', move: mv }), 80);
                        }}
                        className="py-2 rounded-lg bg-white text-black text-[10px] font-mono font-black uppercase cursor-pointer active:scale-95"
                      >
                        {mv === 'scissors' ? 'SCISSOR' : mv}
                      </button>
                    ))}
                  </div>
                  <button
                    onClick={() => sendChestCommand({ action: 'RPS_SCAN', countdown: false })}
                    className="w-full py-1.5 rounded-lg bg-neutral-900 border border-neutral-700 text-[10px] font-mono font-bold text-neutral-200 cursor-pointer"
                  >
                    Scan Hand Cam Now
                  </button>
                </div>
              </div>

              {/* Remote 10-Finger Air Piano Pad */}
              <div className="pt-2 border-t border-neutral-900 space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-mono text-neutral-400">
                  <span>REMOTE AIR PIANO (10 KEYS)</span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => sendChestCommand({ action: 'PIANO_TONE_CYCLE' })}
                      className="underline cursor-pointer text-emerald-300"
                    >
                      Tone/Flute
                    </button>
                    <button
                      onClick={() => sendChestCommand({ action: 'PIANO_OCTAVE_CYCLE' })}
                      className="underline cursor-pointer text-sky-300"
                    >
                      Octave
                    </button>
                    <button
                      onClick={() => sendChestCommand({ action: 'FLIP_PIANO_CAM' })}
                      className="underline cursor-pointer text-neutral-300"
                    >
                      Flip Cam
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((slot) => (
                    <button
                      key={slot}
                      onClick={() => {
                        if (!(chestState.activeMode === 'fun' && chestState.funSubMode === 'piano')) {
                          switchFunSub('piano');
                        }
                        setTimeout(() => sendChestCommand({ action: 'PIANO_KEY', index: slot }), 60);
                      }}
                      className={`py-1.5 rounded-lg border text-[10px] font-mono font-bold cursor-pointer active:scale-95 ${
                        slot < 5
                          ? 'bg-sky-400/15 hover:bg-sky-400/30 border-sky-500/40 text-sky-200'
                          : 'bg-amber-400/15 hover:bg-amber-400/30 border-amber-500/40 text-amber-200'
                      }`}
                    >
                      {slot < 5 ? `L${5 - slot}` : `R${slot - 4}`}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* VISION 4S PHONE SCAN + STUDY + MEDITATION */}
            <div className="rounded-2xl bg-neutral-950 border border-neutral-800 p-3 space-y-3">
              {/* Vision 4s Phone Scan */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                    Vision &amp; 4s Phone Route Scan
                  </h3>
                  <button
                    onClick={() => switchVisionSub('control_me')}
                    className="text-[10px] font-mono text-sky-300 underline cursor-pointer"
                  >
                    Open FPV Mode
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <button
                    onClick={() => triggerRemoteVisionTarget('bottle')}
                    className="px-2.5 py-1.5 rounded-lg bg-sky-500 text-black text-[11px] font-bold cursor-pointer"
                  >
                    Find Bottle
                  </button>
                  <button
                    onClick={() => triggerRemoteVisionTarget('bag')}
                    className="px-2.5 py-1.5 rounded-lg bg-sky-500 text-black text-[11px] font-bold cursor-pointer"
                  >
                    Find Bag
                  </button>
                  <button
                    onClick={() => sendChestCommand({ action: 'VISION_SCAN_NOW' })}
                    className="px-2.5 py-1.5 rounded-lg bg-black border border-neutral-700 text-[11px] font-bold text-white cursor-pointer"
                  >
                    4s Scan Now
                  </button>
                  <button
                    onClick={() => sendChestCommand({ action: 'VISION_RESET' })}
                    className="px-2 py-1.5 rounded-lg bg-black border border-neutral-700 text-[11px] text-neutral-300 cursor-pointer"
                  >
                    Reset
                  </button>
                  <button
                    onClick={() => sendChestCommand({ action: 'FLIP_VISION_CAM' })}
                    className="px-2 py-1.5 rounded-lg bg-black border border-neutral-700 text-[11px] text-neutral-300 flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Flip</span>
                  </button>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!visionTargetInput.trim()) return;
                    triggerRemoteVisionTarget(visionTargetInput);
                    setVisionTargetInput('');
                  }}
                  className="flex gap-1.5"
                >
                  <input
                    id="sol-ctrl-vision-target"
                    name="visionTarget"
                    type="text"
                    aria-label="Object target to find"
                    autoComplete="off"
                    value={visionTargetInput}
                    onChange={(e) => setVisionTargetInput(e.target.value)}
                    placeholder="Any object target (keys, cup, phone, bottle…)"
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-black border border-neutral-800 text-xs text-white placeholder-neutral-500 focus:outline-none focus:border-sky-500"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-lg bg-white text-black text-xs font-bold cursor-pointer"
                  >
                    Search
                  </button>
                </form>
              </div>

              {/* Study Alarm */}
              <div className="pt-2 border-t border-neutral-900">
                <button
                  onClick={() => pushChestUpdate({ studyAlarmEnabled: !chestState.studyAlarmEnabled })}
                  className={`w-full min-h-[40px] px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-2 cursor-pointer ${
                    chestState.studyAlarmEnabled
                      ? 'bg-red-950/70 border-red-600 text-red-200'
                      : 'bg-black border-neutral-800 text-neutral-400'
                  }`}
                >
                  {chestState.studyAlarmEnabled ? (
                    <ShieldAlert className="w-4 h-4 text-red-400" />
                  ) : (
                    <ShieldOff className="w-4 h-4 text-neutral-500" />
                  )}
                  <span>Jaldi Waha Se Hato Alarm: {chestState.studyAlarmEnabled ? 'ON' : 'OFF'}</span>
                </button>
              </div>

              {/* Meditation 5m */}
              <div className="pt-2 border-t border-neutral-900 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                    5-Min Meditation
                  </h3>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => sendChestCommand({ action: 'MEDITATE_RESET' })}
                      className="px-2 py-1 rounded-lg bg-black border border-neutral-700 text-[11px] text-neutral-300 flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reset</span>
                    </button>
                    <button
                      onClick={() =>
                        pushChestUpdate({
                          activeMode: 'meditation',
                          meditationActive: !chestState.meditationActive,
                        })
                      }
                      className={`px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer ${
                        chestState.meditationActive ? 'bg-amber-400 text-black' : 'bg-teal-500 text-black'
                      }`}
                    >
                      {chestState.meditationActive ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                      <span>{chestState.meditationActive ? 'Pause' : 'Start 5m'}</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'forest', label: 'Forest', icon: <Trees className="w-3.5 h-3.5" /> },
                      { id: 'mountain', label: 'Mountain', icon: <Mountain className="w-3.5 h-3.5" /> },
                      { id: 'beach', label: 'Beach', icon: <Waves className="w-3.5 h-3.5" /> },
                    ] as Array<{ id: MeditationEnv; label: string; icon: React.ReactNode }>
                  ).map((item) => (
                    <button
                      key={item.id}
                      onClick={() =>
                        pushChestUpdate({
                          activeMode: 'meditation',
                          meditationEnv: item.id,
                          meditationActive: true,
                        })
                      }
                      className={`min-h-[38px] px-2 py-1.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer ${
                        chestState.meditationEnv === item.id
                          ? 'bg-teal-500 text-black border-teal-300'
                          : 'bg-black border-neutral-800 text-neutral-300'
                      }`}
                    >
                      {item.icon}
                      <span>{item.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* 3. TASKS, REMINDER, UPCOMING & REMOTE ASK SOL */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* Tasks + Reminder + Upcoming Editor */}
            <div className="rounded-2xl bg-neutral-950 border border-neutral-800 p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
                  <ListChecks className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Chest Tasks, Reminder &amp; Upcoming</span>
                </h3>
                <span className="text-[10px] font-mono text-neutral-500">Live Sync</span>
              </div>

              <form onSubmit={handleAddTask} className="flex gap-1.5">
                <input
                  id="sol-ctrl-add-task"
                  name="newTaskTitle"
                  type="text"
                  aria-label="Add task to chest dashboard"
                  autoComplete="off"
                  value={newTaskTitle}
                  onChange={(e) => setNewTaskTitle(e.target.value)}
                  placeholder="Add task to Chest Dashboard..."
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-black border border-neutral-800 text-xs text-white placeholder-neutral-500 focus:outline-none focus:border-neutral-600"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg bg-white text-black text-xs font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add</span>
                </button>
              </form>

              <div className="max-h-28 overflow-y-auto space-y-1">
                {tasks.length === 0 ? (
                  <p className="text-[11px] font-mono text-neutral-500 py-1">No tasks yet.</p>
                ) : (
                  tasks.map((t) => (
                    <div
                      key={t.id}
                      className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-black border border-neutral-900"
                    >
                      <button
                        onClick={() => handleToggleTask(t.id)}
                        className="flex items-center gap-2 text-left text-xs flex-1 min-w-0 cursor-pointer"
                      >
                        {t.completed ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        ) : (
                          <Circle className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                        )}
                        <span className={`truncate ${t.completed ? 'line-through text-neutral-500' : 'text-white'}`}>
                          {t.title}
                        </span>
                      </button>
                      <button
                        onClick={() => handleDeleteTask(t.id)}
                        className="p-1 text-neutral-500 hover:text-red-400 cursor-pointer"
                        title="Delete task"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>

              <form onSubmit={handleSaveReminder} className="flex gap-1.5 pt-1 border-t border-neutral-900">
                <input
                  id="sol-ctrl-reminder"
                  name="reminderDraft"
                  type="text"
                  aria-label="Chest reminder banner"
                  autoComplete="off"
                  value={reminderDraft}
                  onChange={(e) => setReminderDraft(e.target.value)}
                  placeholder="Chest reminder banner..."
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-black border border-neutral-800 text-xs text-white placeholder-neutral-500 focus:outline-none focus:border-neutral-600"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1.5 rounded-lg bg-neutral-900 border border-neutral-700 text-[11px] font-bold text-white cursor-pointer"
                >
                  Save Note
                </button>
              </form>

              <form onSubmit={handleSaveUpcoming} className="grid grid-cols-12 gap-1.5">
                <div className="col-span-6 relative">
                  <CalendarClock className="w-3 h-3 text-neutral-500 absolute left-2 top-2.5 pointer-events-none" />
                  <input
                    id="sol-ctrl-upcoming-title"
                    name="upcomingTitle"
                    type="text"
                    aria-label="Upcoming task title"
                    autoComplete="off"
                    value={upcomingTitleDraft}
                    onChange={(e) => setUpcomingTitleDraft(e.target.value)}
                    placeholder="Upcoming task"
                    className="w-full pl-6 pr-2 py-1.5 rounded-lg bg-black border border-neutral-800 text-xs text-white focus:outline-none"
                  />
                </div>
                <input
                  id="sol-ctrl-upcoming-time"
                  name="upcomingTime"
                  type="text"
                  aria-label="Upcoming task time"
                  autoComplete="off"
                  value={upcomingTimeDraft}
                  onChange={(e) => setUpcomingTimeDraft(e.target.value)}
                  placeholder="Time"
                  className="col-span-3 px-2 py-1.5 rounded-lg bg-black border border-neutral-800 text-xs text-white focus:outline-none"
                />
                <button
                  type="submit"
                  className="col-span-3 py-1.5 rounded-lg bg-neutral-900 border border-neutral-700 text-[11px] font-bold text-white cursor-pointer"
                >
                  Update
                </button>
              </form>
            </div>

            {/* Section Mutes + Remote Ask SOL AI Prompt */}
            <div className="rounded-2xl bg-neutral-950 border border-neutral-800 p-3 space-y-3 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                    Section Voice Mutes
                  </h3>
                  <span className="text-[11px] font-mono text-neutral-500">
                    {chestState.globalMuted ? 'Master Muted' : 'Soft Hindi Voice'}
                  </span>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {SECTION_LABELS.map((sec) => {
                    const isMuted = Boolean(chestState.sectionMutes?.[sec.id]);
                    return (
                      <button
                        key={sec.id}
                        onClick={() => toggleSectionMute(sec.id)}
                        className={`min-h-[34px] px-2.5 py-1 rounded-xl border text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                          isMuted
                            ? 'bg-amber-950/70 border-amber-700 text-amber-200'
                            : 'bg-black border-neutral-800 text-neutral-300 hover:border-neutral-600'
                        }`}
                      >
                        {isMuted ? (
                          <VolumeX className="w-3 h-3 text-amber-400" />
                        ) : (
                          <Volume2 className="w-3 h-3 text-emerald-400" />
                        )}
                        <span>{sec.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Remote Ask SOL */}
              <div className="pt-2 border-t border-neutral-900 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                    Remote Ask SOL (Control by Text/AI)
                  </h3>
                  <button
                    type="button"
                    onClick={() => setSpeakAskOnRobot((v) => !v)}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer ${
                      speakAskOnRobot
                        ? 'bg-emerald-950/70 border-emerald-700 text-emerald-300'
                        : 'bg-black border-neutral-800 text-neutral-400'
                    }`}
                  >
                    {speakAskOnRobot ? 'Speak on Robot: ON' : 'Silent Exec'}
                  </button>
                </div>

                <form onSubmit={handleAskSol} className="flex gap-1.5">
                  <input
                    id="sol-ctrl-ask-sol"
                    name="askPrompt"
                    type="text"
                    aria-label="Ask SOL anything"
                    autoComplete="off"
                    value={askPrompt}
                    onChange={(e) => setAskPrompt(e.target.value)}
                    placeholder="Ask SOL anything or give command..."
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-black border border-neutral-800 text-xs text-white placeholder-neutral-500 focus:outline-none focus:border-neutral-600"
                  />
                  <button
                    type="submit"
                    disabled={askLoading}
                    className="px-3 py-1.5 rounded-lg bg-cyan-500 text-black text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{askLoading ? '...' : 'Ask'}</span>
                  </button>
                </form>

                {askReply && (
                  <div className="px-2.5 py-1.5 rounded-lg bg-black border border-neutral-800 text-xs text-neutral-200 max-h-20 overflow-y-auto">
                    <span className="text-cyan-400 font-mono font-bold mr-1.5">SOL:</span>
                    <span>{askReply}</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* DRIVE & FPV TAB */
        <div className="flex-1 grid grid-cols-12 gap-3 sm:gap-5 items-center min-h-0 py-2">
          {/* LEFT: Analog Joystick + Speed */}
          <div className="col-span-5 flex flex-col items-center justify-center gap-2">
            <div className="w-full max-w-[230px] bg-neutral-950 border border-neutral-800 rounded-xl p-1.5 space-y-1">
              <div className="flex items-center justify-between text-[10px] font-mono px-1">
                <span className="flex items-center gap-1 text-neutral-400">
                  <Gauge className="w-3 h-3 text-cyan-400" />
                  <span>SPEED</span>
                </span>
                <span className="text-cyan-300 font-bold">{Math.round(speedScale * 100)}%</span>
              </div>
              <input
                id="sol-ctrl-speed-range"
                name="speedScale"
                type="range"
                aria-label="Drive motor speed percentage"
                min={15}
                max={100}
                step={5}
                value={Math.round(speedScale * 100)}
                onChange={(e) => updateSpeedPercentage(Number(e.target.value) / 100)}
                className="w-full accent-cyan-400 cursor-pointer"
              />
              <div className="flex items-center justify-between gap-0.5">
                {[0.4, 0.6, 0.8, 1].map((spd) => (
                  <button
                    key={spd}
                    onClick={() => updateSpeedPercentage(spd)}
                    className={`flex-1 py-0.5 rounded text-[9px] font-mono font-bold cursor-pointer ${
                      Math.round(speedScale * 100) === Math.round(spd * 100)
                        ? 'bg-cyan-400 text-black'
                        : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    {Math.round(spd * 100)}%
                  </button>
                ))}
              </div>
            </div>

            <div
              ref={padRef}
              onPointerDown={(e) => {
                draggingRef.current = true;
                (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                updateFromPointer(e.clientX, e.clientY);
              }}
              onPointerMove={(e) => {
                if (!draggingRef.current) return;
                updateFromPointer(e.clientX, e.clientY);
              }}
              onPointerUp={releaseJoystick}
              onPointerCancel={releaseJoystick}
              className="relative w-40 h-40 sm:w-44 sm:h-44 rounded-full bg-neutral-950 border-2 border-neutral-700 glow-silver flex items-center justify-center touch-none cursor-grab active:cursor-grabbing"
            >
              <div className="absolute inset-x-4 h-px bg-neutral-800 pointer-events-none" />
              <div className="absolute inset-y-4 w-px bg-neutral-800 pointer-events-none" />
              <span className="absolute top-2.5 text-[9px] font-mono text-neutral-500">FWD</span>
              <span className="absolute bottom-2.5 text-[9px] font-mono text-neutral-500">REV</span>
              <span className="absolute left-2.5 text-[9px] font-mono text-neutral-500">L</span>
              <span className="absolute right-2.5 text-[9px] font-mono text-neutral-500">R</span>

              <div
                className="w-16 h-16 rounded-full bg-white text-black border-4 border-neutral-300 shadow-2xl flex items-center justify-center font-mono text-[11px] font-black transition-transform duration-75 pointer-events-none"
                style={{
                  transform: `translate(${knobOffset.x}px, ${knobOffset.y}px)`,
                }}
              >
                {activeDir}
              </div>
            </div>

            <button
              onClick={releaseJoystick}
              className="px-4 py-1.5 rounded-full bg-red-950/80 hover:bg-red-900 border border-red-700 text-xs font-mono text-red-200 flex items-center gap-1.5 cursor-pointer"
            >
              <OctagonX className="w-3.5 h-3.5" />
              <span>STOP</span>
            </button>
          </div>

          {/* RIGHT: Live FPV + OLED Mini + Laser + Bol SOL */}
          <div className="col-span-7 h-full max-h-[310px] flex flex-col gap-2 justify-between">
            <div className="flex-1 relative rounded-2xl bg-neutral-950 border border-neutral-800 overflow-hidden flex items-center justify-center min-h-0">
              {frameSrc ? (
                <img src={frameSrc} alt="Live Robot FPV" className="w-full h-full object-cover" />
              ) : (
                <div className="text-center p-4 space-y-1.5">
                  <Camera className="w-8 h-8 text-neutral-600 mx-auto" />
                  <p className="text-xs font-mono text-neutral-400">
                    {robotCamOnline ? 'Receiving Phone FPV stream…' : 'Open Vision / Control Me on Chest for FPV'}
                  </p>
                </div>
              )}

              <div className="absolute top-2 left-2 right-2 flex items-center justify-between pointer-events-none">
                <span className="px-2 py-0.5 rounded bg-black/80 border border-neutral-700 text-[9px] font-mono text-cyan-300 uppercase">
                  OLED: {liveEyeAnim}
                </span>
                {!frameSrc && (
                  <button
                    onClick={() => switchVisionSub('control_me')}
                    className="pointer-events-auto px-2 py-0.5 rounded bg-white text-black text-[9px] font-mono font-bold cursor-pointer"
                  >
                    Start Phone FPV
                  </button>
                )}
              </div>

              <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                <div
                  className={`w-6 h-6 rounded-full border ${
                    laserOn ? 'border-red-500 bg-red-500/20' : 'border-white/30'
                  }`}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 shrink-0">
              <button
                onClick={toggleLaser}
                className={`py-2.5 rounded-2xl border-2 font-mono text-xs font-black flex items-center justify-center gap-1.5 transition-all cursor-pointer active:scale-95 ${
                  laserOn
                    ? 'bg-red-600 border-red-300 text-white glow-red'
                    : 'bg-neutral-950 border-neutral-700 text-neutral-200 hover:border-white'
                }`}
              >
                <Zap className="w-4 h-4" />
                <span>{laserOn ? 'LASER: ON' : 'LASER: OFF'}</span>
              </button>

              <button
                onClick={() => triggerSpeakOnIphone('Side hato, Sol aa raha hai!')}
                className="py-2.5 rounded-2xl bg-white text-black text-xs font-black hover:bg-neutral-200 flex items-center justify-center gap-1.5 cursor-pointer active:scale-95"
              >
                <Volume2 className="w-4 h-4" />
                <span>Bol SOL!</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Quick Remote Voice Phrase Input */}
      <form onSubmit={handleManualSpeak} className="flex items-center gap-2 pt-1.5 border-t border-neutral-900 shrink-0">
        <input
          id="sol-ctrl-speak-phrase"
          name="speakText"
          type="text"
          aria-label="Phrase to speak on robot"
          autoComplete="off"
          value={speakText}
          onChange={(e) => setSpeakText(e.target.value)}
          placeholder="Type Hindi/English phrase to speak softly on Robot..."
          className="flex-1 px-3 py-1.5 rounded-xl bg-neutral-950 border border-neutral-800 text-xs text-white placeholder-neutral-500 focus:outline-none focus:border-neutral-600"
        />
        <button
          type="submit"
          className="px-4 py-1.5 rounded-xl bg-white text-black text-xs font-bold hover:bg-neutral-200 cursor-pointer whitespace-nowrap"
        >
          Speak
        </button>
      </form>

      <BackendConnectModal
        isOpen={isBackendModalOpen}
        onClose={() => setIsBackendModalOpen(false)}
      />
    </div>
  );
};
