import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Play,
  Pause,
  RotateCcw,
  Volume2,
  VolumeX,
  Mountain,
  Trees,
  Waves,
  EyeOff,
  Eye,
} from 'lucide-react';
import { MeditationEnv } from '../types';
import { SolStatusVisual } from './SolStatusVisual';
import { meditationAudio } from '../utils/meditationAudio';
import { getMuteState, setSectionMuted, subscribeMutes, voiceController } from '../utils/speech';
import {
  acquireCameraStream,
  attachStreamToVideo,
  detachVideoElement,
  prewarmCameraFromClick,
  releaseCameraStream,
} from '../utils/cameraManager';
import { pushOledEyeState } from '../utils/oledSync';

interface MeditationModeModalProps {
  isOpen: boolean;
  env: MeditationEnv;
  onChangeEnv: (env: MeditationEnv) => void;
  active: boolean;
  onActiveChange: (active: boolean) => void;
  onClose: () => void;
}

const TOTAL_MEDITATION_SECONDS = 300; // 5 minutes
const SEGMENT_INTERVAL_SECONDS = 48;

const STORY_SEGMENTS: Record<MeditationEnv, string[]> = {
  forest: [
    'Aankhein pyaar se band kar lo. Socho tum ek gehre, shant jungle ke beech akela chal rahe ho, jahan sirf hawa aur patton ki madhur aawaz hai.',
    'Har taraf thandi hariyali hai. Kisi ka koi shor nahi, koi chinta nahi, koi kaam ka bojh nahi. Bas tum aur yeh shant van.',
    'Pedon ke beech se sunheri dhoop zameen par gir rahi hai. Tumhare har kadam ke saath saari thakaan dheere dheere pighal rahi hai.',
    'Paas hi ek chhota sa saaf jharna beh raha hai. Uski thandi lehar jaise tumhare mann ke saare bhaari vichar bahaa kar le ja rahi hai.',
    'Yahan tum bilkul surakshit ho, azaad ho. Kuch sochna nahi hai, kisi ko kuch saabit nahi karna hai. Bas is shanti mein tehre raho.',
    'Mehsoos karo ki tumhara mann ek khule aasmaan ki tarah halka aur saaf ho gaya hai. Ek gehri sukoon bhari khamoshi tumhare andar utar rahi hai.',
  ],
  mountain: [
    'Dheere se aankhein band karo. Kalpana karo ki tum ek oonche, shant pahad ki choti par akele baithe ho, jahan thandi taazi hawa chal rahi hai.',
    'Neeche door tak safed baadal dhire dhire tair rahe hain. Duniya ka saara shor aur bhaag-daud bahut neeche chhoot chuki hai.',
    'Tumhare aas-paas bas vishaal, sthir pahaad hain — shaant, mazboot, aur bilkul atal. Unhi ki tarah tumhara mann bhi sthir ho raha hai.',
    'Thandi pahadi hawa tumhare chehre ko choo rahi hai aur har tension ko apne saath uda le ja rahi hai.',
    'Door aasmaan mein halki sunheri roshni fail rahi hai. Koi jaldi nahi hai, koi ghabrahat nahi hai. Bas yeh pal aur poori shanti.',
    'Apne andar is pahadi khamoshi ko mehsoos karo. Halka, tension-free, aur bilkul shaant.',
  ],
  beach: [
    'Aaram se aankhein band kar lo. Socho tum shaam ke samay ek khule, shaant samundar kinare akela baithe ho.',
    'Narm gili ret par baithe ho, aur door aasmaan mein suraj dhalne ki halki narangi roshni samundar par chamak rahi hai.',
    'Samundar ki lehrein dheere dheere kinare par aati hain, tumhare pairon ko chhooti hain, aur saara stress lekar waapas samundar mein chali jaati hain.',
    'Thandi samundari hawa chal rahi hai. Yahan na koi phone hai, na koi deadline, na koi shor — sirf lehron ka ek laya.',
    'Har aane jaane wali lehar ke saath tumhara dimaag aur zyada halka aur shant hota ja raha hai.',
    'Samundar ki tarah gehra sukoon apne andar mehsoos karo. Bilkul tension-free, azaad aur khush.',
  ],
};

