import { HardwareDirection } from '../types';

export type DanceTrackId = 'bezubaan_slowed' | 'uploaded_video';

export interface DanceTrackInfo {
  id: DanceTrackId;
  title: string;
  subtitle: string;
  badge: string;
  audioUrl: string;
  mediaUrl: string;
  mediaType: 'audio' | 'video';
}

export const DANCE_TRACKS: DanceTrackInfo[] = [
  {
    id: 'bezubaan_slowed',
    title: 'Bezubaan (Audio Only)',
    subtitle: 'Beat-Synced Smooth Spin, Forward & Backward (Balance Safe)',
    badge: 'BEAT SLOW-MO',
    audioUrl: '/assets/audio/bezubaan_slowed_reverb.mp3',
    mediaUrl: '/assets/audio/bezubaan_slowed_reverb.mp3',
    mediaType: 'audio',
  },
  {
    id: 'uploaded_video',
    title: 'Ongzy Bongzy / Kaun Kase',
    subtitle: 'Beat-Synced Spin, Forward, Backward & Steady Beat Drop',
    badge: 'BEAT SYNC SPIN',
    audioUrl: '/assets/audio/ongzy_bongzy.mp3',
    mediaUrl: '/assets/aistudio/WhatsApp_Video_2026-11-21_at_3.02.39_PM_45aa8a6c.mp4',
    mediaType: 'video',
  },
];

export interface DanceTelemetry {
  trackId: DanceTrackId;
  moveLabel: string;
  sectionLabel: string;
  dir: HardwareDirection;
  leftMotor: number;
  rightMotor: number;
  pan: number;
  tilt: number;
  beatStep: number;
  bars: number[]; // 8 normalized heights (0..100)
  currentTime: number;
  duration: number;
}

class DanceAudioController {
  private audioEl: HTMLAudioElement | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private ctx: AudioContext | null = null;

  private rafId: number | null = null;
  private playing = false;
  private trackId: DanceTrackId = 'bezubaan_slowed';
  private lastEmitMs = 0;
  private lastCmdKey = '';
  private lastCmdSentMs = 0;

  private ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public unlock() {
    this.ensureAudioContext();
    if (!this.audioEl && typeof Audio !== 'undefined') {
      this.audioEl = new Audio();
      this.audioEl.preload = 'auto';
    }
  }

  private readEnergyBars(t: number, beatDurSec: number): number[] {
    const phaseInBeat = (t % beatDurSec) / beatDurSec;
    const hitEnv = Math.exp(-phaseInBeat * 4.2); // Crisp kick/beat envelope
    const speed = this.trackId === 'bezubaan_slowed' ? 3.2 : 6.4;
    return Array.from({ length: 8 }, (_, idx) => {
      const wave = 0.5 + 0.5 * Math.sin(t * speed + idx * 0.78);
      const centerWeight = 1 - Math.abs(idx - 3.5) / 5.5;
      const height = 18 + hitEnv * 48 * centerWeight + wave * 28;
      return Math.round(Math.max(12, Math.min(98, height)));
    });
  }

