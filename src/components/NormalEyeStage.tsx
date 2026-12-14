import React, { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX, ArrowLeft, BookOpen, Sparkles, Crosshair } from 'lucide-react';
import { pushOledEyeState } from '../utils/oledSync';
import type { FunSubMode } from '../types';
import { getMuteState, setSectionMuted, subscribeMutes } from '../utils/speech';
import { prewarmCameraFromClick } from '../utils/cameraManager';

interface NormalEyeStageProps {
  onExitNormalMode: () => void;
  onSwitchToStudyMode: () => void;
  onOpenFunMode: (subMode?: FunSubMode) => void;
}

type BugKind = 'fly' | 'mosquito' | 'beetle' | 'firefly';

interface InsectEntity {
  id: number;
  kind: BugKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  wobblePhase: number;
  wingPhase: number;
  scale: number;
  spawnedAt: number;
  state: 'flying' | 'locked' | 'dying';
  lockAt: number;
  fireAt: number;
  dieAt: number;
}

interface LaserBeamFx {
  fromX1: number;
  fromY1: number;
  fromX2: number;
  fromY2: number;
  toX: number;
  toY: number;
  startedAt: number;
  durationMs: number;
}

interface SparkParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

interface ShockwaveRing {
  x: number;
  y: number;
  startedAt: number;
  durationMs: number;
}

