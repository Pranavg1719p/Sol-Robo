import React, { useState, useEffect, useRef } from 'react';
import {
  Clock,
  Wifi,
  Volume2,
  VolumeX,
  Calendar,
  CheckCircle2,
  Circle,
  Plus,
  Trash2,
  Edit2,
  Check,
  X,
  ShieldAlert,
  Zap,
  Timer,
  BookOpen,
  Eye,
  Gamepad2,
  Sparkles,
  Flame,
  Cpu,
  Mic,
} from 'lucide-react';
import { SolStatusVisual, SolVisualGesture } from './SolStatusVisual';
import { StudySentinel, formatProductiveTime } from './StudySentinel';
import { NormalEyeStage } from './NormalEyeStage';
import { pushOledEyeState } from '../utils/oledSync';
import {
  TaskItem,
  UpcomingTask,
  EyeMood,
  SolAction,
  OledEyeAnim,
  FunSubMode,
  GameSubMode,
  MeditationEnv,
} from '../types';
import {
  voiceController,
  speechRecognizer,
  getMuteState,
  setGlobalMuted,
  setSectionMuted,
  subscribeMutes,
} from '../utils/speech';
import { parseQuickVoiceCommand } from '../utils/commandParser';
import { streamSolChat } from '../utils/streamChat';
import { acquireCameraStream, attachStreamToVideo, releaseCameraStream } from '../utils/cameraManager';

interface DashboardProps {
  tasks: TaskItem[];
  reminder: string;
  upcomingTask: UpcomingTask;
  selectedModel?: string;
  isModalOpen?: boolean;
  isStudyModeActive: boolean;
  isNormalModeActive: boolean;
  studyAlarmEnabled: boolean;
  onToggleStudyAlarm: (enabled: boolean) => void;
  onToggleStudyMode: (active: boolean) => void;
  onStudyAlertChange?: (alert: boolean) => void;
  onToggleNormalMode: (active: boolean) => void;
  onOpenMeditationMode: (env?: MeditationEnv) => void;
  onOpenFunMode: (subMode?: FunSubMode) => void;
  onOpenGameMode: (subMode?: GameSubMode) => void;
  onVoiceAction?: (action: SolAction, feedbackMsg?: string) => void;
  onUpdateTasks: (tasks: TaskItem[]) => void;
  onUpdateReminder: (reminder: string) => void;
  onUpdateUpcoming: (upcoming: UpcomingTask) => void;
  onOpenAssistant: () => void;
  onOpenBackendConnect?: () => void;
  backendUrl?: string;
  lastActionMessage?: string | null;
}

function buildGreetingForPerson(rawName: string): string {
  const clean = rawName.replace(/[_-]+/g, ' ').trim();
  const lower = clean.toLowerCase();
  if (!clean || lower === 'owner' || lower === 'user' || lower === 'unknown') {
    return 'Arre kaise ho Pranav!';
  }
  if (lower.includes('prasad')) {
    return 'Namaste Prasad Sir, kaise ho aap!';
  }
  if (lower.includes('pranav')) {
    return 'Arre kaise ho Pranav!';
  }
  if (lower.includes('sir') || lower.includes('mam') || lower.includes('maam')) {
    return `Namaste ${clean}, kaise ho aap!`;
  }
  return `Kaise ho ${clean}!`;
}