  private computeBezubaanSlowMo(t: number): Omit<DanceTelemetry, 'bars' | 'currentTime' | 'duration'> {
    // Synced to Bezubaan Slowed ~72 BPM (1 beat = 0.833s), steady balance-safe 143 PWM (~56%) with anti-tip pause cushions
    const BEAT_SEC = 0.833;
    const beatFloat = t / BEAT_SEC;
    const beatIdx = Math.floor(beatFloat);
    const beatSub = beatFloat - beatIdx;
    const barSlot = beatIdx % 16;

    const rawPan = Math.round(90 + Math.sin(t * 0.9) * 35);
    const rawTilt = Math.round(90 + Math.sin(t * 1.2 + 0.5) * 16);
    const DANCE_PWM = 143;

    let dir: HardwareDirection = 'STOP';
    let leftMotor = 0;
    let rightMotor = 0;
    let moveLabel = 'BEAT POSE';

    // Mandatory 24% beat tail cushion (STOP) before switching direction so tall chassis never whipsaws/collapses
    if (beatSub > 0.76) {
      dir = 'STOP';
      leftMotor = 0;
      rightMotor = 0;
      moveLabel = 'BALANCE HOLD';
    } else {
      switch (barSlot) {
        case 0:
        case 1:
          dir = 'FORWARD'; leftMotor = DANCE_PWM; rightMotor = DANCE_PWM; moveLabel = 'BEAT GLIDE FWD'; break;
        case 2:
          dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'BEAT PAUSE'; break;
        case 3:
        case 4:
          dir = 'BACKWARD'; leftMotor = -DANCE_PWM; rightMotor = -DANCE_PWM; moveLabel = 'BEAT GLIDE BACK'; break;
        case 5:
          dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'BREATH HOLD'; break;
        case 6:
        case 7:
          dir = 'LEFT'; leftMotor = -DANCE_PWM; rightMotor = DANCE_PWM; moveLabel = 'SMOOTH SPIN L'; break;
        case 8:
          dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'SPIN SETTLE'; break;
        case 9:
        case 10:
          dir = 'FORWARD'; leftMotor = DANCE_PWM; rightMotor = DANCE_PWM; moveLabel = 'STEP IN BEAT'; break;
        case 11:
          dir = 'RIGHT'; leftMotor = DANCE_PWM; rightMotor = -DANCE_PWM; moveLabel = 'HALF SPIN R'; break;
        case 12:
          dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'POSE HOLD'; break;
        case 13:
        case 14:
          dir = 'BACKWARD'; leftMotor = -DANCE_PWM; rightMotor = -DANCE_PWM; moveLabel = 'STEP BACK BEAT'; break;
        default:
          dir = 'RIGHT'; leftMotor = DANCE_PWM; rightMotor = -DANCE_PWM; moveLabel = 'RETURN SPIN R'; break;
      }
    }

    return {
      trackId: 'bezubaan_slowed',
      moveLabel,
      sectionLabel: 'BEAT SYNC • SPIN • FWD • BACK (SAFE)',
      dir,
      leftMotor,
      rightMotor,
      pan: rawPan,
      tilt: rawTilt,
      beatStep: beatIdx % 8,
    };
  }