export const NormalEyeStage: React.FC<NormalEyeStageProps> = ({
  onExitNormalMode,
  onSwitchToStudyMode,
  onOpenFunMode,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [normalMuted, setNormalMuted] = useState<boolean>(() => {
    const m = getMuteState();
    return Boolean(m.globalMuted || m.sectionMutes.normal);
  });
  const [zappedCount, setZappedCount] = useState(0);
  const soundEnabledRef = useRef(!normalMuted);
  soundEnabledRef.current = !normalMuted;

  useEffect(() => {
    return subscribeMutes((m) => {
      setNormalMuted(Boolean(m.globalMuted || m.sectionMutes.normal));
    });
  }, []);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const spawnBugFnRef = useRef<((px?: number, py?: number) => void) | null>(null);

  useEffect(() => {
    const handleCmd = (cmd: { action?: string; ts?: number } | null) => {
      if (!cmd) return;
      if (cmd.action === 'SPAWN_BUG') {
        spawnBugFnRef.current?.();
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

  const playLaserSfx = () => {
    if (!soundEnabledRef.current) return;
    try {
      if (!audioCtxRef.current) {
        const AC =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AC) audioCtxRef.current = new AC();
      }
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(1180, now);
      osc.frequency.exponentialRampToValueAtTime(140, now + 0.16);
      gain.gain.setValueAtTime(0.11, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.18);
    } catch {
      // Ignore audio errors
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let nextBugId = 1;
    const bugs: InsectEntity[] = [];
    const beams: LaserBeamFx[] = [];
    const sparks: SparkParticle[] = [];
    const rings: ShockwaveRing[] = [];

    let gazeX = 0;
    let gazeY = 0;
    let targetGazeX = 0;
    let targetGazeY = 0;

    let pulsePhase = 0;
    let lastAutoSpawnAt = performance.now() - 800;
    let nextSpawnDelay = 1900;
    let lastOledSyncAt = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener('resize', resize);

    const spawnBug = (tapX?: number, tapY?: number) => {
      const rect = canvas.getBoundingClientRect();
      const w = rect.width || window.innerWidth;
      const h = rect.height || window.innerHeight;
      const now = performance.now();
      const kinds: BugKind[] = ['fly', 'mosquito', 'beetle', 'firefly'];
      const kind = kinds[Math.floor(Math.random() * kinds.length)];

      let x = tapX;
      let y = tapY;
      let vx = (Math.random() - 0.5) * 2.2;
      let vy = (Math.random() - 0.5) * 1.6;

      if (x === undefined || y === undefined) {
        const edge = Math.floor(Math.random() * 4);
        if (edge === 0) {
          x = Math.random() * w;
          y = -18;
          vy = 1.2 + Math.random() * 1.1;
        } else if (edge === 1) {
          x = w + 18;
          y = h * (0.2 + Math.random() * 0.6);
          vx = -(1.6 + Math.random() * 1.4);
        } else if (edge === 2) {
          x = Math.random() * w;
          y = h + 18;
          vy = -(1.2 + Math.random() * 1.1);
        } else {
          x = -18;
          y = h * (0.2 + Math.random() * 0.6);
          vx = 1.6 + Math.random() * 1.4;
        }
      }

      const flyDuration = 780 + Math.random() * 520;
      const lockDuration = 420;
      bugs.push({
        id: nextBugId++,
        kind,
        x,
        y,
        vx,
        vy,
        wobblePhase: Math.random() * Math.PI * 2,
        wingPhase: Math.random() * Math.PI * 2,
        scale: 0.9 + Math.random() * 0.35,
        spawnedAt: now,
        state: 'flying',
        lockAt: now + flyDuration,
        fireAt: now + flyDuration + lockDuration,
        dieAt: now + flyDuration + lockDuration + 180,
      });
    };

    spawnBugFnRef.current = spawnBug;

    const roundRect = (x: number, y: number, w: number, h: number, r: number) => {
      const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
      ctx.beginPath();
      ctx.moveTo(x + rr, y);
      ctx.lineTo(x + w - rr, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
      ctx.lineTo(x + w, y + h - rr);
      ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
      ctx.lineTo(x + rr, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
      ctx.lineTo(x, y + rr);
      ctx.quadraticCurveTo(x, y, x + rr, y);
      ctx.closePath();
    };

    const render = (now: number) => {
      const rect = canvas.getBoundingClientRect();
      const w = rect.width || window.innerWidth;
      const h = rect.height || window.innerHeight;
      const cx = w / 2;
      const cy = h / 2 + 8;

      // Pure black screen (classic Normal Mode)
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, w, h);

      const coreRadius = Math.min(w, h) * 0.11;
      const floatY = Math.sin(now * 0.0021) * 3.5;
      const coreCy = cy + floatY;
      pulsePhase += 0.03;

      if (now - lastAutoSpawnAt > nextSpawnDelay && bugs.length < 3) {
        lastAutoSpawnAt = now;
        nextSpawnDelay = 2000 + Math.random() * 2000;
        spawnBug();
      }

      let activeTarget: InsectEntity | null = null;
      for (let i = bugs.length - 1; i >= 0; i--) {
        const b = bugs[i];

        if (b.state === 'flying') {
          const pullX = (cx + Math.cos(now * 0.001 + b.wobblePhase) * (w * 0.26) - b.x) * 0.018;
          const pullY = (cy + Math.sin(now * 0.0014 + b.wobblePhase) * (h * 0.24) - b.y) * 0.018;
          b.vx = b.vx * 0.96 + pullX + Math.sin(now * 0.01 + b.wobblePhase) * 0.15;
          b.vy = b.vy * 0.96 + pullY + Math.cos(now * 0.012 + b.wobblePhase) * 0.15;
          b.x += b.vx;
          b.y += b.vy;

          if (now >= b.lockAt) {
            b.state = 'locked';
          }
        } else if (b.state === 'locked') {
          b.x += Math.sin(now * 0.02 + b.wobblePhase) * 0.6;
          b.y += Math.cos(now * 0.024 + b.wobblePhase) * 0.6;

          if (now >= b.fireAt) {
            b.state = 'dying';
            const emitOffX = gazeX * (coreRadius * 0.45);
            const emitOffY = gazeY * (coreRadius * 0.45);

            beams.push({
              fromX1: cx - 10 + emitOffX,
              fromY1: coreCy + emitOffY,
              fromX2: cx + 10 + emitOffX,
              fromY2: coreCy + emitOffY,
              toX: b.x,
              toY: b.y,
              startedAt: now,
              durationMs: 220,
            });
            rings.push({
              x: b.x,
              y: b.y,
              startedAt: now,
              durationMs: 380,
            });

            for (let p = 0; p < 18; p++) {
              const ang = (Math.PI * 2 * p) / 18 + Math.random() * 0.4;
              const spd = 2.0 + Math.random() * 5.2;
              sparks.push({
                x: b.x,
                y: b.y,
                vx: Math.cos(ang) * spd,
                vy: Math.sin(ang) * spd,
                life: 0,
                maxLife: 24 + Math.random() * 18,
                size: 1.5 + Math.random() * 2.5,
                color: p % 3 === 0 ? '#ffffff' : p % 2 === 0 ? '#ff3b3b' : '#facc15',
              });
            }

            playLaserSfx();
            setZappedCount((c) => c + 1);
            void pushOledEyeState('alert', Math.round(gazeX * 100), Math.round(gazeY * 100));
          }
        } else if (b.state === 'dying' && now >= b.dieAt) {
          bugs.splice(i, 1);
          continue;
        }

        if (!activeTarget || b.state === 'locked') {
          activeTarget = b;
        }
      }

      const isLocking = Boolean(activeTarget && activeTarget.state !== 'flying');
      const isFiring = beams.some((bm) => now - bm.startedAt < bm.durationMs);

      if (activeTarget) {
        targetGazeX = Math.max(-1, Math.min(1, (activeTarget.x - cx) / (w * 0.35)));
        targetGazeY = Math.max(-1, Math.min(1, (activeTarget.y - coreCy) / (h * 0.35)));
      } else {
        targetGazeX = Math.sin(now * 0.0008) * 0.18;
        targetGazeY = Math.cos(now * 0.0011) * 0.1;
      }

      gazeX += (targetGazeX - gazeX) * (activeTarget ? 0.22 : 0.06);
      gazeY += (targetGazeY - gazeY) * (activeTarget ? 0.22 : 0.06);

      if (now - lastOledSyncAt > 420 && !isFiring) {
        lastOledSyncAt = now;
        const oledType = activeTarget ? 'alert' : 'idle';
        void pushOledEyeState(oledType, Math.round(gazeX * 95), Math.round(gazeY * 95));
      }

      // Sleek geometric SOL Laser Emitter Core (no eyes)
      ctx.save();
      const ringRadius = Math.max(28, coreRadius + Math.sin(pulsePhase) * 3);
      ctx.strokeStyle = isFiring
        ? 'rgba(239, 68, 68, 0.85)'
        : isLocking
        ? 'rgba(250, 204, 21, 0.65)'
        : 'rgba(255, 255, 255, 0.24)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, coreCy, ringRadius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.setLineDash([5, 6]);
      ctx.beginPath();
      ctx.arc(cx, coreCy, ringRadius + 14, now * 0.0008, now * 0.0008 + Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.shadowColor = isFiring ? 'rgba(239, 68, 68, 0.9)' : 'rgba(255, 255, 255, 0.45)';
      ctx.shadowBlur = isFiring ? 26 : 16;
      ctx.fillStyle = '#09090b';
      roundRect(cx - ringRadius * 0.65, coreCy - ringRadius * 0.65, ringRadius * 1.3, ringRadius * 1.3, ringRadius * 0.65);
      ctx.fill();
      ctx.strokeStyle = isFiring ? '#ef4444' : '#e5e7eb';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.shadowBlur = 0;
      ctx.fillStyle = isFiring ? '#ef4444' : isLocking ? '#facc15' : '#ffffff';
      ctx.beginPath();
      ctx.arc(cx + gazeX * 8, coreCy + gazeY * 8, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Insects
      for (const b of bugs) {
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.scale(b.scale, b.scale);
        const flap = Math.sin(now * 0.06 + b.wingPhase) * 7;

        ctx.fillStyle = b.kind === 'firefly' || b.kind === 'mosquito' ? 'rgba(200, 230, 255, 0.55)' : 'rgba(255, 255, 255, 0.45)';
        ctx.beginPath();
        ctx.ellipse(-7, -5 + flap * 0.25, 8, 4, -0.45, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(7, -5 - flap * 0.25, 8, 4, 0.45, 0, Math.PI * 2);
        ctx.fill();

        ctx.shadowColor = b.kind === 'beetle' ? 'rgba(52, 211, 153, 0.8)' : 'rgba(250, 204, 21, 0.85)';
        ctx.shadowBlur = 10;
        ctx.fillStyle = b.kind === 'beetle' ? '#34d399' : '#facc15';
        ctx.beginPath();
        ctx.ellipse(0, 1, 5.5, 8, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.shadowBlur = 0;
        ctx.fillStyle = '#0f172a';
        ctx.beginPath();
        ctx.arc(0, -6.5, 3.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(-1, -9);
        ctx.lineTo(-5, -14);
        ctx.moveTo(1, -9);
        ctx.lineTo(5, -14);
        ctx.stroke();

        if (b.state === 'locked') {
          ctx.rotate(now * 0.006);
          ctx.strokeStyle = '#ff3b3b';
          ctx.lineWidth = 1.6;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.arc(0, 0, 17, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      }

      // Laser beams
      for (let i = beams.length - 1; i >= 0; i--) {
        const bm = beams[i];
        const age = now - bm.startedAt;
        if (age > bm.durationMs) {
          beams.splice(i, 1);
          continue;
        }
        const alpha = Math.max(0, 1 - age / bm.durationMs);

        const drawBeam = (sx: number, sy: number) => {
          ctx.save();
          ctx.lineCap = 'round';
          ctx.strokeStyle = `rgba(239, 68, 68, ${alpha * 0.9})`;
          ctx.shadowColor = 'rgba(255, 40, 40, 1)';
          ctx.shadowBlur = 22;
          ctx.lineWidth = 8 * alpha + 2;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(bm.toX, bm.toY);
          ctx.stroke();

          ctx.strokeStyle = `rgba(255, 255, 255, ${alpha})`;
          ctx.shadowBlur = 6;
          ctx.lineWidth = 2.6 * alpha + 0.8;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(bm.toX, bm.toY);
          ctx.stroke();
          ctx.restore();
        };

        drawBeam(bm.fromX1, bm.fromY1);
        drawBeam(bm.fromX2, bm.fromY2);
      }

      // Impact shockwaves & sparks
      for (let i = rings.length - 1; i >= 0; i--) {
        const rg = rings[i];
        const p = (now - rg.startedAt) / rg.durationMs;
        if (p >= 1) {
          rings.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.strokeStyle = `rgba(255, 90, 90, ${1 - p})`;
        ctx.lineWidth = 2.5 * (1 - p);
        ctx.beginPath();
        ctx.arc(rg.x, rg.y, 8 + p * 38, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      for (let i = sparks.length - 1; i >= 0; i--) {
        const sp = sparks[i];
        sp.life += 1;
        if (sp.life >= sp.maxLife) {
          sparks.splice(i, 1);
          continue;
        }
        sp.x += sp.vx;
        sp.y += sp.vy;
        sp.vx *= 0.94;
        sp.vy *= 0.94;
        const alpha = 1 - sp.life / sp.maxLife;
        ctx.fillStyle = sp.color;
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, sp.size, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  const handleStageTap = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    spawnBugFnRef.current?.(px, py);
  };

  return (
    <div className="relative w-screen h-screen bg-black overflow-hidden select-none safe-left safe-right safe-top safe-bottom">
      <canvas
        ref={canvasRef}
        onPointerDown={handleStageTap}
        className="absolute inset-0 w-full h-full cursor-crosshair block"
      />

      <div className="relative z-20 flex items-center justify-between px-4 sm:px-6 pt-3 pointer-events-none">
        <div className="flex items-center gap-2 pointer-events-auto">
          <button
            onClick={() => {
              void pushOledEyeState('idle', 0, 0);
              onExitNormalMode();
            }}
            className="min-h-[42px] px-3.5 py-2 rounded-xl bg-neutral-950/85 hover:bg-neutral-900 border border-white/15 text-xs font-medium text-neutral-200 hover:text-white flex items-center gap-2 transition-colors cursor-pointer backdrop-blur-md whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Dashboard</span>
          </button>

          <button
            data-camera-trigger="true"
            onClick={() => {
              prewarmCameraFromClick('user', true);
              onSwitchToStudyMode();
            }}
            className="min-h-[42px] px-3.5 py-2 rounded-xl bg-neutral-950/85 hover:bg-neutral-900 border border-white/15 text-xs font-medium text-neutral-300 hover:text-white hidden sm:flex items-center gap-1.5 transition-colors cursor-pointer backdrop-blur-md whitespace-nowrap"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Study</span>
          </button>

          <button
            onClick={() => onOpenFunMode('menu')}
            className="min-h-[42px] px-3.5 py-2 rounded-xl bg-neutral-950/85 hover:bg-neutral-900 border border-white/15 text-xs font-medium text-neutral-300 hover:text-white flex items-center gap-1.5 transition-colors cursor-pointer backdrop-blur-md whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Fun</span>
          </button>
        </div>

        <div className="flex items-center gap-2.5 pointer-events-auto">
          <span className="text-xs font-mono tabular-nums text-neutral-400 hidden sm:inline">
            Zapped: <strong className="text-white">{zappedCount}</strong>
          </span>

          <button
            onClick={() => spawnBugFnRef.current?.()}
            className="min-h-[42px] px-3 py-2 rounded-xl bg-neutral-950/85 hover:bg-neutral-900 border border-white/15 text-xs font-medium text-neutral-200 hover:text-white flex items-center gap-1.5 transition-colors cursor-pointer backdrop-blur-md whitespace-nowrap"
          >
            <Crosshair className="w-3.5 h-3.5 text-red-400" />
            <span>Spawn Bug</span>
          </button>

          <button
            onClick={() => setSectionMuted('normal', !normalMuted)}
            className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer backdrop-blur-md whitespace-nowrap ${
              normalMuted
                ? 'bg-red-950/60 border-red-700/60 text-red-200'
                : 'bg-neutral-950/85 hover:bg-neutral-900 border-white/15 text-neutral-200'
            }`}
            title={normalMuted ? 'Unmute Normal Mode' : 'Mute Normal Mode'}
          >
            {normalMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            <span className="hidden sm:inline">{normalMuted ? 'Muted' : 'Sound'}</span>
          </button>
        </div>
      </div>

      <div className="pointer-events-none fixed bottom-3 inset-x-0 flex justify-center z-10">
        <span className="text-[11px] font-mono text-neutral-500">
          Normal Mode • Tap screen to spawn an insect
        </span>
      </div>
    </div>
  );
};
