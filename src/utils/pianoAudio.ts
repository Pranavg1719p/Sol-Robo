export type PianoToneId = 'grand' | 'epiano' | 'synth' | 'flute';
export type PianoScaleId = 'c_major' | 'pentatonic' | 'raag' | 'chords';

export interface PianoKeyDef {
  id: string;
  label: string;
  subLabel: string;
  frequencies: number[]; // Single note [f] or chord [f1, f2, f3]
}

export interface PianoScaleDef {
  id: PianoScaleId;
  name: string;
  shortName: string;
  keys: PianoKeyDef[]; // 10 keys mapped to all 10 fingers (0..4 Left hand, 5..9 Right hand)
}

export const PIANO_SCALES: Record<PianoScaleId, PianoScaleDef> = {
  c_major: {
    id: 'c_major',
    name: 'C Major (10 Keys)',
    shortName: 'Major',
    keys: [
      { id: 'C4', label: 'C4', subLabel: 'Sa', frequencies: [261.63] },
      { id: 'D4', label: 'D4', subLabel: 'Re', frequencies: [293.66] },
      { id: 'E4', label: 'E4', subLabel: 'Ga', frequencies: [329.63] },
      { id: 'F4', label: 'F4', subLabel: 'Ma', frequencies: [349.23] },
      { id: 'G4', label: 'G4', subLabel: 'Pa', frequencies: [392.0] },
      { id: 'A4', label: 'A4', subLabel: 'Dha', frequencies: [440.0] },
      { id: 'B4', label: 'B4', subLabel: 'Ni', frequencies: [493.88] },
      { id: 'C5', label: 'C5', subLabel: 'Sa+', frequencies: [523.25] },
      { id: 'D5', label: 'D5', subLabel: 'Re+', frequencies: [587.33] },
      { id: 'E5', label: 'E5', subLabel: 'Ga+', frequencies: [659.25] },
    ],
  },
  pentatonic: {
    id: 'pentatonic',
    name: 'Pentatonic (10 Keys)',
    shortName: 'Penta',
    keys: [
      { id: 'C4', label: 'C4', subLabel: '1', frequencies: [261.63] },
      { id: 'D4', label: 'D4', subLabel: '2', frequencies: [293.66] },
      { id: 'E4', label: 'E4', subLabel: '3', frequencies: [329.63] },
      { id: 'G4', label: 'G4', subLabel: '5', frequencies: [392.0] },
      { id: 'A4', label: 'A4', subLabel: '6', frequencies: [440.0] },
      { id: 'C5', label: 'C5', subLabel: '8', frequencies: [523.25] },
      { id: 'D5', label: 'D5', subLabel: '9', frequencies: [587.33] },
      { id: 'E5', label: 'E5', subLabel: '10', frequencies: [659.25] },
      { id: 'G5', label: 'G5', subLabel: '12', frequencies: [783.99] },
      { id: 'A5', label: 'A5', subLabel: '13', frequencies: [880.0] },
    ],
  },
  raag: {
    id: 'raag',
    name: 'Raag Bhairav (10 Keys)',
    shortName: 'Raag',
    keys: [
      { id: 'C4', label: 'C4', subLabel: 'Sa', frequencies: [261.63] },
      { id: 'Db4', label: 'Db4', subLabel: 're', frequencies: [277.18] },
      { id: 'E4', label: 'E4', subLabel: 'Ga', frequencies: [329.63] },
      { id: 'F4', label: 'F4', subLabel: 'Ma', frequencies: [349.23] },
      { id: 'G4', label: 'G4', subLabel: 'Pa', frequencies: [392.0] },
      { id: 'Ab4', label: 'Ab4', subLabel: 'dha', frequencies: [415.3] },
      { id: 'B4', label: 'B4', subLabel: 'Ni', frequencies: [493.88] },
      { id: 'C5', label: 'C5', subLabel: 'Sa+', frequencies: [523.25] },
      { id: 'Db5', label: 'Db5', subLabel: 're+', frequencies: [554.37] },
      { id: 'E5', label: 'E5', subLabel: 'Ga+', frequencies: [659.25] },
    ],
  },
  chords: {
    id: 'chords',
    name: 'Pop Chords (10 Keys)',
    shortName: 'Chords',
    keys: [
      { id: 'Cmaj', label: 'C', subLabel: 'Maj', frequencies: [261.63, 329.63, 392.0] },
      { id: 'Dmin', label: 'Dm', subLabel: 'Min', frequencies: [293.66, 349.23, 440.0] },
      { id: 'Emin', label: 'Em', subLabel: 'Min', frequencies: [329.63, 392.0, 493.88] },
      { id: 'Fmaj', label: 'F', subLabel: 'Maj', frequencies: [349.23, 440.0, 523.25] },
      { id: 'Gmaj', label: 'G', subLabel: 'Maj', frequencies: [392.0, 493.88, 587.33] },
      { id: 'Amin', label: 'Am', subLabel: 'Min', frequencies: [220.0, 261.63, 329.63] },
      { id: 'Bdim', label: 'B°', subLabel: 'Dim', frequencies: [246.94, 293.66, 349.23] },
      { id: 'Cmaj7', label: 'CM7', subLabel: 'Maj7', frequencies: [261.63, 329.63, 392.0, 493.88] },
      { id: 'Fmaj7', label: 'FM7', subLabel: 'Maj7', frequencies: [174.61, 220.0, 261.63, 329.63] },
      { id: 'G7', label: 'G7', subLabel: 'Dom7', frequencies: [196.0, 246.94, 293.66, 349.23] },
    ],
  },
};

