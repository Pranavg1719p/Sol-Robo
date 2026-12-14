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
    subtitle: 'Slow-Mo Wave • Slowly Backward, Turn & Slowly Forward',
    badge: 'AUDIO SLOW-MO',
    audioUrl: '/assets/audio/bezubaan_slowed_reverb.mp3',
    mediaUrl: '/assets/audio/bezubaan_slowed_reverb.mp3',
    mediaType: 'audio',
  },
  {
    id: 'uploaded_video',
    title: 'Ongzy Bongzy / Kaun Kase',
    subtitle: 'Normal Slow Groove • Short Fast-Beat Breakdance Jhatke Drop',
    badge: 'JHATKE DROP',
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

  private readEnergyBars(t: number, beatPulse: number): number[] {
    const speed = this.trackId === 'bezubaan_slowed' ? 2.8 : 8.4;
    return Array.from({ length: 8 }, (_, idx) => {
      const wave = 0.5 + 0.5 * Math.sin(t * speed + idx * 0.78);
      const harm = 0.5 + 0.5 * Math.cos(t * (speed * 1.65) - idx * 0.52);
      return Math.round(16 + (wave * 0.65 + harm * 0.35) * (54 + beatPulse * 30));
    });
  }

  private computeBezubaanSlowMo(t: number): Omit<DanceTelemetry, 'bars' | 'currentTime' | 'duration'> {
    // Constant 80% PWM (204) across all active moves: Slowly Backward -> Pause -> Turn -> Pause -> Slowly Forward -> Pause -> Return Turn
    const cycleT = t % 9.6;
    const rawPan = Math.round(90 + Math.sin(t * 0.85) * 40);
    const rawTilt = Math.round(90 + Math.sin(t * 1.15 + 0.5) * 20);
    const CONST_PWM = 204;

    let dir: HardwareDirection = 'STOP';
    let leftMotor = 0;
    let rightMotor = 0;
    let moveLabel = 'SLOW-MO FREEZE';
    let beatStep = 0;

    if (cycleT < 1.8) {
      dir = 'BACKWARD';
      leftMotor = -CONST_PWM;
      rightMotor = -CONST_PWM;
      moveLabel = 'SLOWLY BACKWARD';
      beatStep = 0;
    } else if (cycleT < 2.6) {
      dir = 'STOP';
      leftMotor = 0;
      rightMotor = 0;
      moveLabel = 'SLOW-MO POSE';
      beatStep = 1;
    } else if (cycleT < 4.0) {
      dir = 'LEFT';
      leftMotor = -CONST_PWM;
      rightMotor = CONST_PWM;
      moveLabel = 'SLOW-MO TURN';
      beatStep = 2;
    } else if (cycleT < 4.8) {
      dir = 'STOP';
      leftMotor = 0;
      rightMotor = 0;
      moveLabel = 'ISOLATION HOLD';
      beatStep = 3;
    } else if (cycleT < 6.6) {
      dir = 'FORWARD';
      leftMotor = CONST_PWM;
      rightMotor = CONST_PWM;
      moveLabel = 'SLOWLY FORWARD';
      beatStep = 4;
    } else if (cycleT < 7.4) {
      dir = 'STOP';
      leftMotor = 0;
      rightMotor = 0;
      moveLabel = 'BREATH FREEZE';
      beatStep = 5;
    } else if (cycleT < 8.8) {
      dir = 'RIGHT';
      leftMotor = CONST_PWM;
      rightMotor = -CONST_PWM;
      moveLabel = 'SLOW TURN BACK';
      beatStep = 6;
    } else {
      dir = 'STOP';
      leftMotor = 0;
      rightMotor = 0;
      moveLabel = 'DROP ISOLATION';
      beatStep = 7;
    }

    return {
      trackId: 'bezubaan_slowed',
      moveLabel,
      sectionLabel: 'SLOW-MO • BACKWARD • TURN • FORWARD',
      dir,
      leftMotor,
      rightMotor,
      pan: rawPan,
      tilt: rawTilt,
      beatStep,
    };
  }

  private computeUploadedVideoBeat(t: number): Omit<DanceTelemetry, 'bars' | 'currentTime' | 'duration'> {
    const loopT = t % 30.8;
    const CONST_PWM = 204;

    // 1 short fast-beat breakdance jhatke timeline ONLY between 11.2s and 17.2s
    if (loopT >= 11.2 && loopT < 17.2) {
      const fastStep = Math.floor((loopT - 11.2) / 0.19);
      const pattern = fastStep % 10;
      let dir: HardwareDirection = 'STOP';
      let leftMotor = 0;
      let rightMotor = 0;
      let moveLabel = 'BREAK FREEZE';

      switch (pattern) {
        case 0:
          dir = 'LEFT'; leftMotor = -CONST_PWM; rightMotor = CONST_PWM; moveLabel = 'JHATKA HIT L'; break;
        case 2:
          dir = 'RIGHT'; leftMotor = CONST_PWM; rightMotor = -CONST_PWM; moveLabel = 'JHATKA HIT R'; break;
        case 4:
          dir = 'FORWARD'; leftMotor = CONST_PWM; rightMotor = CONST_PWM; moveLabel = 'POP JERK FWD'; break;
        case 6:
          dir = 'RIGHT'; leftMotor = CONST_PWM; rightMotor = -CONST_PWM; moveLabel = 'SNAP HIT R'; break;
        case 8:
          dir = 'LEFT'; leftMotor = -CONST_PWM; rightMotor = CONST_PWM; moveLabel = 'SNAP HIT L'; break;
        default:
          dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'BREAKDANCE LOCK'; break;
      }

      return {
        trackId: 'uploaded_video',
        moveLabel,
        sectionLabel: 'FAST BEAT • BREAKDANCE JHATKE',
        dir,
        leftMotor,
        rightMotor,
        pan: fastStep % 2 === 0 ? 64 : 116,
        tilt: fastStep % 2 === 0 ? 74 : 106,
        beatStep: fastStep % 8,
      };
    }

    // Rest of the entire song: normal calm slow dance (NO full turns!)
    const slowStep = Math.floor(loopT / 1.35);
    const slowPhase = slowStep % 6;
    const slowPan = Math.round(90 + Math.sin(loopT * 1.1) * 28);
    const slowTilt = Math.round(90 + Math.cos(loopT * 0.9) * 16);

    let dir: HardwareDirection = 'STOP';
    let leftMotor = 0;
    let rightMotor = 0;
    let moveLabel = 'SLOW GROOVE HOLD';

    switch (slowPhase) {
      case 0:
        dir = 'FORWARD'; leftMotor = CONST_PWM; rightMotor = CONST_PWM; moveLabel = 'SLOW DANCE FWD'; break;
      case 1:
        dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'CHILL SWAY'; break;
      case 2:
        dir = 'BACKWARD'; leftMotor = -CONST_PWM; rightMotor = -CONST_PWM; moveLabel = 'SLOW DANCE BACK'; break;
      case 3:
        dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'GROOVE PAUSE'; break;
      case 4:
        dir = 'FORWARD'; leftMotor = CONST_PWM; rightMotor = CONST_PWM; moveLabel = 'SMOOTH STEP FWD'; break;
      default:
        dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'CALM STANCE'; break;
    }

    return {
      trackId: 'uploaded_video',
      moveLabel,
      sectionLabel: loopT < 11.2 ? 'PART 1 • NORMAL SLOW DANCE' : 'PART 3 • NORMAL SLOW DANCE',
      dir,
      leftMotor,
      rightMotor,
      pan: slowPan,
      tilt: slowTilt,
      beatStep: slowStep % 8,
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
      const loopMod = t % 30.8;
      const inFastJhatka = this.trackId === 'uploaded_video' && loopMod >= 11.2 && loopMod < 17.2;
      const cmdThrottleOk = nowMs - this.lastCmdSentMs >= (inFastJhatka ? 70 : 105);
      const shouldSendCommand = changed && cmdThrottleOk;

      if (shouldSendCommand) {
        this.lastCmdKey = cmdKey;
        this.lastCmdSentMs = nowMs;
      }

      if (shouldSendCommand || nowMs - this.lastEmitMs >= 70) {
        this.lastEmitMs = nowMs;
        const beatPulse = choreo.beatStep % 2 === 0 ? 1 : 0.45;
        const bars = this.readEnergyBars(t, beatPulse);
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
