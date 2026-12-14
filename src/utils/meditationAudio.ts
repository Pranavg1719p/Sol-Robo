import { MeditationEnv } from '../types';

/**
 * Natural Organic Soundscape Engine for SOL Meditation Mode
 * Pure layered natural environments (no synthetic electronic sine drones):
 * - Forest   : Stereo leaf-canopy breeze, bubbling woodland brook, gentle raindrops & natural songbirds
 * - Mountain : High alpine valley wind gusts, icy meltwater stream trickle & whisper of pine needles
 * - Beach    : Multi-band rolling ocean surf swell, fizzing wet-shoreline foam ebb & soft coastal breeze
 */
class MeditationAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeNodes: AudioNode[] = [];
  private activeTimers: ReturnType<typeof setTimeout | typeof setInterval>[] = [];
  private isPlaying = false;
  private isMuted = false;
  private currentEnv: MeditationEnv | null = null;

  private ensureCtx(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    try {
      if (!this.ctx) {
        const Ctx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (Ctx) {
          this.ctx = new Ctx();
        }
      }
      if (this.ctx && this.ctx.state !== 'running') {
        void this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  public unlock() {
    const ctx = this.ensureCtx();
    if (ctx && ctx.state !== 'running') {
      void ctx.resume().catch(() => {});
    }
  }

  /**
   * Stereo decorrelated pink/brown natural acoustic noise buffer with seamless crossfade edges.
   */
  private createNaturalStereoBuffer(
    ctx: AudioContext,
    seconds = 10,
    warmth: 'pink' | 'brown' = 'pink'
  ): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = sampleRate * seconds;
    const buffer = ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      if (warmth === 'brown') {
        let lastOut = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          lastOut = (lastOut + 0.025 * white) / 1.025;
          data[i] = lastOut * 0.42;
        }
      } else {
        let b0 = 0;
        let b1 = 0;
        let b2 = 0;
        let b3 = 0;
        let b4 = 0;
        let b5 = 0;
        let b6 = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.969 * b2 + white * 0.153852;
          b3 = 0.8665 * b3 + white * 0.3104856;
          b4 = 0.55 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.016898;
          data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.06;
          b6 = white * 0.115926;
        }
      }

      const fadeSamples = Math.min(Math.floor(sampleRate * 0.25), Math.floor(length / 8));
      for (let i = 0; i < fadeSamples; i++) {
        const t = i / fadeSamples;
        const tailIdx = length - fadeSamples + i;
        const mixed = data[i] * t + data[tailIdx] * (1 - t);
        data[i] = mixed;
        data[tailIdx] = mixed;
      }
    }

    return buffer;
  }

  private scheduleRecurring(fn: () => void, minMs: number, maxMs: number) {
    const step = () => {
      if (!this.isPlaying) return;
      fn();
      const delay = minMs + Math.random() * (maxMs - minMs);
      const t = setTimeout(step, delay);
      this.activeTimers.push(t);
    };
    const initial = setTimeout(step, 900 + Math.random() * 1400);
    this.activeTimers.push(initial);
  }

  private playWaterDroplet(ctx: AudioContext, dest: AudioNode, minHz = 700, maxHz = 1650, vol = 0.045) {
    if (!this.isPlaying || this.isMuted || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;

    const baseHz = minHz + Math.random() * (maxHz - minHz);
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseHz, now);
    osc.frequency.exponentialRampToValueAtTime(baseHz * 1.65, now + 0.055);

    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(vol * (0.6 + Math.random() * 0.5), now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);

    if (pan) {
      pan.pan.value = Math.random() * 1.4 - 0.7;
      osc.connect(g);
      g.connect(pan);
      pan.connect(dest);
    } else {
      osc.connect(g);
      g.connect(dest);
    }
    osc.start(now);
    osc.stop(now + 0.11);
  }

  private playForestBirdPhrase(ctx: AudioContext, dest: AudioNode) {
    if (!this.isPlaying || this.isMuted || ctx.state !== 'running') return;
    const notesCount = 2 + Math.floor(Math.random() * 3); // 2 to 4 gentle warble notes
    const startOffset = ctx.currentTime + 0.03;
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    const phraseFilter = ctx.createBiquadFilter();
    phraseFilter.type = 'lowpass';
    phraseFilter.frequency.value = 3400; // Warm wooden woodland distance roll-off

    if (pan) {
      pan.pan.value = Math.random() * 1.4 - 0.7;
      phraseFilter.connect(pan);
      pan.connect(dest);
    } else {
      phraseFilter.connect(dest);
    }

    const basePitch = 1750 + Math.random() * 750;
    let cursor = startOffset;

    for (let i = 0; i < notesCount; i++) {
      const dur = 0.09 + Math.random() * 0.08;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle'; // Softer organic vocal tract harmonic than raw sine

      const fStart = basePitch * (0.9 + Math.random() * 0.25);
      const fPeak = fStart * (1.14 + Math.random() * 0.22);
      const fEnd = fStart * (0.88 + Math.random() * 0.18);

      osc.frequency.setValueAtTime(fStart, cursor);
      osc.frequency.exponentialRampToValueAtTime(fPeak, cursor + dur * 0.45);
      osc.frequency.exponentialRampToValueAtTime(fEnd, cursor + dur);

      g.gain.setValueAtTime(0.0001, cursor);
      g.gain.linearRampToValueAtTime(0.024, cursor + dur * 0.25);
      g.gain.exponentialRampToValueAtTime(0.0001, cursor + dur);

      osc.connect(g);
      g.connect(phraseFilter);
      osc.start(cursor);
      osc.stop(cursor + dur + 0.02);

      cursor += dur + 0.06 + Math.random() * 0.07;
    }
  }

  public start(env: MeditationEnv, muted = false) {
    if (this.isPlaying && this.currentEnv === env && this.masterGain) {
      this.unlock();
      this.setMuted(muted);
      return;
    }

    this.stop();
    const ctx = this.ensureCtx();
    if (!ctx) return;

    this.isMuted = muted;
    this.isPlaying = true;
    this.currentEnv = env;

    try {
      const master = ctx.createGain();
      master.gain.setValueAtTime(0.0001, ctx.currentTime);
      master.gain.setTargetAtTime(muted ? 0.0001 : 0.48, ctx.currentTime, 0.7);
      master.connect(ctx.destination);
      this.masterGain = master;

      const resumeWatchdog = setInterval(() => {
        if (!this.isPlaying || !this.ctx) return;
        if (this.ctx.state !== 'running') {
          void this.ctx.resume().catch(() => {});
        }
      }, 1200);
      this.activeTimers.push(resumeWatchdog);

      const pinkBuf = this.createNaturalStereoBuffer(ctx, 10, 'pink');
      const brownBuf = this.createNaturalStereoBuffer(ctx, 12, 'brown');

      if (env === 'beach') {
        // 1. Deep Rolling Ocean Surf Body
        const deepOcean = ctx.createBufferSource();
        deepOcean.buffer = brownBuf;
        deepOcean.loop = true;

        const oceanLp = ctx.createBiquadFilter();
        oceanLp.type = 'lowpass';
        oceanLp.frequency.value = 310;
        oceanLp.Q.value = 0.6;

        const oceanGain = ctx.createGain();
        oceanGain.gain.value = 0.44;

        const waveLfo = ctx.createOscillator();
        waveLfo.type = 'sine';
        waveLfo.frequency.value = 0.105; // ~9.5s slow rolling ocean swell
        const waveCutLfo = ctx.createGain();
        waveCutLfo.gain.value = 210;
        const waveAmpLfo = ctx.createGain();
        waveAmpLfo.gain.value = 0.28;

        waveLfo.connect(waveCutLfo);
        waveCutLfo.connect(oceanLp.frequency);
        waveLfo.connect(waveAmpLfo);
        waveAmpLfo.connect(oceanGain.gain);

        deepOcean.connect(oceanLp);
        oceanLp.connect(oceanGain);
        oceanGain.connect(master);

        // 2. Receding Shoreline Sea-Foam / Wet Sand Fizz
        const foam = ctx.createBufferSource();
        foam.buffer = pinkBuf;
        foam.loop = true;

        const foamBp = ctx.createBiquadFilter();
        foamBp.type = 'bandpass';
        foamBp.frequency.value = 1550;
        foamBp.Q.value = 0.7;

        const foamGain = ctx.createGain();
        foamGain.gain.value = 0.085;

        const foamLfo = ctx.createOscillator();
        foamLfo.type = 'sine';
        foamLfo.frequency.value = 0.105;
        const foamLfoGain = ctx.createGain();
        foamLfoGain.gain.value = 0.065;
        foamLfo.connect(foamLfoGain);
        foamLfoGain.connect(foamGain.gain);

        foam.connect(foamBp);
        foamBp.connect(foamGain);
        foamGain.connect(master);

        // 3. Soft Constant Coastal Breeze
        const breeze = ctx.createBufferSource();
        breeze.buffer = pinkBuf;
        breeze.loop = true;
        const breezeLp = ctx.createBiquadFilter();
        breezeLp.type = 'lowpass';
        breezeLp.frequency.value = 480;
        const breezeGain = ctx.createGain();
        breezeGain.gain.value = 0.11;
        breeze.connect(breezeLp);
        breezeLp.connect(breezeGain);
        breezeGain.connect(master);

        deepOcean.start();
        waveLfo.start();
        foam.start(ctx.currentTime + 0.1);
        foamLfo.start(ctx.currentTime + 1.6); // Foam peaks right after wave crest!
        breeze.start();

        this.activeNodes.push(
          deepOcean,
          oceanLp,
          oceanGain,
          waveLfo,
          waveCutLfo,
          waveAmpLfo,
          foam,
          foamBp,
          foamGain,
          foamLfo,
          foamLfoGain,
          breeze,
          breezeLp,
          breezeGain
        );
      } else if (env === 'mountain') {
        // 1. Airy High-Altitude Alpine Wind Gusts
        const wind = ctx.createBufferSource();
        wind.buffer = brownBuf;
        wind.loop = true;

        const windBp = ctx.createBiquadFilter();
        windBp.type = 'bandpass';
        windBp.frequency.value = 340;
        windBp.Q.value = 0.95;

        const windGain = ctx.createGain();
        windGain.gain.value = 0.42;

        const windLfo = ctx.createOscillator();
        windLfo.type = 'sine';
        windLfo.frequency.value = 0.065; // ~15s valley breeze cycle
        const windFreqMod = ctx.createGain();
        windFreqMod.gain.value = 175;
        const windAmpMod = ctx.createGain();
        windAmpMod.gain.value = 0.16;
        windLfo.connect(windFreqMod);
        windFreqMod.connect(windBp.frequency);
        windLfo.connect(windAmpMod);
        windAmpMod.connect(windGain.gain);

        wind.connect(windBp);
        windBp.connect(windGain);
        windGain.connect(master);

        // 2. Whispering Pine Needles on Mountain Ridge
        const pine = ctx.createBufferSource();
        pine.buffer = pinkBuf;
        pine.loop = true;

        const pineBp = ctx.createBiquadFilter();
        pineBp.type = 'bandpass';
        pineBp.frequency.value = 1150;
        pineBp.Q.value = 0.75;

        const pineGain = ctx.createGain();
        pineGain.gain.value = 0.075;

        const pineLfo = ctx.createOscillator();
        pineLfo.type = 'sine';
        pineLfo.frequency.value = 0.095;
        const pineAmpMod = ctx.createGain();
        pineAmpMod.gain.value = 0.045;
        pineLfo.connect(pineAmpMod);
        pineAmpMod.connect(pineGain.gain);

        pine.connect(pineBp);
        pineBp.connect(pineGain);
        pineGain.connect(master);

        // 3. Soft Glacial Meltwater Trickle
        const trickle = ctx.createBufferSource();
        trickle.buffer = pinkBuf;
        trickle.loop = true;
        const trickleHp = ctx.createBiquadFilter();
        trickleHp.type = 'bandpass';
        trickleHp.frequency.value = 2100;
        trickleHp.Q.value = 1.2;
        const trickleGain = ctx.createGain();
        trickleGain.gain.value = 0.045;
        trickle.connect(trickleHp);
        trickleHp.connect(trickleGain);
        trickleGain.connect(master);

        wind.start();
        windLfo.start();
        pine.start();
        pineLfo.start();
        trickle.start();

        this.activeNodes.push(
          wind,
          windBp,
          windGain,
          windLfo,
          windFreqMod,
          windAmpMod,
          pine,
          pineBp,
          pineGain,
          pineLfo,
          pineAmpMod,
          trickle,
          trickleHp,
          trickleGain
        );

        // Organic snowy rock meltwater drops
        this.scheduleRecurring(() => {
          this.playWaterDroplet(ctx, master, 650, 1250, 0.028);
        }, 1600, 4600);
      } else {
        // FOREST: Rich Foliage Wind + Woodland Brook + Gentle Raindrops + Natural Multi-Note Birds
        const canopy = ctx.createBufferSource();
        canopy.buffer = pinkBuf;
        canopy.loop = true;

        const canopyBp = ctx.createBiquadFilter();
        canopyBp.type = 'bandpass';
        canopyBp.frequency.value = 680;
        canopyBp.Q.value = 0.55;

        const canopyGain = ctx.createGain();
        canopyGain.gain.value = 0.28;

        const breezeLfo = ctx.createOscillator();
        breezeLfo.type = 'sine';
        breezeLfo.frequency.value = 0.075;
        const breezeAmp = ctx.createGain();
        breezeAmp.gain.value = 0.1;
        breezeLfo.connect(breezeAmp);
        breezeAmp.connect(canopyGain.gain);

        canopy.connect(canopyBp);
        canopyBp.connect(canopyGain);
        canopyGain.connect(master);

        // Clear Forest Brook / Stream
        const brook = ctx.createBufferSource();
        brook.buffer = pinkBuf;
        brook.loop = true;

        const brookBp = ctx.createBiquadFilter();
        brookBp.type = 'bandpass';
        brookBp.frequency.value = 1650;
        brookBp.Q.value = 0.9;

        const brookGain = ctx.createGain();
        brookGain.gain.value = 0.12;

        const rippleLfo = ctx.createOscillator();
        rippleLfo.type = 'sine';
        rippleLfo.frequency.value = 0.42;
        const rippleFreqMod = ctx.createGain();
        rippleFreqMod.gain.value = 260;
        rippleLfo.connect(rippleFreqMod);
        rippleFreqMod.connect(brookBp.frequency);

        brook.connect(brookBp);
        brookBp.connect(brookGain);
        brookGain.connect(master);

        // Soft Forest Bed Warmth (earthy rustle, zero synthetic oscillator)
        const floor = ctx.createBufferSource();
        floor.buffer = brownBuf;
        floor.loop = true;
        const floorLp = ctx.createBiquadFilter();
        floorLp.type = 'lowpass';
        floorLp.frequency.value = 260;
        const floorGain = ctx.createGain();
        floorGain.gain.value = 0.16;
        floor.connect(floorLp);
        floorLp.connect(floorGain);
        floorGain.connect(master);

        canopy.start();
        breezeLfo.start();
        brook.start();
        rippleLfo.start();
        floor.start();

        this.activeNodes.push(
          canopy,
          canopyBp,
          canopyGain,
          breezeLfo,
          breezeAmp,
          brook,
          brookBp,
          brookGain,
          rippleLfo,
          rippleFreqMod,
          floor,
          floorLp,
          floorGain
        );

        // Gentle leaf water droplets
        this.scheduleRecurring(() => {
          this.playWaterDroplet(ctx, master, 820, 1750, 0.032);
        }, 900, 3200);

        // Natural forest birdsong phrases
        this.scheduleRecurring(() => {
          this.playForestBirdPhrase(ctx, master);
        }, 5200, 10800);
      }
    } catch {
      this.stop();
    }
  }

  public setMuted(muted: boolean) {
    this.isMuted = muted;
    if (!this.ctx || !this.masterGain) return;
    try {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(muted ? 0.0001 : 0.48, now, 0.18);
    } catch {
      // Ignore ramp error
    }
  }

  public stop() {
    this.isPlaying = false;
    this.currentEnv = null;
    this.activeTimers.forEach((id) => {
      clearTimeout(id as ReturnType<typeof setTimeout>);
      clearInterval(id as ReturnType<typeof setInterval>);
    });
    this.activeTimers = [];
    this.activeNodes.forEach((node) => {
      try {
        if ('stop' in node && typeof (node as AudioScheduledSourceNode).stop === 'function') {
          (node as AudioScheduledSourceNode).stop();
        }
        node.disconnect();
      } catch {
        // Ignore cleanup errors
      }
    });
    this.activeNodes = [];
    if (this.masterGain) {
      try {
        this.masterGain.disconnect();
      } catch {
        // Ignore
      }
      this.masterGain = null;
    }
  }
}

export const meditationAudio = new MeditationAudioEngine();
