/**
 * iOS & Chrome Autoplay-Proof Alarm Audio Controller for SOL Study Sentinel
 * Preloads and unlocks /jaldi_hato_loop.mp3 using both Web Audio API and HTML5 Audio
 * so WebSocket-triggered intruder alerts ALWAYS play loudly on iPhone.
 */

class AlertAudioEngine {
  private audioCtx: AudioContext | null = null;
  private decodedBuffer: AudioBuffer | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private htmlAudio: HTMLAudioElement | null = null;
  private isPlaying = false;
  private isUnlocked = false;
  private isLoadingBuffer = false;

  public bindElement(el: HTMLAudioElement | null) {
    if (el) {
      this.htmlAudio = el;
      this.htmlAudio.loop = true;
      this.htmlAudio.preload = 'auto';
    }
  }

  private async ensureBufferLoaded() {
    if (this.decodedBuffer || this.isLoadingBuffer) return;
    this.isLoadingBuffer = true;
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      if (!this.audioCtx) {
        this.audioCtx = new Ctx();
      }
      const resp = await fetch('/jaldi_hato_loop.mp3');
      const arr = await resp.arrayBuffer();
      this.decodedBuffer = await this.audioCtx.decodeAudioData(arr);
    } catch {
      // Fallback to HTML5 Audio element if Web Audio decode unavailable
    } finally {
      this.isLoadingBuffer = false;
    }
  }

  public async unlock(): Promise<boolean> {
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (Ctx && !this.audioCtx) {
        this.audioCtx = new Ctx();
      }
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }
      // Play a 1-sample silent buffer to unlock iOS WebKit audio channel permanently
      if (this.audioCtx) {
        const silent = this.audioCtx.createBuffer(1, 1, 22050);
        const src = this.audioCtx.createBufferSource();
        src.buffer = silent;
        src.connect(this.audioCtx.destination);
        src.start(0);
      }

      if (!this.htmlAudio) {
        this.htmlAudio = new Audio('/jaldi_hato_loop.mp3');
        this.htmlAudio.loop = true;
        this.htmlAudio.preload = 'auto';
      }

      // Prime HTML5 audio only when not actively playing alarm
      if (!this.isPlaying && !this.isUnlocked) {
        const prevVol = this.htmlAudio.volume;
        this.htmlAudio.volume = 0;
        try {
          await this.htmlAudio.play();
          this.htmlAudio.pause();
          this.htmlAudio.currentTime = 0;
        } catch {
          // Will unlock on next direct gesture
        } finally {
          this.htmlAudio.volume = prevVol || 1;
        }
      }

      void this.ensureBufferLoaded();
      this.isUnlocked = true;
      return true;
    } catch {
      return false;
    }
  }

  public async start(): Promise<boolean> {
    if (this.isPlaying) return true;
    this.isPlaying = true;

    // 1. Try unlocked Web Audio API first (most reliable for iOS Safari / standalone PWA!)
    try {
      await this.ensureBufferLoaded();
      if (this.audioCtx && this.decodedBuffer) {
        if (this.audioCtx.state === 'suspended') {
          await this.audioCtx.resume();
        }
        if (this.audioCtx.state === 'running') {
          this.stopWebAudioNode();
          const source = this.audioCtx.createBufferSource();
          source.buffer = this.decodedBuffer;
          source.loop = true;
          source.connect(this.audioCtx.destination);
          source.start(0);
          this.activeSource = source;
          return true;
        }
      }
    } catch {
      // Fall through to HTML5 Audio element
    }

    // 2. Fallback to HTML5 <audio> element
    try {
      if (!this.htmlAudio) {
        this.htmlAudio = new Audio('/jaldi_hato_loop.mp3');
      }
      this.htmlAudio.loop = true;
      this.htmlAudio.volume = 1.0;
      this.htmlAudio.currentTime = 0;
      await this.htmlAudio.play();
      return true;
    } catch (err) {
      console.info('Alarm audio waiting for user tap to unlock:', err);
      this.isPlaying = false;
      return false;
    }
  }

  private stopWebAudioNode() {
    if (this.activeSource) {
      try {
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // Ignore already stopped
      }
      this.activeSource = null;
    }
  }

  public stop() {
    this.isPlaying = false;
    this.stopWebAudioNode();
    if (this.htmlAudio) {
      try {
        this.htmlAudio.pause();
        this.htmlAudio.currentTime = 0;
      } catch {
        // Ignore
      }
    }
  }
}

export const alertAudioEngine = new AlertAudioEngine();
