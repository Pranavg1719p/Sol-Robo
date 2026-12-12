import { HardwareDirection } from '../types';

export type DanceTrackId = 'bezubaan_slowed' | 'uploaded_video';

export interface DanceTrackInfo {
  id: DanceTrackId;
  title: string;
  subtitle: string;
  badge: string;
  mediaUrl: string;
  mediaType: 'audio' | 'video';
}

export const DANCE_TRACKS: DanceTrackInfo[] = [
  {
    id: 'bezubaan_slowed',
    title: 'Bezubaan (Audio Only)',
    subtitle: 'Raghav Slow-Mo • Liquid wheel glides + slow neck wave',
    badge: 'AUDIO SLOW-MO',
    mediaUrl: '/assets/audio/bezubaan_slowed_reverb.mp3',
    mediaType: 'audio',
  },
  {
    id: 'uploaded_video',
    title: 'Ongzy Bongzy / Kaun Kase',
    subtitle: '150 BPM Beat Lock • Forward, Backward, 360° Spins & Drops',
    badge: '150 BPM DROP',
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
  private activeMedia: HTMLMediaElement | null = null;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqBins: Uint8Array<ArrayBuffer> | null = null;
  private sourceMap = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();

  private rafId: number | null = null;
  private playing = false;
  private trackId: DanceTrackId = 'bezubaan_slowed';
  private lastEmitMs = 0;
  private lastCmdKey = '';
  private lastCmdSentMs = 0;

  private ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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
  }

  private attachAnalyser(media: HTMLMediaElement) {
    try {
      const ctx = this.ensureAudioContext();
      if (!ctx) return;

      if (!this.analyser) {
        this.analyser = ctx.createAnalyser();
        this.analyser.fftSize = 64;
        this.analyser.smoothingTimeConstant = 0.72;
        this.freqBins = new Uint8Array(this.analyser.frequencyBinCount);
      }

      let src = this.sourceMap.get(media);
      if (!src) {
        src = ctx.createMediaElementSource(media);
        this.sourceMap.set(media, src);
        src.connect(this.analyser);
        this.analyser.connect(ctx.destination);
      }
    } catch {
      // Fallback safely to time-locked choreography if browser blocks MediaElementSource
    }
  }

  private readEnergyBars(t: number, beatPulse: number): number[] {
    if (this.analyser && this.freqBins) {
      this.analyser.getByteFrequencyData(this.freqBins);
      const maxVal = Math.max(...Array.from(this.freqBins.slice(0, 16)));
      if (maxVal > 8) {
        const bars: number[] = [];
        for (let i = 0; i < 8; i++) {
          const b0 = this.freqBins[i * 2] ?? 0;
          const b1 = this.freqBins[i * 2 + 1] ?? 0;
          const pct = Math.min(100, Math.max(12, Math.round(((b0 + b1) / 510) * 100)));
          bars.push(pct);
        }
        return bars;
      }
    }

    // Time-synced envelope bars if WebAudio bins aren't active yet
    return Array.from({ length: 8 }, (_, idx) => {
      const wave = 0.5 + 0.5 * Math.sin(t * (this.trackId === 'bezubaan_slowed' ? 2.6 : 7.8) + idx * 0.75);
      return Math.round(18 + wave * (52 + beatPulse * 30));
    });
  }

  private computeBezubaanSlowMo(t: number): Omit<DanceTelemetry, 'bars' | 'currentTime' | 'duration'> {
    // Synced to the user's 34.50s Bezubaan audio track:
    // 0.00-20.65s: Vocal slow-mo liquid glides & sweeping Raghav neck wave
    // 20.65-21.85s: Breath silence break -> Slow-mo isolation FREEZE!
    // 21.85-34.50s: Instrumental drop -> Smooth slow-mo pops, forward/back waves & gentle arcs
    const loopT = t % 34.5;
    const rawPan = 90 + Math.sin(loopT * 0.78) * 44; // 46..134 deg smooth continuous neck wave
    const rawTilt = 90 + Math.sin(loopT * 1.18 + 0.6) * 24; // 66..114 deg

    // Exact dramatic pause before the 21.85s instrumental drop
    if (loopT >= 20.65 && loopT < 21.85) {
      return {
        trackId: 'bezubaan_slowed',
        moveLabel: 'SLOW-MO DROP FREEZE',
        sectionLabel: 'BREATH PAUSE • NECK ISOLATION',
        dir: 'STOP',
        leftMotor: 0,
        rightMotor: 0,
        pan: 90,
        tilt: Math.round(108 - ((loopT - 20.65) / 1.2) * 34),
        beatStep: 4,
      };
    }

    const isInstrumental = loopT >= 21.85;
    const stepMs = isInstrumental ? 860 : 1200;
    const phraseStep = Math.floor((loopT * 1000) / stepMs);
    const patternIdx = phraseStep % 10;

    let dir: HardwareDirection = 'STOP';
    let leftMotor = 0;
    let rightMotor = 0;
    let moveLabel = 'SLOW-MO FREEZE';

    if (!isInstrumental) {
      switch (patternIdx) {
        case 0:
          dir = 'FORWARD'; leftMotor = 122; rightMotor = 122; moveLabel = 'RAGHAV GLIDE FWD'; break;
        case 1:
          dir = 'LEFT'; leftMotor = -120; rightMotor = 126; moveLabel = 'LIQUID ARC LEFT'; break;
        case 2:
          dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'ISOLATION HOLD'; break;
        case 3:
          dir = 'RIGHT'; leftMotor = 126; rightMotor = -120; moveLabel = 'LIQUID ARC RIGHT'; break;
        case 4:
          dir = 'BACKWARD'; leftMotor = -118; rightMotor = -118; moveLabel = 'SILK RETREAT'; break;
        case 5:
          dir = 'LEFT'; leftMotor = -116; rightMotor = 130; moveLabel = 'BODY WAVE LEFT'; break;
        case 6:
          dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'NECK WAVE HOLD'; break;
        case 7:
          dir = 'RIGHT'; leftMotor = 130; rightMotor = -116; moveLabel = 'BODY WAVE RIGHT'; break;
        case 8:
          dir = 'FORWARD'; leftMotor = 124; rightMotor = 124; moveLabel = 'SLOW FLOAT FWD'; break;
        case 9:
        default:
          dir = 'BACKWARD'; leftMotor = -118; rightMotor = -118; moveLabel = 'SLOW-MO REWIND'; break;
      }
    } else {
      switch (patternIdx) {
        case 0:
          dir = 'FORWARD'; leftMotor = 148; rightMotor = 148; moveLabel = 'SLOW-MO POP FWD'; break;
        case 1:
          dir = 'LEFT'; leftMotor = -142; rightMotor = 142; moveLabel = 'FLOW SPIN LEFT'; break;
        case 2:
          dir = 'BACKWARD'; leftMotor = -145; rightMotor = -145; moveLabel = 'GLIDE BACK'; break;
        case 3:
          dir = 'RIGHT'; leftMotor = 142; rightMotor = -142; moveLabel = 'FLOW SPIN RIGHT'; break;
        case 4:
          dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'SLOW-MO FREEZE'; break;
        case 5:
          dir = 'FORWARD'; leftMotor = 152; rightMotor = 152; moveLabel = 'WAVE SURGE FWD'; break;
        case 6:
          dir = 'LEFT'; leftMotor = -148; rightMotor = 148; moveLabel = 'LIQUID TWIRL L'; break;
        case 7:
          dir = 'BACKWARD'; leftMotor = -145; rightMotor = -145; moveLabel = 'MOONWALK BACK'; break;
        case 8:
          dir = 'RIGHT'; leftMotor = 148; rightMotor = -148; moveLabel = 'LIQUID TWIRL R'; break;
        case 9:
        default:
          dir = 'STOP'; leftMotor = 0; rightMotor = 0; moveLabel = 'BEAT ISOLATION'; break;
      }
    }

    return {
      trackId: 'bezubaan_slowed',
      moveLabel,
      sectionLabel: isInstrumental ? 'BEZUBAAN DROP • SLOW-MO WAVE' : 'VOCAL • RAGHAV SLOW-MO',
      dir,
      leftMotor,
      rightMotor,
      pan: Math.round(rawPan),
      tilt: Math.round(rawTilt),
      beatStep: phraseStep % 8,
    };
  }

  private computeUploadedVideoBeat(t: number): Omit<DanceTelemetry, 'bars' | 'currentTime' | 'duration'> {
    // Locked to uploaded video beat map:
    // 150 BPM -> 400ms exact beat starting at t = 1.75s across 30.8s loop
    const loopT = t % 30.8;

    if (loopT < 1.75) {
      const readyTilt = 82 + Math.round(Math.sin(loopT * 5) * 6);
      return {
        trackId: 'uploaded_video',
        moveLabel: 'INTRO STANCE',
        sectionLabel: 'WAITING FOR 1.8s DROP',
        dir: 'STOP',
        leftMotor: 0,
        rightMotor: 0,
        pan: 90,
        tilt: readyTilt,
        beatStep: 0,
      };
    }

    const beatIdx = Math.floor((loopT - 1.75) / 0.4); // 400ms per beat = 150 BPM
    const isEvenBeat = beatIdx % 2 === 0;

    // 1.75s - 9.80s: "Saste nashe" groove
    if (loopT < 9.8) {
      const m = beatIdx % 4;
      const moves: Array<{ label: string; dir: HardwareDirection; l: number; r: number }> = [
        { label: 'BEAT FWD', dir: 'FORWARD', l: 205, r: 205 },
        { label: 'BEAT BACK', dir: 'BACKWARD', l: -200, r: -200 },
        { label: 'SNAP SPIN L', dir: 'LEFT', l: -210, r: 210 },
        { label: 'SNAP SPIN R', dir: 'RIGHT', l: 210, r: -210 },
      ];
      const cur = moves[m];
      return {
        trackId: 'uploaded_video',
        moveLabel: cur.label,
        sectionLabel: 'PART 1 • 150 BPM GROOVE',
        dir: cur.dir,
        leftMotor: cur.l,
        rightMotor: cur.r,
        pan: isEvenBeat ? 74 : 106,
        tilt: isEvenBeat ? 76 : 104,
        beatStep: beatIdx % 8,
      };
    }

    // 9.80s - 19.10s: "Kaun Kase?" rapid spin/switch section
    if (loopT < 19.1) {
      const m = beatIdx % 6;
      const moves: Array<{ label: string; dir: HardwareDirection; l: number; r: number }> = [
        { label: 'SPIN LEFT', dir: 'LEFT', l: -230, r: 230 },
        { label: 'PUNCH FWD', dir: 'FORWARD', l: 225, r: 225 },
        { label: 'SPIN RIGHT', dir: 'RIGHT', l: 230, r: -230 },
        { label: 'PULL BACK', dir: 'BACKWARD', l: -220, r: -220 },
        { label: 'TWIST LEFT', dir: 'LEFT', l: -225, r: 225 },
        { label: 'TWIST RIGHT', dir: 'RIGHT', l: 225, r: -225 },
      ];
      const cur = moves[m];
      return {
        trackId: 'uploaded_video',
        moveLabel: cur.label,
        sectionLabel: 'PART 2 • KAUN KASE SWITCH',
        dir: cur.dir,
        leftMotor: cur.l,
        rightMotor: cur.r,
        pan: isEvenBeat ? 58 : 122,
        tilt: isEvenBeat ? 72 : 108,
        beatStep: beatIdx % 8,
      };
    }

    // 19.10s - 22.40s: "Brain ki battiya" buildup
    if (loopT < 22.4) {
      const progress = (loopT - 19.1) / 3.3;
      return {
        trackId: 'uploaded_video',
        moveLabel: isEvenBeat ? 'BUILDUP CREEP FWD' : 'BUILDUP BACK',
        sectionLabel: 'PRE-DROP BUILDUP',
        dir: isEvenBeat ? 'FORWARD' : 'BACKWARD',
        leftMotor: isEvenBeat ? 148 : -148,
        rightMotor: isEvenBeat ? 148 : -148,
        pan: Math.round(90 + Math.sin(loopT * 6) * 25),
        tilt: Math.round(112 - progress * 44), // rising head buildup
        beatStep: beatIdx % 8,
      };
    }

    // 22.40s - 30.80s: "Loop me tune" Heavy Bass Drop — Full Send!
    const m = beatIdx % 4;
    const dropMoves: Array<{ label: string; dir: HardwareDirection; l: number; r: number }> = [
      { label: 'DROP CHARGE FWD', dir: 'FORWARD', l: 250, r: 250 },
      { label: '360 SPIN LEFT', dir: 'LEFT', l: -255, r: 255 },
      { label: 'DROP SLAM BACK', dir: 'BACKWARD', l: -250, r: -250 },
      { label: '360 SPIN RIGHT', dir: 'RIGHT', l: 255, r: -255 },
    ];
    const cur = dropMoves[m];
    return {
      trackId: 'uploaded_video',
      moveLabel: cur.label,
      sectionLabel: 'FULL BASS DROP • MAX ENERGY!',
      dir: cur.dir,
      leftMotor: cur.l,
      rightMotor: cur.r,
      pan: isEvenBeat ? 52 : 128,
      tilt: isEvenBeat ? 66 : 114,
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
    let media: HTMLMediaElement;

    if (info.mediaType === 'video' && options.videoEl) {
      media = options.videoEl;
      if (!media.src.includes(info.mediaUrl)) {
        media.src = info.mediaUrl;
      }
      media.muted = false;
      media.loop = true;
      media.currentTime = 0;
    } else {
      if (!this.audioEl) {
        this.audioEl = new Audio();
        this.audioEl.preload = 'auto';
      }
      media = this.audioEl;
      media.src = info.mediaUrl;
      media.loop = true;
      media.currentTime = 0;
    }

    this.activeMedia = media;
    this.attachAnalyser(media);

    try {
      await media.play();
    } catch {
      this.playing = false;
      return false;
    }

    const stepLoop = (nowMs: number) => {
      if (!this.playing || !this.activeMedia) return;

      const t = this.activeMedia.currentTime || 0;
      const duration = Number.isFinite(this.activeMedia.duration) ? this.activeMedia.duration : 0;

      const choreo =
        this.trackId === 'bezubaan_slowed'
          ? this.computeBezubaanSlowMo(t)
          : this.computeUploadedVideoBeat(t);

      const cmdKey =
        this.trackId === 'bezubaan_slowed'
          ? `${choreo.dir}:${choreo.leftMotor}:${choreo.rightMotor}:${Math.round(choreo.pan / 5)}:${Math.round(choreo.tilt / 5)}`
          : `${choreo.dir}:${choreo.leftMotor}:${choreo.rightMotor}:${choreo.pan}:${choreo.tilt}`;

      const changed = cmdKey !== this.lastCmdKey;
      const cmdThrottleOk = nowMs - this.lastCmdSentMs >= (this.trackId === 'bezubaan_slowed' ? 120 : 95);
      const shouldSendCommand = changed && cmdThrottleOk;

      if (shouldSendCommand) {
        this.lastCmdKey = cmdKey;
        this.lastCmdSentMs = nowMs;
      }

      // Throttle UI updates (~14 fps) + always update immediately on command change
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
    if (this.activeMedia) {
      try {
        this.activeMedia.pause();
        this.activeMedia.currentTime = 0;
      } catch {
        // Ignore
      }
      this.activeMedia = null;
    }
  }

  isPlaying() {
    return this.playing;
  }
}

export const danceAudio = new DanceAudioController();
