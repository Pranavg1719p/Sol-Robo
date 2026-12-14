/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Component, type ErrorInfo, type ReactNode, useState, useEffect, useCallback, useRef } from 'react';
import { StartupSequence } from './components/StartupSequence';
import { Dashboard } from './components/Dashboard';
import { AssistantModal } from './components/AssistantModal';
import { CameraViewfinder } from './components/CameraViewfinder';
import { LaptopServerConsole } from './components/LaptopServerConsole';
import { GameModeModal } from './components/GameModeModal';
import { FunModeModal } from './components/FunModeModal';
import { MeditationModeModal } from './components/MeditationModeModal';
import { ChillModeModal } from './components/ChillModeModal';
import { AndroidControllerView } from './components/AndroidControllerView';
import { OfflineIndicator } from './components/OfflineIndicator';
import { BackendConnectModal } from './components/BackendConnectModal';
import {
  ChestMode,
  ChestSyncState,
  DanceTrackId,
  FunSubMode,
  GameSubMode,
  MeditationEnv,
  OledEyeAnim,
  SolAction,
  TaskItem,
  UpcomingTask,
  VoiceSection,
} from './types';
import {
  getBackendBaseUrl,
  isHostedUiOnlyOrigin,
  subscribeBackendChange,
} from './utils/backendConfig';
import {
  applyRemoteMutes,
  getMuteState,
  setGlobalMuted,
  setSectionMuted,
  subscribeMutes,
  voiceController,
} from './utils/speech';
import { alertAudioEngine } from './utils/audioAlert';
import { meditationAudio } from './utils/meditationAudio';
import { danceAudio } from './utils/danceAudio';
import { pianoAudio } from './utils/pianoAudio';
import { pushOledEyeState } from './utils/oledSync';

const DEFAULT_TASKS: TaskItem[] = [
  { id: '1', title: 'Study AI', completed: true, createdAt: Date.now() - 3600000 },
  { id: '2', title: 'Build SOL', completed: false, createdAt: Date.now() - 1800000 },
  { id: '3', title: 'Workout', completed: false, createdAt: Date.now() },
];

const DEFAULT_UPCOMING: UpcomingTask = {
  title: 'Drink Water',
  time: '8:00 PM',
  dateLabel: 'Today',
};

function stopMotorsNow() {
  fetch('/api/hardware/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      dir: 'STOP',
      leftMotor: 0,
      rightMotor: 0,
      laser: false,
      pan: 90,
      tilt: 90,
      source: 'idle',
    }),
  }).catch(() => {});
}