export const Dashboard: React.FC<DashboardProps> = ({
  tasks,
  reminder,
  upcomingTask,
  selectedModel = 'gemini-4-hydrogen',
  isModalOpen = false,
  isStudyModeActive,
  isNormalModeActive,
  studyAlarmEnabled,
  onToggleStudyAlarm,
  onToggleStudyMode,
  onStudyAlertChange,
  onToggleNormalMode,
  onOpenMeditationMode,
  onOpenFunMode,
  onOpenGameMode,
  onVoiceAction,
  onUpdateTasks,
  onUpdateReminder,
  onUpdateUpcoming,
  onOpenAssistant,
  onOpenBackendConnect,
  backendUrl,
  lastActionMessage,
}) => {
  // Live Clock
  const [timeStr, setTimeStr] = useState<string>('9:30');
  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      let hours = now.getHours();
      const minutes = now.getMinutes().toString().padStart(2, '0');
      hours = hours % 12 || 12;
      setTimeStr(`${hours}:${minutes}`);
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  // Mute State Sync
  const [globalMuted, setGlobalMutedState] = useState<boolean>(() => getMuteState().globalMuted);
  const [dashMuted, setDashMutedState] = useState<boolean>(() => getMuteState().sectionMutes.dashboard);

  useEffect(() => {
    return subscribeMutes((m) => {
      setGlobalMutedState(m.globalMuted);
      setDashMutedState(m.sectionMutes.dashboard);
    });
  }, []);

  // Center Status Core State
  const [centerEyeMood, setCenterEyeMood] = useState<EyeMood>('happy');
  const [centerGesture, setCenterGesture] = useState<SolVisualGesture>('wave');
  const [gestureSpeech, setGestureSpeech] = useState<string | null>(null);
  const [lookTarget, setLookTarget] = useState<{ x: number; y: number } | null>(null);
  const [camLookTarget, setCamLookTarget] = useState<{ x: number; y: number } | null>(null);
  const [productiveSeconds, setProductiveSeconds] = useState<number>(0);
  const [isUserTracked, setIsUserTracked] = useState<boolean>(false);
  const [isIntruderAlert, setIsIntruderAlert] = useState<boolean>(false);
  const [isAiLoading, setIsAiLoading] = useState<boolean>(false);
  const [isHandsFreeLive, setIsHandsFreeLive] = useState<boolean>(false);

  const latestPropsRef = useRef({
    tasks,
    reminder,
    upcomingTask,
    selectedModel,
    isModalOpen,
    onVoiceAction,
    onOpenAssistant,
  });
  latestPropsRef.current = {
    tasks,
    reminder,
    upcomingTask,
    selectedModel,
    isModalOpen,
    onVoiceAction,
    onOpenAssistant,
  };
  const homeHistoryRef = useRef<Array<{ role: 'user' | 'assistant'; text: string }>>([]);
  const homeAbortRef = useRef<AbortController | null>(null);
  const speechBubbleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const greetedPeopleRef = useRef<Map<string, number>>(new Map());

  const showHomeBubble = (text: string, durationMs = 4200) => {
    if (speechBubbleTimerRef.current) clearTimeout(speechBubbleTimerRef.current);
    setGestureSpeech(text);
    if (durationMs > 0) {
      speechBubbleTimerRef.current = setTimeout(() => {
        setGestureSpeech(null);
      }, durationMs);
    }
  };

  // Continuous Background Face Recognition Greeting while idle on Dashboard
  const isIdleOnDashboard = !isModalOpen && !isStudyModeActive && !isNormalModeActive;
  useEffect(() => {
    if (!isIdleOnDashboard) return;
    if (typeof window !== 'undefined' && (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)) {
      return;
    }

    let cancelled = false;
    let scanBusy = false;
    let permissionBlockedUntil = 0;

    const runQuickFaceCheck = async () => {
      if (cancelled || scanBusy || latestPropsRef.current.isModalOpen) return;
      if (Date.now() < permissionBlockedUntil) return;
      scanBusy = true;
      let stream: MediaStream | null = null;
      const video = document.createElement('video');
      video.playsInline = true;
      video.muted = true;

      try {
        stream = await acquireCameraStream({
          facingMode: 'user',
          width: 320,
          height: 240,
          priority: 'background',
        });
        if (cancelled || latestPropsRef.current.isModalOpen) {
          releaseCameraStream(stream);
          stream = null;
          return;
        }

        attachStreamToVideo(video, stream);
        await new Promise((r) => setTimeout(r, 380));
        if (cancelled || latestPropsRef.current.isModalOpen || video.videoWidth === 0) return;

        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 240;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, 320, 240);
        const imageBase64 = canvas.toDataURL('image/jpeg', 0.65);

        // Immediately release hardware camera so other modes stay conflict-free
        releaseCameraStream(stream);
        stream = null;

        const resp = await fetch('/api/sentinel/silent-identify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageBase64 }),
        });
        if (!resp.ok || cancelled) return;

        const data = await resp.json();
        if (data?.recognized && data?.matchedName) {
          const personKey = String(data.matchedName).trim().toLowerCase();
          const now = Date.now();
          const lastGreetedAt = greetedPeopleRef.current.get(personKey) || 0;

          if (now - lastGreetedAt > 90_000) {
            greetedPeopleRef.current.set(personKey, now);
            const greeting = buildGreetingForPerson(String(data.matchedName));
            setCenterEyeMood('happy');
            setCenterGesture('wave');
            showHomeBubble(greeting, 4200);

            speechRecognizer.pause();
            voiceController.speak(
              greeting,
              () => {
                setCenterGesture('idle');
                if (!latestPropsRef.current.isModalOpen) {
                  speechRecognizer.resume();
                }
              },
              { section: 'dashboard', style: 'soft' }
            );
          }
        }
      } catch (err: any) {
        if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
          permissionBlockedUntil = Date.now() + 60_000;
        }
      } finally {
        if (stream) {
          releaseCameraStream(stream);
        }
        video.srcObject = null;
        scanBusy = false;
      }
    };

    const initialTimer = setTimeout(() => {
      void runQuickFaceCheck();
    }, 1800);

    const interval = setInterval(() => {
      void runQuickFaceCheck();
    }, 4500);

    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearInterval(interval);
    };
  }, [isIdleOnDashboard]);

  // Dashboard Always-Listening Hands-Free Voice Loop (executes silently on routine actions; speaks only when needed)
  useEffect(() => {
    voiceController.prefetch();

    if (isModalOpen || isNormalModeActive || !speechRecognizer.isSupported()) {
      homeAbortRef.current?.abort();
      speechRecognizer.pause();
      setIsHandsFreeLive(false);
      return;
    }

    const handleDashboardVoice = async (rawCommand: string) => {
      const cmd = rawCommand.trim();
      if (!cmd) return;

      const {
        tasks: curTasks,
        reminder: curReminder,
        upcomingTask: curUpcoming,
        selectedModel: curModel,
        onVoiceAction: dispatchAction,
        onOpenAssistant: openSolModal,
      } = latestPropsRef.current;

      if (cmd === '__WAKE_OPEN__') {
        speechRecognizer.pause();
        setIsHandsFreeLive(false);
        openSolModal();
        return;
      }

      const local = parseQuickVoiceCommand(cmd);
      if (local.isLocalMatch) {
        if (local.action?.type === 'STOP_SPEAKING') {
          homeAbortRef.current?.abort();
          voiceController.stop();
          setCenterGesture('idle');
          setCenterEyeMood('happy');
          showHomeBubble('Shant hoon.', 1600);
          speechRecognizer.resume();
          return;
        }

        if (local.action?.type === 'OPEN_ASSISTANT') {
          speechRecognizer.pause();
          setIsHandsFreeLive(false);
          openSolModal();
          return;
        }

        if (local.action?.type === 'BOOST_ME') {
          speechRecognizer.pause();
          void triggerAiPepTalk();
          return;
        }

        if (local.action?.type === 'READ_REMINDER') {
          speechRecognizer.pause();
          setCenterEyeMood('happy');
          setCenterGesture('wave');
          showHomeBubble(curReminder, 4000);
          voiceController.speak(
            curReminder,
            () => {
              setCenterGesture('idle');
              if (!latestPropsRef.current.isModalOpen) speechRecognizer.resume();
            },
            { section: 'dashboard', style: 'soft' }
          );
          return;
        }

        if (local.isHiddenJoke && local.replyText) {
          speechRecognizer.pause();
          setCenterEyeMood('wink');
          setCenterGesture('wink');
          showHomeBubble(local.replyText, 4000);
          voiceController.speak(
            local.replyText,
            () => {
              setCenterGesture('idle');
              setCenterEyeMood('happy');
              if (!latestPropsRef.current.isModalOpen) speechRecognizer.resume();
            },
            { section: 'dashboard', style: 'soft' }
          );
          return;
        }

        if (local.action) {
          if (local.action.type === 'DISMISS_ALERT') {
            setIsIntruderAlert(false);
          }

          const shouldBeSilent = Boolean(local.silent || local.action.silent);
          dispatchAction?.(local.action, local.replyText);

          if (shouldBeSilent) {
            setCenterEyeMood('happy');
            setCenterGesture('idle');
            if (local.replyText) {
              showHomeBubble(local.replyText, 1800);
            }
            speechRecognizer.resume();
            return;
          }

          speechRecognizer.pause();
          setCenterEyeMood('happy');
          setCenterGesture('wave');
          const reply = local.replyText || 'Ho gaya!';
          showHomeBubble(reply, 3200);
          voiceController.speak(
            reply,
            () => {
              setCenterGesture('idle');
              const openedModal =
                local.action?.type === 'OPEN_GAME_MENU' ||
                local.action?.type === 'START_OBJECT_GAME' ||
                local.action?.type === 'START_CONTROL_GAME' ||
                local.action?.type === 'OPEN_FUN_MODE' ||
                local.action?.type === 'START_DANCE_MODE' ||
                local.action?.type === 'START_TTT_GAME' ||
                local.action?.type === 'START_RPS_GAME' ||
                local.action?.type === 'START_PIANO_MODE' ||
                local.action?.type === 'START_MEDITATION_MODE' ||
                local.action?.type === 'OPEN_CAMERA';
              if (!latestPropsRef.current.isModalOpen && !openedModal) {
                speechRecognizer.resume();
              }
            },
            { section: 'dashboard', style: 'soft' }
          );
          return;
        }
      }

      // Open-ended Hinglish Q&A directly on Home Screen
      speechRecognizer.pause();
      setCenterEyeMood('curious');
      setCenterGesture('wave');

      homeAbortRef.current?.abort();
      const controller = new AbortController();
      homeAbortRef.current = controller;

      let gotActionModal = false;
      const result = await streamSolChat({
        message: cmd,
        history: homeHistoryRef.current,
        model: curModel,
        currentTasks: curTasks.map((t) => t.title),
        currentReminder: curReminder,
        currentUpcoming: curUpcoming,
        speakLive: true,
        section: 'dashboard',
        signal: controller.signal,
        onTextUpdate: (partial) => {
          setCenterEyeMood('happy');
          showHomeBubble(partial, 0);
        },
        onAction: (action, text) => {
          if (action.type === 'BOOST_ME') {
            void triggerAiPepTalk();
            return;
          }
          if (action.type === 'DISMISS_ALERT') {
            setIsIntruderAlert(false);
          }
          gotActionModal =
            action.type === 'OPEN_GAME_MENU' ||
            action.type === 'START_OBJECT_GAME' ||
            action.type === 'START_CONTROL_GAME' ||
            action.type === 'OPEN_FUN_MODE' ||
            action.type === 'START_DANCE_MODE' ||
            action.type === 'START_TTT_GAME' ||
            action.type === 'START_RPS_GAME' ||
            action.type === 'START_PIANO_MODE' ||
            action.type === 'START_MEDITATION_MODE' ||
            action.type === 'OPEN_CAMERA' ||
            action.type === 'OPEN_ASSISTANT';
          dispatchAction?.(action, text);
        },
        onSpeechFinished: () => {
          setCenterGesture('idle');
          setCenterEyeMood('happy');
          speechBubbleTimerRef.current = setTimeout(() => setGestureSpeech(null), 2600);
          if (!latestPropsRef.current.isModalOpen && !gotActionModal) {
            speechRecognizer.resume();
          }
        },
      });

      if (result.text && !result.error) {
        homeHistoryRef.current = [
          ...homeHistoryRef.current.slice(-4),
          { role: 'user', text: cmd },
          { role: 'assistant', text: result.text },
        ];
      }
    };

    speechRecognizer.setWakeWordActive(false);
    speechRecognizer.setCallbacks(
      (transcript, isFinal) => {
        const clean = transcript.trim();
        if (!clean) return;
        if (!isFinal) {
          setGestureSpeech(`“${clean}”`);
          return;
        }
        void handleDashboardVoice(clean);
      },
      () => {
        setIsHandsFreeLive(false);
      },
      (listening) => {
        setIsHandsFreeLive(listening);
      }
    );

    voiceController.setSpeakingListener((speaking) => {
      if (!speaking && !latestPropsRef.current.isModalOpen) {
        setTimeout(() => {
          if (!latestPropsRef.current.isModalOpen && !voiceController.getSpeaking()) {
            speechRecognizer.resume();
          }
        }, 70);
      }
    });

    speechRecognizer.start(true);
    const armOnTap = () => {
      voiceController.unlock();
      if (!latestPropsRef.current.isModalOpen) speechRecognizer.start(true);
    };
    window.addEventListener('pointerdown', armOnTap, { once: true, passive: true });
    window.addEventListener('touchstart', armOnTap, { once: true, passive: true });

    return () => {
      if (speechBubbleTimerRef.current) clearTimeout(speechBubbleTimerRef.current);
      homeAbortRef.current?.abort();
      window.removeEventListener('pointerdown', armOnTap);
      window.removeEventListener('touchstart', armOnTap);
      speechRecognizer.stop();
      setIsHandsFreeLive(false);
    };
  }, [isModalOpen, isNormalModeActive]);

  // Subtle Ambient Pulse Refresh (every 3 minutes)
  useEffect(() => {
    if (isIntruderAlert) return;

    const timer = setInterval(() => {
      if (isIntruderAlert) return;
      const choices: Array<{ gesture: SolVisualGesture; mood: EyeMood }> = [
        { gesture: 'wink', mood: 'wink' },
        { gesture: 'wave', mood: 'happy' },
        { gesture: 'sleep', mood: 'sleepy' },
      ];
      const chosen = choices[Math.floor(Math.random() * choices.length)];
      setCenterGesture(chosen.gesture);
      setCenterEyeMood(chosen.mood);

      setTimeout(() => {
        setCenterGesture('idle');
        setCenterEyeMood('happy');
      }, 3800);
    }, 3 * 60 * 1000);

    return () => clearInterval(timer);
  }, [isIntruderAlert]);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isIntruderAlert) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const y = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    setLookTarget({ x, y });
  };

  const handlePointerLeave = () => {
    setLookTarget(null);
  };

  // Editable Reminder
  const [isEditingReminder, setIsEditingReminder] = useState(false);
  const [reminderDraft, setReminderDraft] = useState(reminder);
  useEffect(() => {
    setReminderDraft(reminder);
  }, [reminder]);

  const saveReminder = () => {
    if (reminderDraft.trim()) {
      onUpdateReminder(reminderDraft.trim());
    }
    setIsEditingReminder(false);
  };

  const handlePlayReminder = () => {
    voiceController.speak(reminder, { section: 'dashboard', style: 'soft' });
    setCenterEyeMood('happy');
    setCenterGesture('wave');
    setTimeout(() => setCenterGesture('idle'), 2200);
  };

  // Soft Hinglish Focus Boost
  const triggerAiPepTalk = async () => {
    setIsAiLoading(true);
    speechRecognizer.pause();
    setCenterGesture('wink');
    setCenterEyeMood('happy');

    await streamSolChat({
      model: latestPropsRef.current.selectedModel,
      message: 'Give me ONE warm, calm, motivating 1-sentence Hinglish focus line.',
      speakLive: true,
      section: 'dashboard',
      onTextUpdate: (partial) => showHomeBubble(partial, 0),
      onSpeechFinished: () => {
        setIsAiLoading(false);
        setCenterGesture('idle');
        speechBubbleTimerRef.current = setTimeout(() => setGestureSpeech(null), 3500);
        if (!latestPropsRef.current.isModalOpen) speechRecognizer.resume();
      },
    });
    setIsAiLoading(false);
  };

  // Task Management
  const [isAddingTask, setIsAddingTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editTaskTitle, setEditTaskTitle] = useState('');

  const toggleTask = (id: string) => {
    onUpdateTasks(tasks.map((t) => (t.id === id ? { ...t, completed: !t.completed } : t)));
  };

  const deleteTask = (id: string) => {
    onUpdateTasks(tasks.filter((t) => t.id !== id));
  };

  const startEditTask = (task: TaskItem) => {
    setEditingTaskId(task.id);
    setEditTaskTitle(task.title);
  };

  const saveEditTask = (id: string) => {
    if (editTaskTitle.trim()) {
      onUpdateTasks(tasks.map((t) => (t.id === id ? { ...t, title: editTaskTitle.trim() } : t)));
    }
    setEditingTaskId(null);
  };

  const handleAddTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    const newTask: TaskItem = {
      id: Date.now().toString(),
      title: newTaskTitle.trim(),
      completed: false,
      createdAt: Date.now(),
    };
    onUpdateTasks([...tasks, newTask]);
    setNewTaskTitle('');
    setIsAddingTask(false);
  };

  // Editable Upcoming Task
  const [isEditingUpcoming, setIsEditingUpcoming] = useState(false);
  const [upcomingTitleDraft, setUpcomingTitleDraft] = useState(upcomingTask.title);
  const [upcomingTimeDraft, setUpcomingTimeDraft] = useState(upcomingTask.time);

  useEffect(() => {
    setUpcomingTitleDraft(upcomingTask.title);
    setUpcomingTimeDraft(upcomingTask.time);
  }, [upcomingTask]);

  const saveUpcoming = () => {
    if (upcomingTitleDraft.trim()) {
      onUpdateUpcoming({
        ...upcomingTask,
        title: upcomingTitleDraft.trim(),
        time: upcomingTimeDraft.trim() || '8:00 PM',
      });
    }
    setIsEditingUpcoming(false);
  };

  // Reset Study alert cleanly whenever Study Mode is turned OFF & sync OLED single eye
  useEffect(() => {
    if (!isStudyModeActive) {
      setIsIntruderAlert(false);
      onStudyAlertChange?.(false);
      setIsUserTracked(false);
      setCamLookTarget(null);
      setCenterEyeMood('happy');
      setCenterGesture('idle');
    }
  }, [isStudyModeActive, onStudyAlertChange]);

  const homeOledAnim: OledEyeAnim = isIntruderAlert
    ? 'alert'
    : isStudyModeActive
    ? 'study'
    : centerEyeMood === 'wink'
    ? 'wink'
    : 'idle';

  useEffect(() => {
    if (isModalOpen) return;
    void pushOledEyeState(homeOledAnim, 0, 0);
  }, [isModalOpen, homeOledAnim]);

  const handleAlertStateChange = (alert: boolean) => {
    if (!isStudyModeActive) return;
    setIsIntruderAlert(alert);
    onStudyAlertChange?.(alert);
    if (alert) {
      setCenterEyeMood('alert');
      setCenterGesture('alert');
    } else {
      setCenterEyeMood('happy');
      setCenterGesture('idle');
    }
  };

  // Render distraction-free Normal Mode
  if (isNormalModeActive) {
    return (
      <NormalEyeStage
        onExitNormalMode={() => onToggleNormalMode(false)}
        onSwitchToStudyMode={() => {
          onToggleNormalMode(false);
          onToggleStudyMode(true);
        }}
        onOpenFunMode={onOpenFunMode}
      />
    );
  }

  return (
    <div
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={`relative w-screen h-screen transition-colors duration-500 overflow-hidden flex flex-col justify-between safe-left safe-right safe-top safe-bottom p-2 sm:p-3 select-none ${
        isIntruderAlert ? 'bg-red-950/80' : 'bg-black'
      } text-neutral-100 font-sans`}
    >
      {/* Subtle Radial Vignette Glow behind SOL eyes */}
      {!isIntruderAlert && (
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background: 'radial-gradient(circle at 50% 52%, rgba(255,255,255,0.05) 0%, rgba(0,0,0,0) 58%)',
          }}
        />
      )}

      {isIntruderAlert && (
        <div className="absolute inset-0 pointer-events-none border-4 border-red-600 bg-red-950/30 animate-pulse z-30" />
      )}

      <div className="w-full max-w-[940px] mx-auto flex-1 flex flex-col justify-between py-0.5 h-full relative z-10">
        {/* TOP HEADER BAR: Clock + Classic Segmented Modes + Voice Mute */}
        <div className="flex items-center justify-between gap-2 z-10 w-full mb-1 px-1">
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="flex items-center gap-1.5">
              <Clock className={`w-4 h-4 ${isIntruderAlert ? 'text-red-400 glow-svg-red' : 'text-neutral-300'}`} />
              <span className="text-xl sm:text-2xl font-bold tracking-tight text-white font-mono tabular-nums glow-text-silver">
                {timeStr}
              </span>
            </div>

            <div
              className="hidden sm:flex items-center gap-1.5 text-xs font-mono text-neutral-400 tabular-nums"
              title="Productive time only runs in Study Mode while you are in frame"
            >
              <Timer className={`w-3.5 h-3.5 ${isUserTracked && !isIntruderAlert ? 'text-emerald-400' : 'text-neutral-500'}`} />
              <span className={isUserTracked && !isIntruderAlert ? 'text-emerald-300 font-semibold' : ''}>
                {formatProductiveTime(productiveSeconds)}
              </span>
              {!isStudyModeActive && !isIntruderAlert && <span className="text-neutral-600">· Idle</span>}
            </div>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-xl bg-neutral-950 border border-white/10 overflow-x-auto">
            <button
              onClick={() => onToggleNormalMode(true)}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-neutral-300 hover:text-white hover:bg-neutral-900 transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              title="Normal Mode — Ambient laser focus stage"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Normal</span>
            </button>

            <button
              onClick={() => onToggleStudyMode(!isStudyModeActive)}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                isStudyModeActive
                  ? 'bg-white text-black shadow-sm font-bold'
                  : 'text-neutral-300 hover:text-white hover:bg-neutral-900'
              }`}
              title="Study Mode"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Study</span>
            </button>

            <button
              onClick={() => onOpenMeditationMode()}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-neutral-300 hover:text-white hover:bg-neutral-900 transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              title="5-Minute Guided Meditation (Forest, Mountain, Beach)"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Meditate</span>
            </button>

            <button
              onClick={() => onOpenFunMode('menu')}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-neutral-300 hover:text-white hover:bg-neutral-900 transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              title="Fun Mode — Dance, Air Piano, Tic-Tac-Toe, RPS"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>Fun</span>
            </button>

            <button
              onClick={() => onOpenGameMode('menu')}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-neutral-300 hover:text-white hover:bg-neutral-900 transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              title="Robot Vision & Control Me"
            >
              <Gamepad2 className="w-3.5 h-3.5" />
              <span>Robot RC</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isIntruderAlert && (
              <div className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-600 text-white text-[11px] font-black tracking-wider font-mono animate-bounce glow-red">
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>ALERT</span>
              </div>
            )}

            <button
              onClick={() => setGlobalMuted(!globalMuted)}
              className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-bold flex items-center gap-1 transition-all cursor-pointer whitespace-nowrap ${
                globalMuted
                  ? 'bg-red-950/80 border-red-600 text-red-200'
                  : 'bg-neutral-950 border-white/10 text-neutral-300 hover:text-white hover:border-white/30'
              }`}
              title="Overall Global Voice Mute"
            >
              {globalMuted ? <VolumeX className="w-3.5 h-3.5 text-red-400" /> : <Volume2 className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{globalMuted ? 'Muted' : 'Voice'}</span>
            </button>

            <button
              onClick={() => setSectionMuted('dashboard', !dashMuted)}
              className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1 transition-all cursor-pointer whitespace-nowrap ${
                dashMuted
                  ? 'bg-neutral-800 border-white/30 text-white'
                  : 'bg-neutral-950 border-white/10 text-neutral-400 hover:text-white'
              }`}
              title="Dashboard Section Mute"
            >
              {dashMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              <span className="hidden md:inline">Home</span>
            </button>

            {onOpenBackendConnect ? (
              <button
                onClick={onOpenBackendConnect}
                className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap ${
                  backendUrl
                    ? 'bg-emerald-950/60 border-emerald-700/70 text-emerald-200 hover:border-emerald-400'
                    : 'bg-neutral-950 border-white/10 text-neutral-300 hover:text-white hover:border-white/30'
                }`}
                title="Connect Windows / Linux Laptop Backend"
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    backendUrl ? 'bg-emerald-400' : 'bg-amber-400'
                  }`}
                />
                <Wifi className="w-3.5 h-3.5" />
                <span className="hidden md:inline">{backendUrl ? 'Laptop' : 'Link'}</span>
              </button>
            ) : (
              <Wifi className="w-4 h-4 text-neutral-400 hidden sm:block ml-0.5" />
            )}
          </div>
        </div>

        {/* DASHBOARD GRID */}
        <div className="flex-1 grid grid-cols-12 gap-3 sm:gap-4 items-stretch min-h-0 py-0.5">
          {/* LEFT COLUMN: Reminder + To Do List */}
          <div className="col-span-4 flex flex-col gap-2 justify-start h-full">
            <div className="glass-panel rounded-2xl px-3 py-1.5 sm:py-2 flex items-center justify-between border border-neutral-800 hover:border-neutral-700 bg-neutral-950/85 glow-silver-pill transition-all">
              <div className="flex items-center gap-2 flex-1 min-w-0 mr-1">
                <button
                  onClick={() => setIsEditingReminder(true)}
                  className="text-neutral-400 hover:text-white transition-colors shrink-0 cursor-pointer"
                  title="Edit reminder"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                </button>

                {isEditingReminder ? (
                  <div className="flex items-center gap-1 flex-1">
                    <input
                      id="sol-reminder-input"
                      name="reminder"
                      type="text"
                      aria-label="Daily reminder"
                      autoComplete="off"
                      value={reminderDraft}
                      onChange={(e) => setReminderDraft(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && saveReminder()}
                      autoFocus
                      className="w-full bg-neutral-900 text-xs px-2 py-0.5 rounded text-white border border-neutral-700 focus:outline-none"
                    />
                    <button onClick={saveReminder} className="text-white hover:text-neutral-300 cursor-pointer">
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={() => setIsEditingReminder(false)} className="text-neutral-500 cursor-pointer">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <span
                    onClick={() => setIsEditingReminder(true)}
                    className="text-xs sm:text-sm font-semibold tracking-wide text-neutral-200 truncate cursor-pointer hover:text-white"
                    title="Click to edit reminder"
                  >
                    {reminder}
                  </span>
                )}
              </div>

              <button
                onClick={handlePlayReminder}
                className="p-1 rounded-full text-neutral-400 hover:text-white hover:bg-neutral-800 active:scale-95 transition-all shrink-0 cursor-pointer"
                title="Read reminder softly"
              >
                <Volume2 className="w-4 h-4 text-white glow-svg-subtle" />
              </button>
            </div>

            <div className="glass-panel rounded-2xl p-2.5 sm:p-3 flex-1 flex flex-col justify-between border border-neutral-800 bg-neutral-950/85 overflow-hidden shadow-lg glow-silver">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <div className="flex items-center gap-1.5">
                    <div className="p-1 rounded-lg bg-neutral-900 border border-neutral-800">
                      <Calendar className="w-3.5 h-3.5 text-neutral-300" />
                    </div>
                    <h3 className="text-xs sm:text-sm font-bold text-white tracking-wide">To Do List</h3>
                  </div>

                  <button
                    onClick={() => setIsAddingTask(true)}
                    className="p-1 rounded-full text-neutral-400 hover:text-white hover:bg-neutral-800 transition-all cursor-pointer"
                    title="Add new task"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="space-y-1 max-h-[125px] sm:max-h-[155px] overflow-y-auto pr-1">
                  {tasks.length === 0 ? (
                    <p className="text-[11px] text-neutral-500 italic py-1">No tasks. Say &quot;Add task...&quot;</p>
                  ) : (
                    tasks.map((task) => (
                      <div
                        key={task.id}
                        className="group flex items-center justify-between text-xs py-0.5 px-1 rounded-lg hover:bg-neutral-900/60 transition-colors"
                      >
                        <div className="flex items-center gap-2 flex-1 min-w-0">
                          <button
                            onClick={() => toggleTask(task.id)}
                            className="shrink-0 text-neutral-500 hover:text-white transition-all active:scale-90 cursor-pointer"
                          >
                            {task.completed ? (
                              <CheckCircle2 className="w-4 h-4 text-white fill-neutral-900 glow-silver" />
                            ) : (
                              <Circle className="w-4 h-4 text-neutral-600 hover:text-neutral-300" />
                            )}
                          </button>

                          {editingTaskId === task.id ? (
                            <div className="flex items-center gap-1 flex-1">
                              <input
                                id={`sol-edit-task-${task.id}`}
                                name="editTaskTitle"
                                type="text"
                                aria-label="Edit task title"
                                autoComplete="off"
                                value={editTaskTitle}
                                onChange={(e) => setEditTaskTitle(e.target.value)}
                                onKeyDown={(e) => e.key === 'Enter' && saveEditTask(task.id)}
                                autoFocus
                                className="w-full bg-neutral-900 text-xs px-1.5 py-0.5 rounded text-white border border-neutral-700 focus:outline-none"
                              />
                              <button onClick={() => saveEditTask(task.id)} className="text-white cursor-pointer">
                                <Check className="w-3 h-3" />
                              </button>
                            </div>
                          ) : (
                            <span
                              onClick={() => toggleTask(task.id)}
                              className={`truncate cursor-pointer select-none font-medium ${
                                task.completed
                                  ? 'line-through text-neutral-500'
                                  : 'text-neutral-300 hover:text-white'
                              }`}
                            >
                              {task.title}
                            </span>
                          )}
                        </div>

                        <div className="opacity-0 group-hover:opacity-100 flex items-center gap-1 transition-opacity shrink-0">
                          <button
                            onClick={() => startEditTask(task)}
                            className="p-0.5 text-neutral-500 hover:text-neutral-300 cursor-pointer"
                            title="Edit"
                          >
                            <Edit2 className="w-3 h-3" />
                          </button>
                          <button
                            onClick={() => deleteTask(task.id)}
                            className="p-0.5 text-neutral-500 hover:text-red-400 cursor-pointer"
                            title="Delete"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}

                  {isAddingTask && (
                    <form onSubmit={handleAddTask} className="flex items-center gap-1 pt-1">
                      <input
                        id="sol-new-task-input"
                        name="newTaskTitle"
                        type="text"
                        aria-label="New task name"
                        autoComplete="off"
                        value={newTaskTitle}
                        onChange={(e) => setNewTaskTitle(e.target.value)}
                        placeholder="Task name..."
                        autoFocus
                        className="flex-1 bg-neutral-900 text-xs px-2 py-0.5 rounded-lg border border-neutral-700 text-white placeholder-neutral-500 focus:outline-none"
                      />
                      <button
                        type="submit"
                        className="px-2 py-0.5 bg-white text-black text-xs font-bold rounded-lg hover:bg-neutral-200 cursor-pointer"
                      >
                        Add
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsAddingTask(false)}
                        className="p-1 text-neutral-500 hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </form>
                  )}
                </div>
              </div>

              {!isAddingTask && (
                <button
                  onClick={() => setIsAddingTask(true)}
                  className="mt-1 flex items-center justify-center gap-1.5 w-full py-1.5 rounded-xl bg-neutral-900/80 hover:bg-neutral-800 text-neutral-300 hover:text-white text-xs font-semibold border border-neutral-800 transition-all cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>Add Task</span>
                </button>
              )}
            </div>
          </div>

          {/* CENTER COLUMN: Sleek Black & Silver SOL Core */}
          <div className="col-span-4 flex flex-col items-center justify-center relative">
            {gestureSpeech && (
              <div className="absolute top-0 z-20 px-3.5 py-1.5 rounded-xl bg-neutral-900/95 border border-neutral-700 text-xs font-semibold text-white shadow-xl glow-silver max-w-xs text-center leading-snug">
                {gestureSpeech}
              </div>
            )}

            <div className="flex flex-col items-center justify-center">
              <SolStatusVisual
                mood={centerEyeMood}
                gesture={centerGesture}
                glowColor={isIntruderAlert ? 'red' : 'silver'}
                isListening={isHandsFreeLive}
                size="lg"
                label={isIntruderAlert ? 'ALERT' : isStudyModeActive ? 'STUDY' : 'SOL'}
                onClick={() => {
                  if (!isIntruderAlert) {
                    setCenterGesture('wave');
                    setCenterEyeMood('happy');
                    setTimeout(() => {
                      setCenterGesture('idle');
                    }, 1500);
                  }
                }}
              />
            </div>

            {lastActionMessage && (
              <div className="absolute bottom-24 flex items-center gap-2 px-3 py-1 rounded-full bg-neutral-900/95 border border-neutral-700 text-xs font-medium text-white shadow-xl z-30">
                <span className="w-4 h-4 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center">
                  <Check className="w-3 h-3 stroke-[3]" />
                </span>
                <span>{lastActionMessage}</span>
              </div>
            )}
          </div>

          {/* RIGHT COLUMN: Upcoming Task + Study Sentinel (only in Study Mode) + SOL Mic Button */}
          <div className="col-span-4 flex flex-col justify-between items-end h-full gap-2">
            <div className="glass-panel rounded-2xl p-2.5 sm:p-3 w-full border border-neutral-800 bg-neutral-950/85 shadow-lg glow-silver">
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-1.5">
                  <div className="p-1 rounded-lg bg-neutral-900 border border-neutral-800">
                    <Calendar className="w-3.5 h-3.5 text-neutral-300" />
                  </div>
                  <h3 className="text-xs font-bold text-white tracking-wide">Upcoming Task</h3>
                </div>

                <button
                  onClick={() => setIsEditingUpcoming(!isEditingUpcoming)}
                  className="text-neutral-400 hover:text-white transition-colors cursor-pointer"
                  title="Edit upcoming task"
                >
                  <Edit2 className="w-3 h-3" />
                </button>
              </div>

              {isEditingUpcoming ? (
                <div className="space-y-1.5 pt-1">
                  <div>
                    <label htmlFor="sol-upcoming-title" className="text-[10px] text-neutral-400 block">Task Name</label>
                    <input
                      id="sol-upcoming-title"
                      name="upcomingTitle"
                      type="text"
                      autoComplete="off"
                      value={upcomingTitleDraft}
                      onChange={(e) => setUpcomingTitleDraft(e.target.value)}
                      className="w-full bg-neutral-900 text-xs px-2 py-0.5 rounded text-white border border-neutral-700"
                    />
                  </div>
                  <div>
                    <label htmlFor="sol-upcoming-time" className="text-[10px] text-neutral-400 block">Time</label>
                    <input
                      id="sol-upcoming-time"
                      name="upcomingTime"
                      type="text"
                      autoComplete="off"
                      value={upcomingTimeDraft}
                      onChange={(e) => setUpcomingTimeDraft(e.target.value)}
                      className="w-full bg-neutral-900 text-xs px-2 py-0.5 rounded text-white border border-neutral-700"
                    />
                  </div>
                  <div className="flex justify-end gap-1 pt-0.5">
                    <button
                      onClick={saveUpcoming}
                      className="px-2 py-0.5 bg-white text-black text-xs font-bold rounded cursor-pointer"
                    >
                      Save
                    </button>
                    <button
                      onClick={() => setIsEditingUpcoming(false)}
                      className="px-2 py-0.5 bg-neutral-800 text-neutral-400 text-xs rounded cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-0.5">
                  <p className="text-[10px] sm:text-[11px] text-neutral-400 font-mono tracking-tight">
                    {upcomingTask.dateLabel} • {upcomingTask.time}
                  </p>
                  <h4 className="text-sm sm:text-base font-bold text-white tracking-wide truncate">
                    {upcomingTask.title}
                  </h4>
                </div>
              )}
            </div>

            <div className="w-full flex items-end justify-between gap-2">
              {isStudyModeActive ? (
                <StudySentinel
                  onAlertChange={handleAlertStateChange}
                  isAlert={isIntruderAlert}
                  alarmEnabled={studyAlarmEnabled}
                  onToggleAlarm={onToggleStudyAlarm}
                  cameraSuspended={isModalOpen || !isStudyModeActive}
                  onUserTrack={setCamLookTarget}
                  onProductiveTick={(secs, active) => {
                    setProductiveSeconds(secs);
                    setIsUserTracked(active);
                  }}
                />
              ) : (
                <div className="flex items-end gap-2">
                  <div
                    className="px-2.5 py-2 rounded-2xl bg-neutral-950 border border-neutral-800 flex items-center gap-1.5 text-[10px] font-mono text-neutral-300"
                    title="0.96 inch Hardware OLED Sync Mode"
                  >
                    <Cpu className="w-3.5 h-3.5 text-neutral-400" />
                    <span className="uppercase">OLED: {homeOledAnim}</span>
                  </div>
                  <button
                    onClick={() => void triggerAiPepTalk()}
                    disabled={isAiLoading}
                    className="px-3 py-2 rounded-2xl bg-neutral-950 hover:bg-neutral-900 border border-neutral-800 hover:border-neutral-600 text-[11px] font-semibold text-neutral-300 hover:text-white flex items-center gap-1 transition-all cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    title="Quick motivating study boost"
                  >
                    <Flame className="w-3.5 h-3.5 text-neutral-300" />
                    <span>{isAiLoading ? 'Thinking…' : 'Boost'}</span>
                  </button>
                </div>
              )}

              {/* Classic Floating Glowing SOL Assistant Button */}
              <button
                onClick={onOpenAssistant}
                className={`group shrink-0 relative p-2.5 sm:p-3 rounded-full bg-neutral-950 border-2 transition-all shadow-2xl flex items-center justify-center cursor-pointer active:scale-95 ${
                  isIntruderAlert
                    ? 'border-red-500 glow-red animate-bounce'
                    : isHandsFreeLive
                    ? 'border-white glow-silver animate-pulse hover:scale-105'
                    : 'border-neutral-600 hover:border-white glow-silver hover:scale-105'
                }`}
                title={isHandsFreeLive ? 'SOL Hands-Free Active — Speak or tap' : 'Open SOL Assistant'}
              >
                <div className="w-8 h-8 sm:w-10 sm:h-10 flex items-center justify-center">
                  <Mic className={`w-5 h-5 sm:w-6 sm:h-6 ${isIntruderAlert ? 'text-red-400' : 'text-white'}`} />
                </div>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