const ENV_META: Record<
  MeditationEnv,
  { label: string; subtitle: string; gradient: string; icon: React.ReactNode }
> = {
  forest: {
    label: 'Forest',
    subtitle: 'Natural woodland brook, raindrops & birds',
    gradient: 'from-neutral-900 via-neutral-950 to-black',
    icon: <Trees className="w-4 h-4" />,
  },
  mountain: {
    label: 'Mountain',
    subtitle: 'Natural alpine wind, pine & meltwater',
    gradient: 'from-zinc-900 via-neutral-950 to-black',
    icon: <Mountain className="w-4 h-4" />,
  },
  beach: {
    label: 'Beach',
    subtitle: 'Natural ocean waves, sea foam & breeze',
    gradient: 'from-stone-900 via-neutral-950 to-black',
    icon: <Waves className="w-4 h-4" />,
  },
};

type EyeCamStatus = 'off' | 'connecting' | 'closed' | 'open' | 'no_face' | 'unavailable';

export const MeditationModeModal: React.FC<MeditationModeModalProps> = ({
  isOpen,
  env,
  onChangeEnv,
  active,
  onActiveChange,
  onClose,
}) => {
  const [secondsLeft, setSecondsLeft] = useState<number>(TOTAL_MEDITATION_SECONDS);
  const [storyIndex, setStoryIndex] = useState<number>(0);
  const [eyesAlertToast, setEyesAlertToast] = useState<string | null>(null);
  const [eyeStatus, setEyeStatus] = useState<EyeCamStatus>('off');
  const [meditationMuted, setMeditationMuted] = useState<boolean>(() => {
    const m = getMuteState();
    return Boolean(m.globalMuted || m.sectionMutes.meditation);
  });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openConsecutiveRef = useRef<number>(0);
  const lastEyeRemindAtRef = useRef<number>(0);
  const justFinishedRef = useRef<boolean>(false);
  const lastSpokenKeyRef = useRef<string>('');

  const activeRef = useRef(active);
  activeRef.current = active;
  const mutedRef = useRef(meditationMuted);
  mutedRef.current = meditationMuted;
  const envRef = useRef(env);
  envRef.current = env;
  const storyIndexRef = useRef(storyIndex);
  storyIndexRef.current = storyIndex;

  useEffect(() => {
    return subscribeMutes((m) => {
      const nextMuted = Boolean(m.globalMuted || m.sectionMutes.meditation);
      setMeditationMuted(nextMuted);
      meditationAudio.setMuted(nextMuted);
    });
  }, []);

  const stopAllMeditation = (preserveCompletionSpeech = false) => {
    meditationAudio.stop();
    if (!preserveCompletionSpeech) {
      voiceController.stop();
    }
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    detachVideoElement(videoRef.current);
    if (streamRef.current) {
      releaseCameraStream(streamRef.current);
      streamRef.current = null;
    }
    openConsecutiveRef.current = 0;
    lastSpokenKeyRef.current = '';
    setEyeStatus('off');
  };

  // Speak story line helper avoiding duplicate triggers on re-render
  const speakStorySegment = (targetEnv: MeditationEnv, idx: number, force = false) => {
    if (!activeRef.current || mutedRef.current) return;
    const scripts = STORY_SEGMENTS[targetEnv];
    const normalizedIdx = idx % scripts.length;
    const key = `${targetEnv}:${normalizedIdx}`;
    if (!force && lastSpokenKeyRef.current === key) return;
    lastSpokenKeyRef.current = key;

    const line = scripts[normalizedIdx];
    if (line) {
      voiceController.speak(line, { section: 'meditation', style: 'meditation' });
    }
  };

  // Sync OLED eye state + ambient soundscape on open/active/env
  useEffect(() => {
    if (!isOpen) {
      justFinishedRef.current = false;
      stopAllMeditation(false);
      return;
    }

    void pushOledEyeState('meditate', 0, 0);

    if (active) {
      justFinishedRef.current = false;
      meditationAudio.unlock();
      voiceController.unlock();
      meditationAudio.start(env, mutedRef.current);
      speakStorySegment(env, storyIndexRef.current, false);
    } else {
      const preserve = justFinishedRef.current;
      justFinishedRef.current = false;
      meditationAudio.stop();
      if (!preserve) {
        voiceController.stop();
        lastSpokenKeyRef.current = '';
      }
    }
  }, [isOpen, active, env]);

  // Pure 1-second countdown interval (no side-effects inside state updater)
  useEffect(() => {
    if (!isOpen || !active) return;

    const tick = setInterval(() => {
      setSecondsLeft((prev) => Math.max(0, prev - 1));
    }, 1000);

    return () => clearInterval(tick);
  }, [isOpen, active]);

  // Handle story progression & clean 5-min session completion outside state updater
  useEffect(() => {
    if (!isOpen || !active) return;

    if (secondsLeft === 0) {
      justFinishedRef.current = true;
      meditationAudio.stop();
      onActiveChange(false);
      setSecondsLeft(TOTAL_MEDITATION_SECONDS);
      setStoryIndex(0);
      lastSpokenKeyRef.current = '';
      if (!mutedRef.current) {
        voiceController.speak(
          'Bahut badhiya. Paanch minute poore hue. Ab dheere se muskurate hue apni aankhein khol sakte ho.',
          { section: 'meditation', style: 'meditation' }
        );
      }
      return;
    }

    const elapsed = TOTAL_MEDITATION_SECONDS - secondsLeft;
    if (elapsed > 0 && elapsed % SEGMENT_INTERVAL_SECONDS === 0) {
      const nextIdx = Math.floor(elapsed / SEGMENT_INTERVAL_SECONDS) % STORY_SEGMENTS[env].length;
      if (nextIdx !== storyIndex) {
        setStoryIndex(nextIdx);
        speakStorySegment(env, nextIdx, false);
      }
    }
  }, [isOpen, active, secondsLeft, env, storyIndex, onActiveChange]);

  // Background user camera Eye-Open Monitor while meditating (visible 1x1 live video avoids iOS/Chrome black-frame throttle)
  useEffect(() => {
    if (!isOpen || !active) {
      detachVideoElement(videoRef.current);
      if (streamRef.current) {
        releaseCameraStream(streamRef.current);
        streamRef.current = null;
      }
      setEyeStatus('off');
      return;
    }

    let cancelled = false;
    let busy = false;
    let checkTimer: ReturnType<typeof setInterval> | null = null;
    const canvas = document.createElement('canvas');
    canvas.width = 280;
    canvas.height = 210;
    const ctx = canvas.getContext('2d');

    const initEyeCam = async (attempt = 0) => {
      setEyeStatus('connecting');
      try {
        const stream = await acquireCameraStream({
          facingMode: 'user',
          width: 320,
          height: 240,
          priority: 'foreground',
        });
        if (cancelled) {
          releaseCameraStream(stream);
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          attachStreamToVideo(videoRef.current, stream, {
            onTrackEnded: () => {
              if (!cancelled) setEyeStatus('unavailable');
            },
          });
        }

        const runEyeCheck = async () => {
          if (cancelled || !activeRef.current || busy) return;
          const vid = videoRef.current;
          if (!vid || !ctx || vid.readyState < 2 || vid.videoWidth === 0) return;

          busy = true;
          try {
            ctx.drawImage(vid, 0, 0, 280, 210);
            const imageBase64 = canvas.toDataURL('image/jpeg', 0.65);

            const resp = await fetch('/api/sentinel/meditation-eye-check', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ imageBase64 }),
            });
            if (!resp.ok || cancelled) return;
            const data = await resp.json();

            if (!data?.faceDetected) {
              setEyeStatus('no_face');
              openConsecutiveRef.current = 0;
              return;
            }

            if (data.eyesOpen) {
              setEyeStatus('open');
              openConsecutiveRef.current += 1;
              const now = Date.now();
              if (
                openConsecutiveRef.current >= 2 &&
                now - lastEyeRemindAtRef.current > 14000
              ) {
                lastEyeRemindAtRef.current = now;
                openConsecutiveRef.current = 0;
                const reminderMsg =
                  'Dheere se aankhein band kar lo... sab theek hai, bas shanti mehsoos karo.';
                setEyesAlertToast(reminderMsg);
                if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
                toastTimerRef.current = setTimeout(() => setEyesAlertToast(null), 4200);

                if (!mutedRef.current && !voiceController.getSpeaking()) {
                  voiceController.speak(reminderMsg, {
                    section: 'meditation',
                    style: 'meditation',
                  });
                }
              }
            } else {
              setEyeStatus('closed');
              openConsecutiveRef.current = 0;
            }
          } catch {
            // Non-fatal check skip
          } finally {
            busy = false;
          }
        };

        checkTimer = setInterval(() => {
          void runEyeCheck();
        }, 2500);
        setTimeout(() => {
          void runEyeCheck();
        }, 900);
      } catch (err) {
        if (cancelled) return;
        const errName = (err as { name?: string })?.name || '';
        if (attempt === 0 && (errName === 'NotReadableError' || errName === 'TrackStartError')) {
          setTimeout(() => {
            if (!cancelled) void initEyeCam(1);
          }, 650);
          return;
        }
        setEyeStatus('unavailable');
      }
    };

    void initEyeCam(0);

    return () => {
      cancelled = true;
      if (checkTimer) clearInterval(checkTimer);
      detachVideoElement(videoRef.current);
      if (streamRef.current) {
        releaseCameraStream(streamRef.current);
        streamRef.current = null;
      }
    };
  }, [isOpen, active]);

  const handleReset = () => {
    voiceController.unlock();
    meditationAudio.unlock();
    setSecondsLeft(TOTAL_MEDITATION_SECONDS);
    setStoryIndex(0);
    lastSpokenKeyRef.current = '';
    if (active) {
      speakStorySegment(env, 0, true);
    }
  };

  const resetRef = useRef(handleReset);
  resetRef.current = handleReset;

  useEffect(() => {
    if (!isOpen) return;
    const handleCmd = (cmd: { action?: string; ts?: number } | null) => {
      if (cmd?.action === 'MEDITATE_RESET') {
        resetRef.current();
      }
    };
    const pending = (window as unknown as { __solPendingCmd?: { action?: string; ts?: number } }).__solPendingCmd;
    if (pending && typeof pending.ts === 'number' && Date.now() - pending.ts < 1500) {
      handleCmd(pending);
    }
    const onCustom = (e: Event) => handleCmd((e as CustomEvent).detail);
    window.addEventListener('sol-chest-command', onCustom);
    return () => window.removeEventListener('sol-chest-command', onCustom);
  }, [isOpen]);

  if (!isOpen) return null;

  const safeEnv: MeditationEnv = env in ENV_META ? env : 'forest';
  const meta = ENV_META[safeEnv];
  const mins = Math.floor(secondsLeft / 60);
  const secs = secondsLeft % 60;
  const scripts = STORY_SEGMENTS[safeEnv];
  const currentStory = scripts[storyIndex % scripts.length];

  const handleClose = () => {
    justFinishedRef.current = false;
    stopAllMeditation(false);
    void pushOledEyeState('idle', 0, 0);
    onActiveChange(false);
    onClose();
  };

  const handleTogglePlayPause = () => {
    voiceController.unlock();
    meditationAudio.unlock();
    if (!active) {
      prewarmCameraFromClick('user', true);
      lastSpokenKeyRef.current = '';
    }
    onActiveChange(!active);
  };

  const handleEnvSwitch = (nextEnv: MeditationEnv) => {
    voiceController.unlock();
    meditationAudio.unlock();
    if (nextEnv === env) return;
    setSecondsLeft(TOTAL_MEDITATION_SECONDS);
    setStoryIndex(0);
    lastSpokenKeyRef.current = '';
    onChangeEnv(nextEnv);
  };

  const handleToggleMute = () => {
    voiceController.unlock();
    meditationAudio.unlock();
    const nextMuted = !meditationMuted;
    setSectionMuted('meditation', nextMuted);
    meditationAudio.setMuted(nextMuted);
    if (!nextMuted && active && !voiceController.getSpeaking()) {
      setTimeout(() => {
        if (activeRef.current && !mutedRef.current) {
          speakStorySegment(envRef.current, storyIndex, true);
        }
      }, 120);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/95 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 safe-left safe-right safe-top safe-bottom font-sans">
      <div
        className={`relative w-full max-w-[900px] h-[94vh] max-h-[430px] rounded-[28px] border border-white/15 bg-gradient-to-br ${meta.gradient} p-3 sm:p-5 flex flex-col justify-between overflow-hidden shadow-2xl transition-all duration-500`}
      >
        {/* Offscreen-but-rendered 1x1 video element so iOS/Chrome decode frames cleanly */}
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className="w-px h-px opacity-0 pointer-events-none absolute -z-10"
        />

        {/* Header */}
        <div className="relative z-10 flex items-center justify-between gap-2 pb-2 border-b border-white/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="px-2.5 py-1 rounded-xl border border-neutral-700 bg-neutral-900 text-white text-xs font-medium flex items-center gap-1.5 shrink-0">
              {meta.icon}
              <span>Meditation • {meta.label}</span>
            </span>
            <span className="text-sm font-mono tabular-nums font-bold text-white shrink-0">
              {String(mins).padStart(2, '0')}:{String(secs).padStart(2, '0')}
            </span>
            {active && eyeStatus !== 'off' && (
              <span
                className={`hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] font-mono ${
                  eyeStatus === 'closed'
                    ? 'bg-neutral-900 border-white/25 text-neutral-200'
                    : eyeStatus === 'open'
                    ? 'bg-amber-950/70 border-amber-500/50 text-amber-200'
                    : 'bg-neutral-950 border-neutral-800 text-neutral-400'
                }`}
              >
                {eyeStatus === 'closed' ? (
                  <EyeOff className="w-3 h-3" />
                ) : (
                  <Eye className="w-3 h-3" />
                )}
                <span>
                  {eyeStatus === 'closed'
                    ? 'Eyes Closed'
                    : eyeStatus === 'open'
                    ? 'Eyes Open — Close softly'
                    : eyeStatus === 'connecting'
                    ? 'Starting Eye Cam'
                    : eyeStatus === 'unavailable'
                    ? 'Audio Only'
                    : 'Scanning Face'}
                </span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handleToggleMute}
              className={`min-h-[38px] px-3 py-1.5 rounded-xl border text-xs font-medium flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                meditationMuted
                  ? 'bg-red-950/70 border-red-700/60 text-red-200'
                  : 'bg-neutral-900 hover:bg-neutral-800 border-white/15 text-white'
              }`}
              title={meditationMuted ? 'Unmute Meditation Audio' : 'Mute Meditation Audio'}
            >
              {meditationMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              <span>{meditationMuted ? 'Muted' : 'Sound'}</span>
            </button>

            <button
              onClick={handleClose}
              className="w-9 h-9 rounded-full bg-neutral-900 hover:bg-neutral-800 border border-white/15 text-neutral-300 hover:text-white flex items-center justify-center cursor-pointer"
              title="Exit Meditation"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Center Peaceful Stage */}
        <div className="relative z-10 flex-1 grid grid-cols-12 gap-3 py-2 min-h-0 items-center">
          {/* Left: Environment Cards */}
          <div className="col-span-4 flex flex-col gap-2">
            {(['forest', 'mountain', 'beach'] as MeditationEnv[]).map((item) => {
              const itemMeta = ENV_META[item];
              const selected = env === item;
              return (
                <button
                  key={item}
                  onClick={() => handleEnvSwitch(item)}
                  className={`p-2.5 rounded-2xl border text-left transition-all cursor-pointer flex items-center gap-2.5 ${
                    selected
                      ? 'bg-white text-black border-white shadow-lg'
                      : 'bg-black/60 hover:bg-neutral-900 text-white border-white/10'
                  }`}
                >
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      selected ? 'bg-black text-white' : 'bg-neutral-900 text-white'
                    }`}
                  >
                    {itemMeta.icon}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold">{itemMeta.label}</div>
                    <p className={`text-[10px] truncate ${selected ? 'text-neutral-700' : 'text-neutral-400'}`}>
                      {itemMeta.subtitle}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right: Calm SOL Orb + Guided Story + Controls */}
          <div className="col-span-8 flex flex-col items-center justify-between h-full py-1.5 px-3 bg-black/55 rounded-2xl border border-white/10">
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center max-w-md min-h-0">
              <SolStatusVisual mood={active ? 'meditate' : 'sleepy'} size="sm" label={active ? 'BREATHE' : 'CALM'} />

              {eyesAlertToast ? (
                <div className="px-3.5 py-1.5 rounded-xl bg-neutral-900 border border-white/25 text-xs text-white flex items-center gap-2">
                  <EyeOff className="w-3.5 h-3.5 text-neutral-300 shrink-0" />
                  <span>{eyesAlertToast}</span>
                </div>
              ) : (
                <p className="text-xs sm:text-sm text-neutral-100 leading-relaxed font-normal px-2">
                  &ldquo;{currentStory}&rdquo;
                </p>
              )}

              {/* Subtle 6-part story chapter indicator */}
              <div className="flex items-center gap-1.5 pt-0.5">
                {scripts.map((_, idx) => (
                  <button
                    key={idx}
                    onClick={() => {
                      voiceController.unlock();
                      meditationAudio.unlock();
                      setStoryIndex(idx);
                      if (active) speakStorySegment(env, idx, true);
                    }}
                    className={`h-1.5 rounded-full transition-all cursor-pointer ${
                      idx === storyIndex % scripts.length
                        ? 'w-5 bg-white'
                        : 'w-1.5 bg-neutral-700 hover:bg-neutral-500'
                    }`}
                    title={`Story part ${idx + 1}`}
                  />
                ))}
              </div>
            </div>

            <div className="w-full flex items-center justify-center gap-2.5 pt-2 border-t border-white/10">
              <button
                data-camera-trigger="true"
                onClick={handleTogglePlayPause}
                className={`min-h-[42px] px-5 py-2 rounded-xl font-semibold text-xs flex items-center gap-2 cursor-pointer transition-all whitespace-nowrap ${
                  active
                    ? 'bg-neutral-200 text-black hover:bg-white'
                    : 'bg-white text-black hover:bg-neutral-200'
                }`}
              >
                {active ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current" />}
                <span>{active ? 'Pause Session' : 'Start 5-Min Peace'}</span>
              </button>

              <button
                onClick={handleReset}
                className="min-h-[42px] px-3.5 py-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-white/15 text-xs text-neutral-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            </div>
          </div>
        </div>

        <div className="relative z-10 text-center text-[10px] font-mono text-neutral-400">
          {active
            ? 'Ambient soundscape & calm Hindi story active • Camera softly reminds if eyes open'
            : 'Choose Forest, Mountain, or Beach and relax for 5 stress-free minutes'}
        </div>
      </div>
    </div>
  );
};