interface ErrorBoundaryProps {
  children: ReactNode;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class SolErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = { hasError: false, message: '' };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error?.message || 'Screen interrupted' };
  }

  public componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[SOL ErrorBoundary]', error, info);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div className="fixed inset-0 z-50 bg-black text-white flex flex-col items-center justify-center p-6 text-center font-sans">
          <div className="max-w-sm rounded-2xl border border-white/15 bg-neutral-950 p-5 space-y-3 shadow-2xl">
            <h2 className="text-sm font-bold text-white">Recovered from a display interruption</h2>
            <p className="text-xs text-neutral-400 break-words">{this.state.message}</p>
            <button
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                this.props.onReset?.();
              }}
              className="px-4 py-2 rounded-xl bg-white text-black text-xs font-bold hover:bg-neutral-200 cursor-pointer"
            >
              Return to Dashboard
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [hasStartedUp, setHasStartedUp] = useState<boolean>(false);

  const [tasks, setTasks] = useState<TaskItem[]>(() => {
    try {
      const saved = localStorage.getItem('sol_tasks');
      return saved ? JSON.parse(saved) : DEFAULT_TASKS;
    } catch {
      return DEFAULT_TASKS;
    }
  });

  const [reminder, setReminder] = useState<string>(() => {
    try {
      return localStorage.getItem('sol_reminder') || 'Keep going!';
    } catch {
      return 'Keep going!';
    }
  });

  const [upcomingTask, setUpcomingTask] = useState<UpcomingTask>(() => {
    try {
      const saved = localStorage.getItem('sol_upcoming');
      return saved ? JSON.parse(saved) : DEFAULT_UPCOMING;
    } catch {
      return DEFAULT_UPCOMING;
    }
  });

  const [selectedModel, setSelectedModel] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('sol_model');
      if (
        !saved ||
        saved === 'gemini-3.8-flash' ||
        saved === 'gemini-4-argon' ||
        saved === 'gemini-3.1-flash-lite' ||
        saved === 'gemini-flash-latest'
      ) {
        return 'gemini-4-hydrogen';
      }
      return saved;
    } catch {
      return 'gemini-4-hydrogen';
    }
  });

  // Synchronized Chest Screen State
  const [isAssistantOpen, setIsAssistantOpen] = useState<boolean>(false);
  const [isCameraOpen, setIsCameraOpen] = useState<boolean>(false);
  const [isGameMenuOpen, setIsGameMenuOpen] = useState<boolean>(false);
  const [gameSubMode, setGameSubMode] = useState<GameSubMode>('menu');
  const [isFunMenuOpen, setIsFunMenuOpen] = useState<boolean>(false);
  const [funSubMode, setFunSubMode] = useState<FunSubMode>('menu');
  const [isMeditationOpen, setIsMeditationOpen] = useState<boolean>(false);
  const [meditationEnv, setMeditationEnv] = useState<MeditationEnv>('forest');
  const [meditationActive, setMeditationActive] = useState<boolean>(false);
  const [isChillModeOpen, setIsChillModeOpen] = useState<boolean>(false);
  const [isStudyModeActive, setIsStudyModeActive] = useState<boolean>(false);
  const [isStudyIntruderAlert, setIsStudyIntruderAlert] = useState<boolean>(false);
  const [studyAlarmEnabled, setStudyAlarmEnabled] = useState<boolean>(true);
  const [isNormalModeActive, setIsNormalModeActive] = useState<boolean>(false);
  const [danceTrack, setDanceTrack] = useState<DanceTrackId>('bezubaan_slowed');
  const [dancePlaying, setDancePlaying] = useState<boolean>(false);
  const [muteState, setMuteState] = useState(() => getMuteState());
  const [backendUrl, setBackendUrl] = useState<string>(() => getBackendBaseUrl());
  const [isBackendModalOpen, setIsBackendModalOpen] = useState<boolean>(() => {
    return isHostedUiOnlyOrigin() && !getBackendBaseUrl();
  });

  const [isAnalyzingImage, setIsAnalyzingImage] = useState<boolean>(false);
  const [lastActionMessage, setLastActionMessage] = useState<string | null>(null);
  const [visionReply, setVisionReply] = useState<{ text: string; id: number } | null>(null);
  const [hasLoadedServerState, setHasLoadedServerState] = useState<boolean>(false);

  const [isControllerMode] = useState<boolean>(() => {
    try {
      return new URLSearchParams(window.location.search).get('mode') === 'controller';
    } catch {
      return false;
    }
  });
  const [isLaptopMode, setIsLaptopMode] = useState<boolean>(() => {
    try {
      return new URLSearchParams(window.location.search).get('mode') === 'laptop';
    } catch {
      return false;
    }
  });

  const wsRef = useRef<WebSocket | null>(null);
  const applyingRemoteRef = useRef<boolean>(false);
  const applyingServerStateRef = useRef<boolean>(false);
  const lastRemoteTsRef = useRef<number>(0);

  // Strict Clean Mode Teardown — stops previous mode audio, alarms, TTS, and hardware motors
  const resetAllActiveModes = useCallback(() => {
    alertAudioEngine.stop();
    voiceController.stop();
    meditationAudio.stop();
    danceAudio.stop();
    pianoAudio.stopAll();
    stopMotorsNow();

    setIsAssistantOpen(false);
    setIsCameraOpen(false);
    setIsGameMenuOpen(false);
    setIsFunMenuOpen(false);
    setIsMeditationOpen(false);
    setMeditationActive(false);
    setIsChillModeOpen(false);
    setIsStudyModeActive(false);
    setIsStudyIntruderAlert(false);
    setIsNormalModeActive(false);
    setDancePlaying(false);
  }, []);

  // Persist Tasks / Reminder / Upcoming / Model
  useEffect(() => {
    try {
      localStorage.setItem('sol_tasks', JSON.stringify(tasks));
    } catch {
      // Ignore storage error
    }
    if (hasLoadedServerState && !applyingServerStateRef.current) {
      fetch('/api/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tasks }),
      }).catch(() => {});
    }
  }, [tasks, hasLoadedServerState]);

  useEffect(() => {
    try {
      localStorage.setItem('sol_reminder', reminder);
    } catch {
      // Ignore storage error
    }
    if (hasLoadedServerState && !applyingServerStateRef.current) {
      fetch('/api/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reminder }),
      }).catch(() => {});
    }
  }, [reminder, hasLoadedServerState]);

  useEffect(() => {
    try {
      localStorage.setItem('sol_upcoming', JSON.stringify(upcomingTask));
    } catch {
      // Ignore storage error
    }
    if (hasLoadedServerState && !applyingServerStateRef.current) {
      fetch('/api/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ upcomingTask }),
      }).catch(() => {});
    }
  }, [upcomingTask, hasLoadedServerState]);

  useEffect(() => {
    try {
      localStorage.setItem('sol_model', selectedModel);
    } catch {
      // Ignore storage error
    }
    if (hasLoadedServerState && !applyingServerStateRef.current) {
      fetch('/api/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selectedModel }),
      }).catch(() => {});
    }
  }, [selectedModel, hasLoadedServerState]);

  const loadServerState = useCallback(() => {
    fetch('/api/state')
      .then((res) => res.json())
      .then((data) => {
        applyingServerStateRef.current = true;
        if (Array.isArray(data.tasks) && data.tasks.length > 0) setTasks(data.tasks);
        if (typeof data.reminder === 'string') setReminder(data.reminder);
        if (data.upcomingTask) setUpcomingTask(data.upcomingTask);
        if (typeof data.selectedModel === 'string') setSelectedModel(data.selectedModel);
        setHasLoadedServerState(true);
        setTimeout(() => {
          applyingServerStateRef.current = false;
        }, 60);
      })
      .catch(() => setHasLoadedServerState(true));
  }, []);

  useEffect(() => {
    loadServerState();
    return subscribeBackendChange((nextUrl) => {
      setBackendUrl(nextUrl);
      loadServerState();
    });
  }, [loadServerState]);

  // Subscribe to global/section voice mutes
  useEffect(() => {
    return subscribeMutes((next) => {
      setMuteState(next);
    });
  }, []);

  // Apply remote ChestSyncState received from 2nd Phone Master Controller
  const applyRemoteChestState = useCallback(
    (remote: ChestSyncState) => {
      if (!remote || typeof remote !== 'object') return;
      if (remote.updatedAt && remote.updatedAt <= lastRemoteTsRef.current) return;
      if (remote.updatedAt) lastRemoteTsRef.current = remote.updatedAt;

      applyingRemoteRef.current = true;
      try {
        if (typeof remote.globalMuted === 'boolean' || remote.sectionMutes) {
          applyRemoteMutes(Boolean(remote.globalMuted), remote.sectionMutes);
        }
        if (typeof remote.studyAlarmEnabled === 'boolean') {
          setStudyAlarmEnabled(remote.studyAlarmEnabled);
        }
        if (remote.meditationEnv) {
          setMeditationEnv(remote.meditationEnv);
        }
        if (remote.danceTrack) {
          setDanceTrack(remote.danceTrack);
        }

        const mode: ChestMode = remote.activeMode || 'dashboard';

        // Clean mode transitions when remote switches primary chest mode
        setIsAssistantOpen(false);
        setIsCameraOpen(false);

        if (mode === 'dashboard') {
          alertAudioEngine.stop();
          meditationAudio.stop();
          danceAudio.stop();
          stopMotorsNow();
          setIsStudyModeActive(false);
          setIsStudyIntruderAlert(false);
          setIsNormalModeActive(false);
          setIsMeditationOpen(false);
          setMeditationActive(false);
          setIsChillModeOpen(false);
          setIsFunMenuOpen(false);
          setIsGameMenuOpen(false);
          setDancePlaying(false);
        } else if (mode === 'normal') {
          alertAudioEngine.stop();
          meditationAudio.stop();
          danceAudio.stop();
          stopMotorsNow();
          setIsStudyModeActive(false);
          setIsMeditationOpen(false);
          setMeditationActive(false);
          setIsChillModeOpen(false);
          setIsFunMenuOpen(false);
          setIsGameMenuOpen(false);
          setIsNormalModeActive(true);
        } else if (mode === 'study') {
          meditationAudio.stop();
          danceAudio.stop();
          stopMotorsNow();
          setIsNormalModeActive(false);
          setIsMeditationOpen(false);
          setMeditationActive(false);
          setIsChillModeOpen(false);
          setIsFunMenuOpen(false);
          setIsGameMenuOpen(false);
          setIsStudyModeActive(true);
        } else if (mode === 'chill') {
          alertAudioEngine.stop();
          meditationAudio.stop();
          danceAudio.stop();
          stopMotorsNow();
          setIsNormalModeActive(false);
          setIsStudyModeActive(false);
          setIsMeditationOpen(false);
          setMeditationActive(false);
          setIsFunMenuOpen(false);
          setIsGameMenuOpen(false);
          setIsChillModeOpen(true);
        } else if (mode === 'meditation') {
          alertAudioEngine.stop();
          danceAudio.stop();
          stopMotorsNow();
          setIsNormalModeActive(false);
          setIsStudyModeActive(false);
          setIsChillModeOpen(false);
          setIsFunMenuOpen(false);
          setIsGameMenuOpen(false);
          setIsMeditationOpen(true);
          setMeditationActive(Boolean(remote.meditationActive));
        } else if (mode === 'fun') {
          alertAudioEngine.stop();
          meditationAudio.stop();
          setIsNormalModeActive(false);
          setIsStudyModeActive(false);
          setIsChillModeOpen(false);
          setIsMeditationOpen(false);
          setMeditationActive(false);
          setIsGameMenuOpen(false);
          if (remote.funSubMode) setFunSubMode(remote.funSubMode);
          setIsFunMenuOpen(true);
          setDancePlaying(Boolean(remote.dancePlaying));
        } else if (mode === 'vision') {
          alertAudioEngine.stop();
          meditationAudio.stop();
          danceAudio.stop();
          setIsNormalModeActive(false);
          setIsStudyModeActive(false);
          setIsChillModeOpen(false);
          setIsMeditationOpen(false);
          setMeditationActive(false);
          setIsFunMenuOpen(false);
          if (remote.gameSubMode) setGameSubMode(remote.gameSubMode);
          setIsGameMenuOpen(true);
        }
      } finally {
        setTimeout(() => {
          applyingRemoteRef.current = false;
        }, 80);
      }
    },
    []
  );

  // WebSocket Sync with Master Controller (?mode=controller) & Audio Unlock
  useEffect(() => {
    voiceController.prefetch();

    const unlockAudio = () => {
      voiceController.unlock();
      meditationAudio.unlock();
      danceAudio.unlock();
      void alertAudioEngine.unlock();
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('click', unlockAudio);
      window.removeEventListener('touchstart', unlockAudio);
    };
    window.addEventListener('pointerdown', unlockAudio, { passive: true });
    window.addEventListener('click', unlockAudio);
    window.addEventListener('touchstart', unlockAudio, { passive: true });

    if (isControllerMode || isLaptopMode) {
      return () => {
        window.removeEventListener('pointerdown', unlockAudio);
        window.removeEventListener('click', unlockAudio);
        window.removeEventListener('touchstart', unlockAudio);
      };
    }

    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connectWs = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/sentinel?role=iphone`);
      wsRef.current = ws;

      ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'chest_state' && msg.data) {
            applyRemoteChestState(msg.data as ChestSyncState);
          } else if (msg.type === 'state_sync' && msg.data) {
            applyingServerStateRef.current = true;
            if (Array.isArray(msg.data.tasks)) setTasks(msg.data.tasks);
            if (typeof msg.data.reminder === 'string') setReminder(msg.data.reminder);
            if (msg.data.upcomingTask) setUpcomingTask(msg.data.upcomingTask);
            if (typeof msg.data.selectedModel === 'string') setSelectedModel(msg.data.selectedModel);
            setTimeout(() => {
              applyingServerStateRef.current = false;
            }, 80);
          } else if (msg.type === 'chest_command' && msg.data) {
            const cmd = msg.data;
            (window as unknown as { __solPendingCmd?: unknown }).__solPendingCmd = { ...cmd, ts: Date.now() };
            window.dispatchEvent(new CustomEvent('sol-chest-command', { detail: cmd }));

            if (cmd.action === 'STOP_ALL_MOTORS') {
              stopMotorsNow();
              setDancePlaying(false);
            } else if (cmd.action === 'SET_OLED_EYE' && cmd.eyeAnim) {
              void pushOledEyeState(cmd.eyeAnim, Number(cmd.lookX ?? 0), Number(cmd.lookY ?? 0));
            } else if (cmd.action === 'HANDLE_SOL_ACTION' && cmd.solAction) {
              handleActionRef.current(cmd.solAction as SolAction);
            } else if (cmd.action === 'ASK_SOL_REPLY' && typeof cmd.text === 'string') {
              if (cmd.speak) {
                voiceController.speak(cmd.text, { section: 'assistant', style: 'soft' });
              }
            }
          } else if (msg.type === 'speak_on_iphone' && typeof msg.text === 'string') {
            voiceController.speak(msg.text, { section: 'dashboard', style: 'soft' });
          }
        } catch {
          // Ignore malformed WS message
        }
      };

      ws.onclose = () => {
        if (!closed) {
          reconnectTimer = setTimeout(connectWs, 1800);
        }
      };
    };

    connectWs();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('click', unlockAudio);
      window.removeEventListener('touchstart', unlockAudio);
    };
  }, [isControllerMode, isLaptopMode, backendUrl, applyRemoteChestState]);

  // Broadcast local Chest UI state changes to Master Controller
  const currentChestMode: ChestMode = isNormalModeActive
    ? 'normal'
    : isStudyModeActive
    ? 'study'
    : isChillModeOpen
    ? 'chill'
    : isMeditationOpen
    ? 'meditation'
    : isFunMenuOpen
    ? 'fun'
    : isGameMenuOpen
    ? 'vision'
    : 'dashboard';

  useEffect(() => {
    if (isControllerMode || isLaptopMode || applyingRemoteRef.current) return;

    const snapshot: Partial<ChestSyncState> = {
      activeMode: currentChestMode,
      funSubMode,
      gameSubMode,
      meditationEnv,
      meditationActive,
      danceTrack,
      dancePlaying,
      globalMuted: muteState.globalMuted,
      sectionMutes: muteState.sectionMutes as Record<VoiceSection, boolean>,
      studyAlarmEnabled,
      updatedAt: Date.now(),
    };

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'chest_state_update', data: snapshot }));
    } else {
      fetch('/api/chest/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(snapshot),
      }).catch(() => {});
    }
  }, [
    isControllerMode,
    isLaptopMode,
    currentChestMode,
    funSubMode,
    gameSubMode,
    meditationEnv,
    meditationActive,
    danceTrack,
    dancePlaying,
    muteState,
    studyAlarmEnabled,
  ]);

  // Keep physical 0.96" OLED LED Screen synced to active frontend mode
  useEffect(() => {
    if (isControllerMode || isLaptopMode || isNormalModeActive || isGameMenuOpen) return;
    let targetOled: OledEyeAnim = 'idle';
    if (isMeditationOpen) {
      targetOled = 'meditate';
    } else if (isAssistantOpen) {
      targetOled = 'wink';
    } else if (isFunMenuOpen) {
      targetOled =
        funSubMode === 'dance' || funSubMode === 'piano'
          ? 'dance'
          : funSubMode === 'tictactoe'
          ? 'tictactoe'
          : funSubMode === 'rps'
          ? 'rps'
          : 'idle';
    } else if (isStudyModeActive) {
      targetOled = isStudyIntruderAlert ? 'alert' : 'study';
    }
    void pushOledEyeState(targetOled, 0, 0);
  }, [
    isControllerMode,
    isLaptopMode,
    isNormalModeActive,
    isGameMenuOpen,
    isMeditationOpen,
    isAssistantOpen,
    isFunMenuOpen,
    funSubMode,
    isStudyModeActive,
    isStudyIntruderAlert,
  ]);

  // Unified Voice & Action Dispatcher (with silent execution + clean teardown)
  const handleAction = useCallback(
    (action: SolAction, feedbackMsg?: string) => {
      let msg = feedbackMsg || '';

      switch (action.type) {
        case 'ADD_TASK': {
          const title = action.title?.trim();
          if (title) {
            const newTask: TaskItem = {
              id: Date.now().toString(),
              title,
              completed: false,
              createdAt: Date.now(),
            };
            setTasks((prev) => [...prev, newTask]);
            msg = `Added "${title}"`;
          }
          break;
        }

        case 'COMPLETE_TASK': {
          const query = action.title?.toLowerCase().trim();
          if (query) {
            setTasks((prev) =>
              prev.map((t) => (t.title.toLowerCase().includes(query) ? { ...t, completed: true } : t))
            );
            msg = `Done: "${action.title}"`;
          }
          break;
        }

        case 'DELETE_TASK': {
          const query = action.title?.toLowerCase().trim();
          if (query) {
            setTasks((prev) => prev.filter((t) => !t.title.toLowerCase().includes(query)));
            msg = `Deleted "${action.title}"`;
          }
          break;
        }

        case 'EDIT_TASK': {
          const query = action.title?.toLowerCase().trim();
          const nextTitle = action.text?.trim();
          if (query && nextTitle) {
            setTasks((prev) =>
              prev.map((t) => (t.title.toLowerCase().includes(query) ? { ...t, title: nextTitle } : t))
            );
            msg = `Updated "${nextTitle}"`;
          }
          break;
        }

        case 'SET_UPCOMING': {
          if (action.title) {
            setUpcomingTask((prev) => ({
              ...prev,
              title: action.title!,
              time: action.time || prev.time,
            }));
            msg = `Upcoming: "${action.title}"`;
          }
          break;
        }

        case 'SET_REMINDER': {
          if (action.text) {
            setReminder(action.text);
            msg = 'Reminder updated';
          }
          break;
        }

        case 'MUTE_ALL': {
          setGlobalMuted(true);
          msg = 'Voice muted';
          break;
        }

        case 'UNMUTE_ALL': {
          setGlobalMuted(false);
          msg = 'Voice active';
          break;
        }

        case 'MUTE_SECTION': {
          if (action.section) {
            setSectionMuted(action.section, action.muted ?? true);
            msg = `${action.section} ${action.muted ?? true ? 'muted' : 'unmuted'}`;
          }
          break;
        }

        case 'TOGGLE_STUDY_ALARM': {
          const next = typeof action.enabled === 'boolean' ? action.enabled : !studyAlarmEnabled;
          setStudyAlarmEnabled(next);
          if (!next) alertAudioEngine.stop();
          msg = `Jaldi Hato ${next ? 'ON' : 'OFF'}`;
          break;
        }

        case 'GO_DASHBOARD': {
          resetAllActiveModes();
          msg = 'Dashboard';
          break;
        }

        case 'OPEN_CAMERA': {
          resetAllActiveModes();
          setIsCameraOpen(true);
          return;
        }

        case 'OPEN_GAME_MENU': {
          resetAllActiveModes();
          setGameSubMode('menu');
          setIsGameMenuOpen(true);
          return;
        }

        case 'START_OBJECT_GAME': {
          resetAllActiveModes();
          setGameSubMode('object_detection');
          setIsGameMenuOpen(true);
          return;
        }

        case 'START_CONTROL_GAME': {
          resetAllActiveModes();
          setGameSubMode('control_me');
          setIsGameMenuOpen(true);
          return;
        }

        case 'START_STUDY_MODE': {
          resetAllActiveModes();
          setIsStudyModeActive(true);
          msg = 'Study Mode ON';
          break;
        }

        case 'STOP_STUDY_MODE': {
          setIsStudyModeActive(false);
          alertAudioEngine.stop();
          msg = 'Study Mode OFF';
          break;
        }

        case 'START_NORMAL_MODE': {
          resetAllActiveModes();
          setIsNormalModeActive(true);
          return;
        }

        case 'STOP_NORMAL_MODE': {
          setIsNormalModeActive(false);
          return;
        }

        case 'START_MEDITATION_MODE': {
          resetAllActiveModes();
          if (action.env) setMeditationEnv(action.env);
          setMeditationActive(true);
          setIsMeditationOpen(true);
          return;
        }

        case 'STOP_MEDITATION_MODE': {
          meditationAudio.stop();
          setMeditationActive(false);
          setIsMeditationOpen(false);
          return;
        }

        case 'START_CHILL_MODE': {
          resetAllActiveModes();
          setIsChillModeOpen(true);
          return;
        }

        case 'STOP_CHILL_MODE': {
          voiceController.stop();
          setIsChillModeOpen(false);
          return;
        }

        case 'OPEN_FUN_MODE': {
          resetAllActiveModes();
          setFunSubMode('menu');
          setIsFunMenuOpen(true);
          return;
        }

        case 'START_DANCE_MODE': {
          resetAllActiveModes();
          if (action.track) setDanceTrack(action.track);
          setFunSubMode('dance');
          setDancePlaying(true);
          setIsFunMenuOpen(true);
          return;
        }

        case 'STOP_DANCE_MODE': {
          danceAudio.stop();
          stopMotorsNow();
          setDancePlaying(false);
          setIsFunMenuOpen(false);
          return;
        }

        case 'START_TTT_GAME': {
          resetAllActiveModes();
          setFunSubMode('tictactoe');
          setIsFunMenuOpen(true);
          return;
        }

        case 'START_RPS_GAME': {
          resetAllActiveModes();
          setFunSubMode('rps');
          setIsFunMenuOpen(true);
          return;
        }

        case 'START_PIANO_MODE': {
          resetAllActiveModes();
          setFunSubMode('piano');
          setIsFunMenuOpen(true);
          return;
        }

        case 'OPEN_ASSISTANT': {
          setIsCameraOpen(false);
          setIsGameMenuOpen(false);
          setIsFunMenuOpen(false);
          setIsMeditationOpen(false);
          setMeditationActive(false);
          setIsChillModeOpen(false);
          setIsAssistantOpen(true);
          return;
        }

        case 'DISMISS_ALERT': {
          alertAudioEngine.stop();
          fetch('/api/sentinel/alert', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ active: false }),
          }).catch(() => {});
          msg = 'Alert dismissed';
          break;
        }

        case 'STOP_SPEAKING': {
          voiceController.stop();
          return;
        }
      }

      if (msg) {
        setLastActionMessage(msg);
        setTimeout(() => setLastActionMessage(null), 2600);
      }
    },
    [resetAllActiveModes, studyAlarmEnabled]
  );

  const handleActionRef = useRef(handleAction);
  handleActionRef.current = handleAction;

  // Smart Camera Vision Capture (/faces/ face match + user personal data + AI)
  const handleCameraCapture = async (base64Image: string, spokenQuestion?: string) => {
    setIsAnalyzingImage(true);
    try {
      const response = await fetch('/api/vision/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: base64Image,
          spokenQuestion: spokenQuestion || '',
          model: selectedModel,
        }),
      });

      const data = await response.json();
      setIsAnalyzingImage(false);
      setIsCameraOpen(false);

      const reply = data.text || 'Maine dekh liya!';
      setVisionReply({ text: reply, id: Date.now() });
      setIsAssistantOpen(true);
    } catch {
      setIsAnalyzingImage(false);
      setIsCameraOpen(false);
      setVisionReply({ text: 'Camera image read nahi ho paayi, ek baar aur try karo.', id: Date.now() });
      setIsAssistantOpen(true);
    }
  };

  if (isControllerMode) {
    return <AndroidControllerView />;
  }

  if (isLaptopMode) {
    return <LaptopServerConsole onSwitchToIphoneView={() => setIsLaptopMode(false)} />;
  }

  const anyModalOpen =
    isAssistantOpen || isCameraOpen || isGameMenuOpen || isFunMenuOpen || isMeditationOpen || isChillModeOpen;

  return (
    <SolErrorBoundary onReset={resetAllActiveModes}>
      <main className="w-full h-full bg-black text-white overflow-hidden relative font-sans">
        {!hasStartedUp ? (
          <StartupSequence onComplete={() => setHasStartedUp(true)} />
        ) : (
          <Dashboard
            tasks={tasks}
            reminder={reminder}
            upcomingTask={upcomingTask}
            selectedModel={selectedModel}
            isModalOpen={anyModalOpen}
            isStudyModeActive={isStudyModeActive}
            isNormalModeActive={isNormalModeActive}
            studyAlarmEnabled={studyAlarmEnabled}
            onToggleStudyAlarm={(enabled) => {
              setStudyAlarmEnabled(enabled);
              if (!enabled) alertAudioEngine.stop();
            }}
            onToggleStudyMode={(active) => {
              if (active) {
                resetAllActiveModes();
                setIsStudyModeActive(true);
              } else {
                setIsStudyModeActive(false);
                setIsStudyIntruderAlert(false);
                alertAudioEngine.stop();
              }
            }}
            onStudyAlertChange={setIsStudyIntruderAlert}
            onToggleNormalMode={(active) => {
              if (active) {
                resetAllActiveModes();
                setIsNormalModeActive(true);
              } else {
                setIsNormalModeActive(false);
              }
            }}
            onOpenMeditationMode={(env) => {
              resetAllActiveModes();
              if (env) setMeditationEnv(env);
              setMeditationActive(true);
              setIsMeditationOpen(true);
            }}
            onOpenFunMode={(sub = 'menu') => {
              resetAllActiveModes();
              setFunSubMode(sub);
              setIsFunMenuOpen(true);
            }}
            onOpenGameMode={(sub = 'menu') => {
              resetAllActiveModes();
              setGameSubMode(sub);
              setIsGameMenuOpen(true);
            }}
            onVoiceAction={handleAction}
            onUpdateTasks={setTasks}
            onUpdateReminder={setReminder}
            onUpdateUpcoming={setUpcomingTask}
            onOpenAssistant={() => setIsAssistantOpen(true)}
            onOpenCamera={() => {
              resetAllActiveModes();
              setIsCameraOpen(true);
            }}
            onOpenChillMode={() => {
              resetAllActiveModes();
              setIsChillModeOpen(true);
            }}
            onOpenBackendConnect={() => setIsBackendModalOpen(true)}
            backendUrl={backendUrl}
            lastActionMessage={lastActionMessage}
          />
        )}

        {/* Assistant Modal */}
        <AssistantModal
          isOpen={isAssistantOpen}
          onClose={() => setIsAssistantOpen(false)}
          onAction={handleAction}
          onOpenCamera={() => {
            resetAllActiveModes();
            setIsCameraOpen(true);
          }}
          tasks={tasks}
          reminder={reminder}
          upcomingTask={upcomingTask}
          selectedModel={selectedModel}
          externalReply={visionReply}
        />

        {/* Guided 5-Minute Meditation Mode */}
        <SolErrorBoundary
          onReset={() => {
            meditationAudio.stop();
            voiceController.stop();
            setMeditationActive(false);
            setIsMeditationOpen(false);
            void pushOledEyeState('idle', 0, 0);
          }}
        >
          <MeditationModeModal
            isOpen={isMeditationOpen}
            env={meditationEnv}
            onChangeEnv={setMeditationEnv}
            active={meditationActive}
            onActiveChange={setMeditationActive}
            onClose={() => {
              meditationAudio.stop();
              voiceController.stop();
              setMeditationActive(false);
              setIsMeditationOpen(false);
              void pushOledEyeState('idle', 0, 0);
            }}
          />
        </SolErrorBoundary>

        {/* Fun Mode Hub (Dance, Air Piano, Tic-Tac-Toe, RPS) */}
        <FunModeModal
          isOpen={isFunMenuOpen}
          initialSubMode={funSubMode}
          danceTrack={danceTrack}
          onDanceTrackChange={setDanceTrack}
          remoteDancePlaying={dancePlaying}
          onDancePlayingChange={setDancePlaying}
          onSubModeChange={setFunSubMode}
          onClose={() => {
            danceAudio.stop();
            voiceController.stop();
            stopMotorsNow();
            setDancePlaying(false);
            setIsFunMenuOpen(false);
            void pushOledEyeState('idle', 0, 0);
          }}
          onSwitchToGameMode={(mode) => {
            danceAudio.stop();
            stopMotorsNow();
            setDancePlaying(false);
            setIsFunMenuOpen(false);
            setGameSubMode(mode);
            setIsGameMenuOpen(true);
          }}
        />

        {/* Robot Vision & Control Me Modal */}
        <GameModeModal
          isOpen={isGameMenuOpen}
          initialSubMode={gameSubMode}
          onSubModeChange={setGameSubMode}
          onClose={() => {
            voiceController.stop();
            stopMotorsNow();
            setIsGameMenuOpen(false);
            void pushOledEyeState('idle', 0, 0);
          }}
        />

        {/* Chill Mode Modal */}
        <ChillModeModal
          isOpen={isChillModeOpen}
          onClose={() => {
            voiceController.stop();
            setIsChillModeOpen(false);
            void pushOledEyeState('idle', 0, 0);
          }}
        />

        {/* Camera Viewfinder */}
        <CameraViewfinder
          isOpen={isCameraOpen}
          onClose={() => setIsCameraOpen(false)}
          onCaptureImage={handleCameraCapture}
          isAnalyzing={isAnalyzingImage}
        />

        <BackendConnectModal
          isOpen={isBackendModalOpen}
          onClose={() => setIsBackendModalOpen(false)}
        />

        <OfflineIndicator />
      </main>
    </SolErrorBoundary>
  );
}