  private computeUploadedVideoBeat(t: number): Omit<DanceTelemetry, 'bars' | 'currentTime' | 'duration'> {
    // Synced to Ongzy Bongzy / Kaun Kase ~124 BPM (1 beat = 0.484s) with safe balance pauses (no violent whipsaw!)
    const BEAT_SEC = 0.484;
    const loopT = t % 30.8;
    const beatFloat = t / BEAT_SEC;
    const beatIdx = Math.floor(beatFloat);
    const beatSub = beatFloat - beatIdx;
    const barSlot = beatIdx % 16;
    const DANCE_PWM = 143;

    const pan = Math.round(90 + Math.sin(t * 1.8) * 32);
    const tilt = Math.round(90 + Math.cos(t * 1.4) * 14);

    let dir: HardwareDirection = 'STOP';
    let leftMotor = 0;
    let rightMotor = 0;
    let moveLabel = 'GROOVE HOLD';

    const inBeatDrop = loopT >= 11.2 && loopT < 17.2;

    if (inBeatDrop) {
      // Beat Drop: rhythmic Spin Left -> Hold -> Forward -> Hold -> Spin Right -> Hold -> Backward -> Hold (smooth, not too fast)
      if (beatSub > 0.72) {
        dir = 'STOP';
        leftMotor = 0;
        rightMotor = 0;
        moveLabel = 'BEAT LOCK';
      } else {
        switch (beatIdx % 8) {
          case 0:
            dir = 'LEFT'; leftMotor = -DANCE_PWM; rightMotor = DANCE_PWM; moveLabel = 'DROP SPIN LEFT'; break;
          case 1:
            dir = 'FORWARD'; leftMotor = DANCE_PWM; rightMotor = DANCE_PWM; moveLabel = 'BEAT STEP FWD'; break;
          case 2:
            dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'STANCE HOLD'; break;
          case 3:
            dir = 'RIGHT'; leftMotor = DANCE_PWM; rightMotor = -DANCE_PWM; moveLabel = 'DROP SPIN RIGHT'; break;
          case 4:
            dir = 'BACKWARD'; leftMotor = -DANCE_PWM; rightMotor = -DANCE_PWM; moveLabel = 'BEAT STEP BACK'; break;
          case 5:
            dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'BALANCE CHECK'; break;
          case 6:
            dir = 'LEFT'; leftMotor = -DANCE_PWM; rightMotor = DANCE_PWM; moveLabel = 'GROOVE SPIN L'; break;
          default:
            dir = 'RIGHT'; leftMotor = DANCE_PWM; rightMotor = -DANCE_PWM; moveLabel = 'GROOVE SPIN R'; break;
        }
      }
    } else {
      // Verse / Chorus Groove: controlled multi-beat Spin, Forward, Backward with steady balance pause
      if (beatSub > 0.78) {
        dir = 'STOP';
        leftMotor = 0;
        rightMotor = 0;
        moveLabel = 'GROOVE CUSHION';
      } else {
        switch (barSlot) {
          case 0:
          case 1:
            dir = 'FORWARD'; leftMotor = DANCE_PWM; rightMotor = DANCE_PWM; moveLabel = 'BEAT FORWARD'; break;
          case 2:
            dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'BEAT PAUSE'; break;
          case 3:
          case 4:
            dir = 'BACKWARD'; leftMotor = -DANCE_PWM; rightMotor = -DANCE_PWM; moveLabel = 'BEAT BACKWARD'; break;
          case 5:
            dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'BALANCE HOLD'; break;
          case 6:
          case 7:
            dir = 'LEFT'; leftMotor = -DANCE_PWM; rightMotor = DANCE_PWM; moveLabel = 'SMOOTH SPIN LEFT'; break;
          case 8:
            dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'CENTRE LOCK'; break;
          case 9:
          case 10:
            dir = 'RIGHT'; leftMotor = DANCE_PWM; rightMotor = -DANCE_PWM; moveLabel = 'SMOOTH SPIN RIGHT'; break;
          case 11:
            dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'BEAT BREATH'; break;
          case 12:
          case 13:
            dir = 'FORWARD'; leftMotor = DANCE_PWM; rightMotor = DANCE_PWM; moveLabel = 'GLIDE FORWARD'; break;
          case 14:
            dir = 'BACKWARD'; leftMotor = -DANCE_PWM; rightMotor = -DANCE_PWM; moveLabel = 'GLIDE BACK'; break;
          default:
            dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'COOL POSE'; break;
        }
      }
    }

    return {
      trackId: 'uploaded_video',
      moveLabel,
      sectionLabel: inBeatDrop ? 'BEAT DROP • SPIN • FWD • BACK' : 'BEAT GROOVE • SAFE BALANCE',
      dir,
      leftMotor,
      rightMotor,
      pan,
      tilt,
      beatStep: beatIdx % 8,
    };
  }