interface ActiveVoice {
  stopAt: (when: number, fadeSec: number) => void;
}

class PianoAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private activeVoices = new Map<number, ActiveVoice>();

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    try {
      if (!this.ctx) {
        const Ctx =
          window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!Ctx) return null;
        this.ctx = new Ctx();
        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -16;
        this.compressor.knee.value = 18;
        this.compressor.ratio.value = 8;
        this.compressor.attack.value = 0.004;
        this.compressor.release.value = 0.14;

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = 0.85;

        this.compressor.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);

        // Pre-bake 1.5s white noise buffer for airy flute breath chiff
        const sampleCount = Math.floor(this.ctx.sampleRate * 1.5);
        const buf = this.ctx.createBuffer(1, sampleCount, this.ctx.sampleRate);
        const ch = buf.getChannelData(0);
        for (let i = 0; i < sampleCount; i++) {
          ch[i] = Math.random() * 2 - 1;
        }
        this.noiseBuffer = buf;
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  public unlock() {
    this.ensureContext();
  }

  public triggerKey(
    slotIndex: number,
    frequencies: number[],
    tone: PianoToneId = 'grand',
    sustain = true,
    velocity = 0.9,
    octaveShift: -1 | 0 | 1 = 0
  ) {
    const ctx = this.ensureContext();
    if (!ctx || !this.compressor) return;

    const now = ctx.currentTime;
    const pitchMult = octaveShift === 1 ? 2 : octaveShift === -1 ? 0.5 : 1;
    const shiftedFreqs = frequencies.map((f) => f * pitchMult);

    const prev = this.activeVoices.get(slotIndex);
    if (prev) {
      prev.stopAt(now, 0.045);
      this.activeVoices.delete(slotIndex);
    }

    const voiceGain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';

    const oscs: AudioScheduledSourceNode[] = [];
    const perNoteGain = Math.min(0.42, (0.48 * Math.max(0.35, Math.min(1, velocity))) / Math.sqrt(shiftedFreqs.length));
    const maxDecay = sustain ? 2.1 : 1.15;

    if (tone === 'flute') {
      // Expressive Bansuri / Concert Flute with airy chiff + gentle 5.3 Hz vibrato
      const fluteDecay = sustain ? 2.5 : 1.25;
      filter.frequency.setValueAtTime(3200, now);
      filter.frequency.exponentialRampToValueAtTime(1900, now + 0.35);
      filter.Q.value = 0.6;

      voiceGain.gain.setValueAtTime(0.0001, now);
      voiceGain.gain.linearRampToValueAtTime(perNoteGain * 0.92, now + 0.048);
      voiceGain.gain.exponentialRampToValueAtTime(perNoteGain * 0.72, now + 0.25);
      voiceGain.gain.exponentialRampToValueAtTime(0.0008, now + fluteDecay);

      for (const freq of shiftedFreqs) {
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const g1 = ctx.createGain();
        const g2 = ctx.createGain();

        osc1.type = 'sine';
        osc2.type = 'triangle';
        osc1.frequency.setValueAtTime(freq, now);
        osc2.frequency.setValueAtTime(freq * 2, now);
        g1.gain.value = 0.84;
        g2.gain.value = 0.13;

        // Expressive delayed pitch vibrato LFO
        const lfo = ctx.createOscillator();
        const lfoDepth = ctx.createGain();
        lfo.type = 'sine';
        lfo.frequency.setValueAtTime(5.3, now);
        lfoDepth.gain.setValueAtTime(0.001, now);
        lfoDepth.gain.linearRampToValueAtTime(freq * 0.006, now + 0.22);
        lfo.connect(lfoDepth);
        lfoDepth.connect(osc1.frequency);
        lfoDepth.connect(osc2.frequency);

        osc1.connect(g1);
        osc2.connect(g2);
        g1.connect(filter);
        g2.connect(filter);

        osc1.start(now);
        osc2.start(now);
        lfo.start(now);
        osc1.stop(now + fluteDecay + 0.1);
        osc2.stop(now + fluteDecay + 0.1);
        lfo.stop(now + fluteDecay + 0.1);
        oscs.push(osc1, osc2, lfo);
      }

      // Soft airy breath chiff layer
      if (this.noiseBuffer) {
        const noise = ctx.createBufferSource();
        noise.buffer = this.noiseBuffer;
        noise.loop = true;

        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(Math.min(4600, shiftedFreqs[0] * 2.2), now);
        bp.Q.value = 2.4;

        const breathGain = ctx.createGain();
        breathGain.gain.setValueAtTime(0.0001, now);
        breathGain.gain.linearRampToValueAtTime(perNoteGain * 0.22, now + 0.028);
        breathGain.gain.exponentialRampToValueAtTime(perNoteGain * 0.055, now + 0.16);
        breathGain.gain.exponentialRampToValueAtTime(0.0005, now + fluteDecay);

        noise.connect(bp);
        bp.connect(breathGain);
        breathGain.connect(this.compressor);
        noise.start(now);
        noise.stop(now + fluteDecay + 0.1);
        oscs.push(noise);
      }
    } else if (tone === 'grand') {
      filter.frequency.setValueAtTime(3400, now);
      filter.frequency.exponentialRampToValueAtTime(920, now + 0.55);
      filter.Q.value = 0.7;

      voiceGain.gain.setValueAtTime(0.0001, now);
      voiceGain.gain.linearRampToValueAtTime(perNoteGain, now + 0.009);
      voiceGain.gain.exponentialRampToValueAtTime(perNoteGain * 0.48, now + 0.22);
      voiceGain.gain.exponentialRampToValueAtTime(0.0008, now + maxDecay);

      for (const freq of shiftedFreqs) {
        const partials: Array<{ mult: number; type: OscillatorType; amp: number }> = [
          { mult: 1, type: 'triangle', amp: 0.72 },
          { mult: 2, type: 'sine', amp: 0.28 },
          { mult: 3, type: 'sine', amp: 0.1 },
        ];
        for (const p of partials) {
          const osc = ctx.createOscillator();
          const pGain = ctx.createGain();
          osc.type = p.type;
          osc.frequency.setValueAtTime(freq * p.mult, now);
          pGain.gain.value = p.amp;
          osc.connect(pGain);
          pGain.connect(filter);
          osc.start(now);
          osc.stop(now + maxDecay + 0.08);
          oscs.push(osc);
        }
      }
    } else if (tone === 'epiano') {
      filter.frequency.setValueAtTime(2800, now);
      filter.frequency.exponentialRampToValueAtTime(750, now + 0.4);
      filter.Q.value = 1.2;

      voiceGain.gain.setValueAtTime(0.0001, now);
      voiceGain.gain.linearRampToValueAtTime(perNoteGain * 0.95, now + 0.006);
      voiceGain.gain.exponentialRampToValueAtTime(perNoteGain * 0.42, now + 0.35);
      voiceGain.gain.exponentialRampToValueAtTime(0.0008, now + maxDecay + 0.2);

      for (const freq of shiftedFreqs) {
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const tineGain = ctx.createGain();
        osc1.type = 'sine';
        osc1.frequency.setValueAtTime(freq, now);
        osc2.type = 'triangle';
        osc2.frequency.setValueAtTime(freq * 4, now);
        tineGain.gain.setValueAtTime(0.18, now);
        tineGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

        osc1.connect(filter);
        osc2.connect(tineGain);
        tineGain.connect(filter);

        osc1.start(now);
        osc2.start(now);
        osc1.stop(now + maxDecay + 0.25);
        osc2.stop(now + 0.16);
        oscs.push(osc1, osc2);
      }
    } else {
      filter.frequency.setValueAtTime(2600, now);
      filter.frequency.exponentialRampToValueAtTime(620, now + 0.45);
      filter.Q.value = 2.8;

      voiceGain.gain.setValueAtTime(0.0001, now);
      voiceGain.gain.linearRampToValueAtTime(perNoteGain * 0.85, now + 0.012);
      voiceGain.gain.exponentialRampToValueAtTime(0.0008, now + maxDecay * 0.85);

      for (const freq of shiftedFreqs) {
        const oscA = ctx.createOscillator();
        const oscB = ctx.createOscillator();
        oscA.type = 'sawtooth';
        oscB.type = 'triangle';
        oscA.frequency.setValueAtTime(freq, now);
        oscB.frequency.setValueAtTime(freq * 1.004, now);

        const gA = ctx.createGain();
        const gB = ctx.createGain();
        gA.gain.value = 0.42;
        gB.gain.value = 0.58;
        oscA.connect(gA);
        oscB.connect(gB);
        gA.connect(filter);
        gB.connect(filter);

        oscA.start(now);
        oscB.start(now);
        oscA.stop(now + maxDecay + 0.06);
        oscB.stop(now + maxDecay + 0.06);
        oscs.push(oscA, oscB);
      }
    }

    filter.connect(voiceGain);
    voiceGain.connect(this.compressor);

    let stopped = false;
    const activeVoice: ActiveVoice = {
      stopAt: (when: number, fadeSec: number) => {
        if (stopped) return;
        stopped = true;
        try {
          voiceGain.gain.cancelScheduledValues(when);
          const cur = Math.max(0.0005, voiceGain.gain.value);
          voiceGain.gain.setValueAtTime(cur, when);
          voiceGain.gain.exponentialRampToValueAtTime(0.0005, when + fadeSec);
          for (const osc of oscs) {
            try {
              osc.stop(when + fadeSec + 0.02);
            } catch {
              // Ignore already stopped
            }
          }
        } catch {
          // Ignore audio node teardown error
        }
      },
    };

    this.activeVoices.set(slotIndex, activeVoice);
  }

  public releaseKey(slotIndex: number, sustain: boolean) {
    if (sustain) return;
    const ctx = this.ctx;
    const voice = this.activeVoices.get(slotIndex);
    if (ctx && voice) {
      voice.stopAt(ctx.currentTime, 0.22);
      this.activeVoices.delete(slotIndex);
    }
  }

  public stopAll() {
    const ctx = this.ctx;
    const now = ctx ? ctx.currentTime : 0;
    this.activeVoices.forEach((v) => v.stopAt(now, 0.04));
    this.activeVoices.clear();
  }
}

export const pianoAudio = new PianoAudioEngine();
