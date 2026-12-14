import React, { useState, useEffect, useRef } from 'react';
import { X, Mic, MicOff, Camera, Volume2, VolumeX, Radio, Sparkles } from 'lucide-react';
import { SolStatusVisual, SolVisualGesture } from './SolStatusVisual';
import { EyeMood, SolAction, TaskItem, UpcomingTask } from '../types';
import { voiceController, speechRecognizer, smartAudioRecorder, getMuteState, setSectionMuted, subscribeMutes } from '../utils/speech';
import { parseQuickVoiceCommand } from '../utils/commandParser';
import { streamSolChat } from '../utils/streamChat';
import { prewarmCameraFromClick } from '../utils/cameraManager';

interface AssistantModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAction: (action: SolAction, feedbackMsg?: string) => void;
  onOpenCamera: () => void;
  tasks: TaskItem[];
  reminder: string;
  upcomingTask: UpcomingTask;
  selectedModel: string;
  externalReply?: { text: string; id: number } | null;
}

type VoiceEngineMode = 'handsfree' | 'ai-mic';

export const AssistantModal: React.FC<AssistantModalProps> = ({
  isOpen,
  onClose,
  onAction,
  onOpenCamera,
  tasks,
  reminder,
  upcomingTask,
  selectedModel,
  externalReply = null,
}) => {
  const [inputText, setInputText] = useState('');
  const [liveHearing, setLiveHearing] = useState('');
  const [speechBubbleText, setSpeechBubbleText] = useState('Haan Pranav, bol!');
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [voiceMode, setVoiceMode] = useState<VoiceEngineMode>(() =>
    speechRecognizer.isSupported() ? 'handsfree' : 'ai-mic'
  );
  const [eyeMood, setEyeMood] = useState<EyeMood>('happy');
  const [gesture, setGesture] = useState<SolVisualGesture>('wave');
  const [speechMuted, setSpeechMuted] = useState<boolean>(() => {
    const m = getMuteState();
    return Boolean(m.globalMuted || m.sectionMutes.assistant);
  });
  const [isThinking, setIsThinking] = useState(false);
  const [liveAudioLevel, setLiveAudioLevel] = useState<number>(0);
  const [waveformBars, setWaveformBars] = useState<number[]>([10, 18, 28, 38, 48, 38, 28, 18, 10]);

  const bubbleRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<Array<{ role: 'user' | 'assistant'; text: string }>>([]);
  const lastExternalIdRef = useRef<number | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const voiceModeRef = useRef<VoiceEngineMode>(voiceMode);
  voiceModeRef.current = voiceMode;
  const isOpenRef = useRef<boolean>(isOpen);
  isOpenRef.current = isOpen;
  const speechMutedRef = useRef<boolean>(speechMuted);
  speechMutedRef.current = speechMuted;

  useEffect(() => {
    return subscribeMutes((m) => {
      setSpeechMuted(Boolean(m.globalMuted || m.sectionMutes.assistant));
    });
  }, []);

  // Pre-warm speech voices early so first response has zero synthesis delay
  useEffect(() => {
    voiceController.prefetch();
  }, []);

  // Auto-scroll speech bubble as streamed text arrives
  useEffect(() => {
    if (bubbleRef.current) {
      bubbleRef.current.scrollTop = bubbleRef.current.scrollHeight;
    }
  }, [speechBubbleText]);

  // Sync camera/external vision replies into speech bubble
  useEffect(() => {
    if (externalReply && externalReply.id !== lastExternalIdRef.current) {
      lastExternalIdRef.current = externalReply.id;
      setSpeechBubbleText(externalReply.text);
      setGesture('wave');
      setEyeMood('happy');
      if (isOpen && !speechMuted) {
        voiceController.speak(externalReply.text, { section: 'assistant' });
      }
    }
  }, [externalReply, isOpen, speechMuted]);

  // Smooth auto-resume listening loop whenever SOL finishes speaking
  useEffect(() => {
    voiceController.setSpeakingListener((speaking) => {
      setIsSpeaking(speaking);
      if (speaking) {
        setEyeMood('happy');
        setGesture('wave');
      } else {
        setEyeMood('happy');
        setGesture('idle');
        if (isOpenRef.current) {
          setTimeout(() => {
            if (!isOpenRef.current || voiceController.getSpeaking()) return;
            if (voiceModeRef.current === 'handsfree') {
              speechRecognizer.start(true);
            }
          }, 60);
        }
      }
    });
  }, [isOpen]);

  // Smooth 60fps reactive waveform
  useEffect(() => {
    if (isSpeaking || isListening || isThinking) {
      const interval = setInterval(() => {
        setWaveformBars(
          Array.from({ length: 11 }, (_, i) => {
            const centerBoost = 1 - Math.abs(i - 5) / 6;
            if (isListening && voiceMode === 'ai-mic') {
              const dynamicAmp = Math.max(8, Math.round(liveAudioLevel * 42 * (0.65 + centerBoost * 0.55)));
              const jitter = Math.sin(Date.now() / 90 + i * 0.9) * 4;
              return Math.max(6, Math.min(50, Math.round(dynamicAmp + jitter)));
            }
            const base = 8;
            const variance = isSpeaking ? 32 : isListening ? 20 : 12;
            return base + Math.floor(Math.sin(Date.now() / 110 + i * 0.7) * variance + variance * 0.5);
          })
        );
      }, 45);
      return () => clearInterval(interval);
    } else {
      setWaveformBars([8, 12, 18, 28, 38, 28, 18, 12, 8]);
    }
    return;
  }, [isSpeaking, isListening, isThinking, liveAudioLevel, voiceMode]);

  // Immediate smooth voice startup + auto-recovery
  useEffect(() => {
    if (!isOpen) {
      activeAbortRef.current?.abort();
      speechRecognizer.stop();
      smartAudioRecorder.cancel();
      voiceController.stop();
      setIsListening(false);
      setLiveHearing('');
      return;
    }

    voiceController.unlock();
    speechRecognizer.setWakeWordActive(false);

    speechRecognizer.setCallbacks(
      (transcript, isFinal) => {
        const clean = transcript.trim();
        if (!clean) return;
        if (isFinal) {
          setLiveHearing('');
          void processTextCommand(clean);
        } else {
          setLiveHearing(clean);
        }
      },
      (err) => {
        if (err === 'not-allowed' || err === 'service-not-allowed' || err === 'network' || err === 'unsupported') {
          setVoiceMode('ai-mic');
          setIsListening(false);
          void startAiAudioCapture();
        }
      },
      (listening) => {
        if (voiceModeRef.current === 'handsfree') {
          setIsListening(listening);
        }
      }
    );

    const hasFreshVisionReply = externalReply && externalReply.id === lastExternalIdRef.current;
    if (!hasFreshVisionReply) {
      setSpeechBubbleText('Haan boliye, main sun raha hoon.');
      setGesture('wave');
      if (!speechMuted) {
        voiceController.speak('Haan boliye, main sun raha hoon.', {
          section: 'assistant',
          onEnd: () => {
            if (isOpenRef.current) {
              if (voiceModeRef.current === 'handsfree' && speechRecognizer.isSupported()) {
                speechRecognizer.start(true);
              } else {
                void startAiAudioCapture();
              }
            }
          },
        });
      } else {
        if (voiceModeRef.current === 'handsfree' && speechRecognizer.isSupported()) {
          speechRecognizer.start(true);
        } else {
          void startAiAudioCapture();
        }
      }
    }

    return () => {
      activeAbortRef.current?.abort();
      speechRecognizer.stop();
      smartAudioRecorder.cancel();
      voiceController.stop();
      setIsListening(false);
    };
  }, [isOpen]);

  // Universal AI Voice Recorder (auto-silence fast fallback)
  const startAiAudioCapture = async () => {
    voiceController.stop();
    voiceController.unlock();
    speechRecognizer.stop();

    setEyeMood('curious');
    setLiveHearing('Sun raha hoon...');

    const started = await smartAudioRecorder.start({
      autoStopOnSilence: true,
      onLevel: (lvl) => setLiveAudioLevel(lvl),
      onError: () => {
        setIsListening(false);
        setIsThinking(false);
        setLiveHearing('');
        setEyeMood('happy');
      },
      onComplete: async (audioBase64, mimeType) => {
        setIsListening(false);
        setIsThinking(true);
        setLiveHearing('');
        setEyeMood('curious');
        setGesture('idle');

        try {
          const resp = await fetch('/api/voice-command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              audioBase64,
              mimeType,
              history: historyRef.current,
              model: selectedModel,
              currentTasks: tasks.map((t) => t.title),
              currentReminder: reminder,
              currentUpcoming: upcomingTask,
            }),
          });

          const data = await resp.json();
          setIsThinking(false);

          const heard = data.transcript?.trim();
          if (heard) {
            const localMatch = parseQuickVoiceCommand(heard);
            if (localMatch.isCloseCommand) {
              const bye = localMatch.replyText || 'Band kar raha hoon.';
              setSpeechBubbleText(bye);
              if (!speechMutedRef.current) {
                voiceController.speak(bye, () => onClose());
              } else {
                onClose();
              }
              return;
            }
            if (!data.action && localMatch.isCameraRequest) {
              onOpenCamera();
            } else if (!data.action && localMatch.action) {
              onAction(localMatch.action, localMatch.replyText);
            }
          }

          if (data.action) {
            if (data.action.type === 'OPEN_CAMERA') {
              onOpenCamera();
            } else {
              onAction(data.action, data.text);
            }
          }

          const reply = data.text || 'Ho gaya!';
          setSpeechBubbleText(reply);
          setEyeMood('happy');
          setGesture('wave');

          if (!data.error) {
            historyRef.current = [
              ...historyRef.current.slice(-4),
              { role: 'user', text: heard || '(voice)' },
              { role: 'assistant', text: reply },
            ];
          }

          if (!speechMutedRef.current && !data.action?.silent) {
            voiceController.speak(reply, {
              section: 'assistant',
              onEnd: () => {
                if (isOpenRef.current && voiceModeRef.current === 'ai-mic' && data.action?.type !== 'OPEN_GAME_MENU') {
                  setTimeout(() => void startAiAudioCapture(), 80);
                }
              },
            });
          } else if (isOpenRef.current && voiceModeRef.current === 'ai-mic' && data.action?.type !== 'OPEN_GAME_MENU') {
            setTimeout(() => void startAiAudioCapture(), 80);
          }
        } catch {
          setIsThinking(false);
          setEyeMood('happy');
          const errText = 'Network issue. Firse boliye.';
          setSpeechBubbleText(errText);
          if (!speechMutedRef.current) voiceController.speak(errText, { section: 'assistant' });
        }
      },
    });

    setIsListening(started);
  };

  const toggleListening = () => {
    voiceController.unlock();

    if (voiceMode === 'ai-mic') {
      if (isListening || smartAudioRecorder.getIsRecording()) {
        smartAudioRecorder.stop();
        setIsListening(false);
      } else {
        void startAiAudioCapture();
      }
      return;
    }

    if (isListening) {
      speechRecognizer.stop();
      setIsListening(false);
    } else {
      voiceController.stop();
      speechRecognizer.start(true);
    }
  };

  const toggleVoiceMode = () => {
    speechRecognizer.stop();
    smartAudioRecorder.cancel();
    setIsListening(false);
    setLiveHearing('');

    if (voiceMode === 'ai-mic') {
      if (!speechRecognizer.isSupported()) {
        setSpeechBubbleText('Using AI Voice Mic — speak anytime!');
        return;
      }
      setVoiceMode('handsfree');
      speechRecognizer.start(true);
    } else {
      setVoiceMode('ai-mic');
      void startAiAudioCapture();
    }
  };

  const processTextCommand = async (userInput: string) => {
    if (!userInput.trim()) return;

    speechRecognizer.pause();

    // 1. INSTANT LOCAL PARSER (<10ms)
    const localResult = parseQuickVoiceCommand(userInput);

    if (localResult.isLocalMatch) {
      if (localResult.isCloseCommand) {
        const reply = localResult.replyText || 'Band kar raha hoon.';
        setSpeechBubbleText(reply);
        if (!speechMutedRef.current) {
          voiceController.speak(reply, () => onClose());
        } else {
          onClose();
        }
        return;
      }

      if (localResult.isHiddenJoke && localResult.replyText) {
        setEyeMood('wink');
        setGesture('wink');
        setSpeechBubbleText(localResult.replyText);
        if (!speechMutedRef.current) voiceController.speak(localResult.replyText);
        return;
      }

      if (localResult.isCameraRequest) {
        const reply = localResult.replyText || 'Camera khol raha hoon!';
        setSpeechBubbleText(reply);
        if (!speechMutedRef.current) voiceController.speak(reply);
        onOpenCamera();
        return;
      }

      if (localResult.action) {
        if (localResult.action.type === 'STOP_SPEAKING') {
          voiceController.stop();
          setSpeechBubbleText('Theek hai, shant hoon.');
          speechRecognizer.resume();
          return;
        }
        onAction(localResult.action, localResult.replyText);
        setEyeMood('happy');
        setGesture('wink');
        const reply = localResult.replyText || 'Done.';
        setSpeechBubbleText(reply);
        historyRef.current = [
          ...historyRef.current.slice(-4),
          { role: 'user', text: userInput },
          { role: 'assistant', text: reply },
        ];
        if (!localResult.silent && !speechMutedRef.current && localResult.replyText) {
          voiceController.speak(localResult.replyText, { section: 'assistant' });
        }
        return;
      }
    }

    // 2. REAL-TIME SSE STREAMING
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    setIsThinking(true);
    setEyeMood('curious');
    setGesture('idle');

    let firstTokenSeen = false;
    const result = await streamSolChat({
      message: userInput,
      history: historyRef.current,
      model: selectedModel,
      currentTasks: tasks.map((t) => t.title),
      currentReminder: reminder,
      currentUpcoming: upcomingTask,
      speakLive: !speechMutedRef.current,
      section: 'assistant',
      signal: controller.signal,
      onTextUpdate: (partialText) => {
        if (!firstTokenSeen) {
          firstTokenSeen = true;
          setIsThinking(false);
          setEyeMood('happy');
          setGesture('wave');
        }
        setSpeechBubbleText(partialText);
      },
      onAction: (action, text) => {
        if (action.type === 'OPEN_CAMERA') {
          onOpenCamera();
        } else {
          onAction(action, text);
        }
      },
    });

    setIsThinking(false);
    setEyeMood('happy');
    if (result.text && !result.error) {
      setSpeechBubbleText(result.text);
      historyRef.current = [
        ...historyRef.current.slice(-4),
        { role: 'user', text: userInput },
        { role: 'assistant', text: result.text },
      ];
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim()) return;
    const text = inputText;
    setInputText('');
    void processTextCommand(text);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/88 backdrop-blur-md flex items-center justify-center p-3 animate-fade-in safe-left safe-right safe-top safe-bottom font-sans">
      <div className="relative w-full max-w-[840px] h-[92vh] max-h-[385px] bg-black rounded-[32px] border border-neutral-800 glow-silver p-3 sm:p-5 flex flex-col justify-between overflow-hidden shadow-2xl">
        {/* Top-Right Close (X) Button */}
        <button
          onClick={onClose}
          className="absolute top-4 right-5 z-30 w-8 h-8 rounded-full bg-neutral-900 border border-neutral-700 text-neutral-300 hover:text-white hover:bg-neutral-800 flex items-center justify-center transition-all active:scale-90 glow-silver cursor-pointer"
          title="Close SOL"
        >
          <X className="w-4 h-4 stroke-[2.5]" />
        </button>

        {/* Top Toolbar: Minimal Status & Mute */}
        <div className="flex items-center gap-2 z-20 pl-2">
          <button
            onClick={() => {
              const newMuted = !speechMuted;
              setSectionMuted('assistant', newMuted);
            }}
            className="min-h-[36px] px-2.5 py-1 rounded-full text-neutral-300 hover:text-white hover:bg-neutral-900 border border-neutral-800 transition-all cursor-pointer flex items-center gap-1.5 text-[11px] font-medium"
            title={speechMuted ? 'Unmute Assistant Voice' : 'Mute Assistant Voice'}
          >
            {speechMuted ? <VolumeX className="w-3.5 h-3.5 text-red-400" /> : <Volume2 className="w-3.5 h-3.5 text-neutral-300" />}
            <span>{speechMuted ? 'Muted' : 'Voice'}</span>
          </button>

          <button
            onClick={toggleVoiceMode}
            className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono border transition-all flex items-center gap-1.5 cursor-pointer ${
              voiceMode === 'handsfree'
                ? 'bg-emerald-950/60 text-emerald-300 border-emerald-700'
                : 'bg-neutral-900 text-white border-neutral-700'
            }`}
            title="Switch between Instant Hands-Free and AI Voice Mic"
          >
            {voiceMode === 'handsfree' ? (
              <>
                <Radio className={`w-3 h-3 ${isListening ? 'animate-ping text-emerald-400' : ''}`} />
                <span>{isListening ? 'Listening Live' : isThinking ? 'Streaming…' : 'Hands-Free'}</span>
              </>
            ) : (
              <>
                <Sparkles className={`w-3 h-3 ${isListening ? 'animate-spin text-emerald-400' : 'text-white'}`} />
                <span>{isListening ? 'Listening…' : isThinking ? 'Streaming…' : 'AI Voice'}</span>
              </>
            )}
          </button>
        </div>

        {/* Center Grid: Left = SOL Robot, Right = Snappy Streaming Speech Bubble & Waveform */}
        <div className="flex-1 grid grid-cols-12 gap-3 items-center min-h-0 px-2 sm:px-4">
          <div className="col-span-5 flex items-center justify-center -mt-2">
            <SolStatusVisual
              mood={isThinking ? 'curious' : isSpeaking ? 'happy' : eyeMood}
              gesture={gesture}
              glowColor="silver"
              isSpeaking={isSpeaking}
              isListening={isListening}
              isThinking={isThinking}
              size="lg"
              onClick={() => {
                setGesture('wink');
                setEyeMood('wink');
                setTimeout(() => {
                  setGesture('wave');
                  setEyeMood('happy');
                }, 1400);
              }}
            />
          </div>

          <div className="col-span-7 flex flex-col justify-center space-y-2.5">
            <div
              ref={bubbleRef}
              className="relative p-3.5 sm:p-4 rounded-2xl bg-neutral-900/95 border border-neutral-700 shadow-xl max-w-md max-h-[155px] overflow-y-auto glow-silver transition-all duration-150"
            >
              <div className="absolute -left-2.5 top-1/2 -translate-y-1/2 w-0 h-0 border-t-[8px] border-t-transparent border-b-[8px] border-b-transparent border-r-[10px] border-r-neutral-900" />
              <div className="absolute -left-3 top-1/2 -translate-y-1/2 w-0 h-0 border-t-[9px] border-t-transparent border-b-[9px] border-b-transparent border-r-[11px] border-r-neutral-700 -z-10" />

              <p className="text-xs sm:text-sm font-semibold text-white leading-snug tracking-wide whitespace-pre-line select-text">
                {isThinking ? 'Soch raha hoon…' : speechBubbleText}
              </p>

              {liveHearing && (
                <p className="mt-1.5 text-[11px] font-mono text-emerald-300/90 italic truncate">
                  &ldquo;{liveHearing}&rdquo;
                </p>
              )}
            </div>

            {/* Glowing Silver Waveform Bar */}
            <div className="flex items-center justify-center gap-1.5 h-8 py-0.5">
              {waveformBars.map((height, idx) => (
                <div
                  key={idx}
                  className="w-1.5 rounded-full bg-white glow-silver transition-all duration-75"
                  style={{ height: `${height}px` }}
                />
              ))}
            </div>

            {/* Compact Input Row */}
            <form onSubmit={handleManualSubmit} className="flex items-center gap-1.5 w-full max-w-md pt-0.5">
              <button
                type="button"
                onClick={toggleListening}
                className={`px-3 py-1.5 rounded-xl border transition-all active:scale-95 flex items-center gap-1.5 text-xs font-bold cursor-pointer shrink-0 ${
                  isListening
                    ? 'bg-white text-black border-white glow-silver'
                    : 'bg-neutral-900 hover:bg-neutral-800 text-white border-neutral-600'
                }`}
                title={isListening ? 'Listening...' : 'Tap to speak'}
              >
                {isListening ? <Mic className="w-3.5 h-3.5 text-emerald-600 animate-pulse" /> : <MicOff className="w-3.5 h-3.5" />}
                <span>{isListening ? 'Live' : 'Mic'}</span>
              </button>

              <input
                id="sol-assistant-prompt"
                name="assistantPrompt"
                type="text"
                aria-label="Message SOL assistant"
                autoComplete="off"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder="Bol ya type karo..."
                className="flex-1 min-w-0 px-3 py-1.5 rounded-xl bg-neutral-950 border border-neutral-800 focus:border-neutral-500 text-xs text-white placeholder-neutral-500 focus:outline-none transition-all shadow-inner"
              />

              <button
                type="submit"
                disabled={!inputText.trim()}
                className="px-3 py-1.5 rounded-xl bg-white text-black text-xs font-bold hover:bg-neutral-200 active:scale-95 disabled:opacity-40 transition-all glow-silver cursor-pointer"
              >
                Send
              </button>

              <button
                type="button"
                data-camera-trigger="true"
                onClick={() => {
                  prewarmCameraFromClick('environment', true);
                  onOpenCamera();
                }}
                className="p-1.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 text-neutral-300 border border-neutral-700 transition-all active:scale-95 cursor-pointer"
                title="Camera Vision"
              >
                <Camera className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>
        </div>

        <div className="text-center pt-0.5">
          <p className="text-[10px] text-neutral-500 line-clamp-1 font-mono">
            Streaming Live • Say &quot;Band karo&quot; to close, or ask anything directly
          </p>
        </div>
      </div>
    </div>
  );
};