  async start(
    track: DanceTrackId,
    options: {
      videoEl?: HTMLVideoElement | null;
      onFrame: (telemetry: DanceTelemetry, shouldSendCommand: boolean) => void;
    }
  ): Promise<boolean> {
    this.stop();
    this.trackId = track;
    this.playing = true;
    this.lastCmdKey = '';
    this.lastEmitMs = 0;
    this.lastCmdSentMs = 0;

    const info = DANCE_TRACKS.find((t) => t.id === track) || DANCE_TRACKS[0];

    // Primary sound always runs via native HTMLAudioElement (never hijacked by WebAudio createMediaElementSource)
    if (!this.audioEl) {
      this.audioEl = new Audio();
      this.audioEl.preload = 'auto';
    }
    const audio = this.audioEl;
    audio.pause();
    audio.src = info.audioUrl;
    audio.loop = true;
    audio.muted = false;
    audio.volume = 1;
    try {
      audio.currentTime = 0;
    } catch {
      // Ignore seek before metadata loaded
    }

    // Visual dance video stays muted & synced to audio so browsers never block or silence Track 2
    if (info.mediaType === 'video' && options.videoEl) {
      const vid = options.videoEl;
      this.videoEl = vid;
      if (!vid.src.includes(info.mediaUrl)) {
        vid.src = info.mediaUrl;
      }
      vid.muted = true;
      vid.defaultMuted = true;
      vid.playsInline = true;
      vid.loop = true;
      try {
        vid.currentTime = 0;
      } catch {
        // Ignore seek before metadata loaded
      }
      void vid.play().catch(() => {});
    } else {
      this.videoEl = null;
    }

    try {
      await audio.play();
    } catch {
      // Fallback: if MP3 ever failed and videoEl exists, try unmuted video directly
      if (info.mediaType === 'video' && this.videoEl) {
        try {
          this.videoEl.muted = false;
          this.videoEl.volume = 1;
          await this.videoEl.play();
        } catch {
          this.playing = false;
          return false;
        }
      } else {
        this.playing = false;
        return false;
      }
    }

    const stepLoop = (nowMs: number) => {
      if (!this.playing) return;

      const media = !audio.paused ? audio : this.videoEl;
      if (!media) return;

      const t = media.currentTime || 0;
      const duration = Number.isFinite(media.duration) ? media.duration : 0;

      // Gently keep muted preview video locked in time with the MP3 audio
      if (this.videoEl && media === audio && !this.videoEl.paused) {
        const drift = Math.abs((this.videoEl.currentTime || 0) - t);
        if (drift > 0.45 && this.videoEl.readyState >= 2) {
          try {
            this.videoEl.currentTime = t % (this.videoEl.duration || 30.88);
          } catch {
            // Ignore seek failure
          }
        }
      }

      const choreo =
        this.trackId === 'bezubaan_slowed'
          ? this.computeBezubaanSlowMo(t)
          : this.computeUploadedVideoBeat(t);

      const cmdKey =
        this.trackId === 'bezubaan_slowed'
          ? `${choreo.dir}:${choreo.leftMotor}:${choreo.rightMotor}:${Math.round(choreo.pan / 5)}:${Math.round(choreo.tilt / 5)}`
          : `${choreo.dir}:${choreo.leftMotor}:${choreo.rightMotor}:${choreo.pan}:${choreo.tilt}`;

      const changed = cmdKey !== this.lastCmdKey;
      const cmdThrottleOk = nowMs - this.lastCmdSentMs >= 85;
      const shouldSendCommand = changed && cmdThrottleOk;

      if (shouldSendCommand) {
        this.lastCmdKey = cmdKey;
        this.lastCmdSentMs = nowMs;
      }

      if (shouldSendCommand || nowMs - this.lastEmitMs >= 55) {
        this.lastEmitMs = nowMs;
        const beatDur = this.trackId === 'bezubaan_slowed' ? 0.833 : 0.484;
        const bars = this.readEnergyBars(t, beatDur);
        options.onFrame(
          {
            ...choreo,
            bars,
            currentTime: t,
            duration,
          },
          shouldSendCommand
        );
      }

      this.rafId = requestAnimationFrame(stepLoop);
    };

    this.rafId = requestAnimationFrame(stepLoop);
    return true;
  }

  stop() {
    this.playing = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.currentTime = 0;
      } catch {
        // Ignore
      }
    }
    if (this.videoEl) {
      try {
        this.videoEl.pause();
        this.videoEl.currentTime = 0;
      } catch {
        // Ignore
      }
      this.videoEl = null;
    }
  }

  isPlaying() {
    return this.playing;
  }
}

export const danceAudio = new DanceAudioController();
