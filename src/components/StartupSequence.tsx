import React, { useEffect, useRef, useState } from 'react';
import { SolStatusVisual } from './SolStatusVisual';
import { EyeMood } from '../types';
import { voiceController, speechRecognizer } from '../utils/speech';
import { acquireCameraStream, releaseCameraStream, attachStreamToVideo } from '../utils/cameraManager';

interface StartupSequenceProps {
  onComplete: () => void;
}

export const StartupSequence: React.FC<StartupSequenceProps> = ({ onComplete }) => {
  // Stages:
  // 0 = Pure black screen (5s)
  // 1 = Awakening... with eyes opening
  // 2 = SOL — System Initialising... (progress bar 0 - 100%)
  // 3 = Large Robot Face
  // 4 = SOL is looking at you... (winking)
  // 5 = Transitioning to dashboard
  const [stage, setStage] = useState<number>(0);
  const [progress, setProgress] = useState<number>(0);
  const [_blackTimerLeft, setBlackTimerLeft] = useState<number>(5);
  const [eyeMood, setEyeMood] = useState<EyeMood>('sleepy');
  const silentBootAttemptedRef = useRef<boolean>(false);

  // Pre-fetch single mature male voice & allow hands-free voice "Skip" during boot
  useEffect(() => {
    voiceController.prefetch();
    if (!speechRecognizer.isSupported()) return;

    speechRecognizer.setWakeWordActive(false);
    speechRecognizer.setCallbacks((transcript) => {
      const lower = transcript.toLowerCase();
      if (lower.includes('skip') || lower.includes('chalu karo') || lower === 'start') {
        voiceController.unlock();
        speechRecognizer.stop();
        onComplete();
      }
    });
    speechRecognizer.start(true);

    return () => {
      speechRecognizer.stop();
    };
  }, [onComplete]);

  // Skip intro helper
  const handleSkip = () => {
    voiceController.unlock();
    speechRecognizer.stop();
    onComplete();
  };

  // Stage 0: 5-second black screen timer
  useEffect(() => {
    if (stage === 0) {
      const interval = setInterval(() => {
        setBlackTimerLeft((prev) => {
          if (prev <= 1) {
            clearInterval(interval);
            setStage(1);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
      return () => clearInterval(interval);
    }
    return;
  }, [stage]);

  // Silent background face identification against /faces/<PersonName>/ as soon as SOL's eyes open (NO UI elements shown!)
  useEffect(() => {
    if (stage < 1 || silentBootAttemptedRef.current) return;
    silentBootAttemptedRef.current = true;

    let cancelled = false;
    let tempStream: MediaStream | null = null;
    let videoEl: HTMLVideoElement | null = null;

    const cleanupCam = () => {
      if (tempStream) {
        releaseCameraStream(tempStream);
        tempStream = null;
      }
      if (videoEl) {
        videoEl.srcObject = null;
        videoEl = null;
      }
    };

    const runSilentScan = async () => {
      try {
        tempStream = await acquireCameraStream({ facingMode: 'user', width: 320, height: 240 });
        if (cancelled) {
          cleanupCam();
          return;
        }

        videoEl = document.createElement('video');
        attachStreamToVideo(videoEl, tempStream);

        // Give iOS camera auto-exposure ~650ms once eyes open
        await new Promise((r) => setTimeout(r, 650));
        if (cancelled || !videoEl || videoEl.readyState < 2 || videoEl.videoWidth === 0) {
          cleanupCam();
          return;
        }

        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 240;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          cleanupCam();
          return;
        }

        // Up to 2 fast silent checks against laptop /faces/<PersonName>/ folders
        for (let attempt = 0; attempt < 2; attempt++) {
          if (cancelled || !videoEl) break;
          ctx.drawImage(videoEl, 0, 0, 320, 240);
          const imageBase64 = canvas.toDataURL('image/jpeg', 0.72);

          const resp = await fetch('/api/sentinel/silent-identify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageBase64 }),
          });
          const data = await resp.json();

          if (data?.recognized) {
            const matched = data.matchedName || data.ownerName || 'Pranav';
            voiceController.unlock();
            voiceController.speak(`Hello ${matched}, kaise ho?`);
            break;
          }

          if (attempt === 0 && !cancelled) {
            await new Promise((r) => setTimeout(r, 650));
          }
        }
      } catch {
        // Silent fallback if camera unavailable during boot
      } finally {
        cleanupCam();
      }
    };

    void runSilentScan();

    return () => {
      cancelled = true;
      cleanupCam();
    };
  }, [stage]);

  // Stage 1: Awakening (eyes open, "Awakening...")
  useEffect(() => {
    if (stage === 1) {
      setEyeMood('sleepy');
      const t1 = setTimeout(() => {
        setEyeMood('happy');
      }, 1200);

      const t2 = setTimeout(() => {
        setStage(2);
      }, 3200);

      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
      };
    }
    return;
  }, [stage]);

  // Stage 2: System Initialising progress bar
  useEffect(() => {
    if (stage === 2) {
      let currentProgress = 0;
      const interval = setInterval(() => {
        currentProgress += Math.floor(Math.random() * 8) + 4;
        if (currentProgress >= 100) {
          currentProgress = 100;
          setProgress(100);
          clearInterval(interval);
          setTimeout(() => {
            setStage(3);
          }, 600);
        } else {
          setProgress(currentProgress);
        }
      }, 90);

      return () => clearInterval(interval);
    }
    return;
  }, [stage]);

  // Stage 3: Large robot face reveal
  useEffect(() => {
    if (stage === 3) {
      setEyeMood('normal');
      const timer = setTimeout(() => {
        setStage(4);
      }, 2600);
      return () => clearTimeout(timer);
    }
    return;
  }, [stage]);

  // Stage 4: SOL is looking at you and winks!
  useEffect(() => {
    if (stage === 4) {
      setEyeMood('wink');
      const timer = setTimeout(() => {
        setStage(5);
        setTimeout(() => {
          onComplete();
        }, 800);
      }, 3000);
      return () => clearTimeout(timer);
    }
    return;
  }, [stage, onComplete]);

  return (
    <div
      className={`fixed inset-0 z-50 bg-black flex flex-col items-center justify-center transition-opacity duration-700 select-none overflow-hidden safe-left safe-right ${
        stage === 5 ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* Skip Intro button */}
      <button
        onClick={handleSkip}
        className="absolute top-4 right-6 z-50 px-3.5 py-1.5 rounded-full text-xs font-medium text-neutral-400 hover:text-white bg-neutral-900/80 hover:bg-neutral-800 border border-neutral-700/60 transition-all active:scale-95 flex items-center gap-1.5"
      >
        <span>Skip intro</span>
        <span className="text-[10px] text-neutral-500">✕</span>
      </button>

      {/* Stage 0: Black Screen with subtle second pulse */}
      {stage === 0 && (
        <div className="flex flex-col items-center justify-center animate-pulse">
          <div className="w-1.5 h-1.5 rounded-full bg-neutral-800" />
        </div>
      )}

      {/* Stage 1: Awakening */}
      {stage === 1 && (
        <div className="flex flex-col items-center justify-center animate-fade-in space-y-6">
          <SolStatusVisual mood={eyeMood} size="lg" label="BOOT" />
          <p className="text-sm font-medium text-neutral-200 tracking-wider glow-text-silver animate-pulse">
            Awakening…
          </p>
        </div>
      )}

      {/* Stage 2: System Initialising with Progress bar */}
      {stage === 2 && (
        <div className="flex flex-col items-center justify-center w-full max-w-sm px-6 space-y-5 animate-fade-in">
          <SolStatusVisual mood="normal" size="md" label="SYNC" />
          <div className="w-full text-center space-y-3">
            <div className="flex items-center justify-between text-xs tracking-wider text-neutral-300">
              <span className="font-semibold text-white">SOL — System Initialising…</span>
              <span className="font-mono text-neutral-400">{progress}%</span>
            </div>
            {/* Progress track */}
            <div className="w-full h-1.5 bg-neutral-900 rounded-full overflow-hidden border border-neutral-800">
              <div
                className="h-full bg-white glow-silver transition-all duration-100 ease-out"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Stage 3: SOL Core Online */}
      {stage === 3 && (
        <div className="flex flex-col items-center justify-center space-y-4 animate-scale-up">
          <SolStatusVisual mood="normal" size="lg" label="ONLINE" />
          <p className="text-xs uppercase tracking-widest text-neutral-400 glow-text-silver font-mono">
            SOL Online
          </p>
        </div>
      )}

      {/* Stage 4: SOL Ready */}
      {stage === 4 && (
        <div className="flex flex-col items-center justify-center space-y-4 animate-fade-in">
          <SolStatusVisual mood="happy" isSpeaking size="lg" label="READY" />
          <p className="text-sm font-medium text-neutral-200 tracking-wide glow-text-silver">
            SOL is ready to assist…
          </p>
        </div>
      )}
    </div>
  );
};
