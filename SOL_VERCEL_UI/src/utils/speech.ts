import { VoiceSection } from '../types';

export type VoiceTtsStyle = 'soft' | 'meditation' | 'normal';

export interface VoiceSpeakOptions {
  section?: VoiceSection;
  style?: VoiceTtsStyle;
  onEnd?: () => void;
}

export interface MuteState {
  globalMuted: boolean;
  sectionMutes: Record<VoiceSection, boolean>;
}

const DEFAULT_SECTION_MUTES: Record<VoiceSection, boolean> = {
  dashboard: false,
  study: false,
  fun: false,
  meditation: false,
  vision: false,
  chill: false,
  assistant: false,
  normal: false,
};

const MUTE_STORAGE_KEY = 'sol_mutes_v1';

const SOFT_HINDI_VOICE_PRIORITY = [
  'swara',
  'neerja',
  'lekha',
  'kalpana',
  'aditi',
  'kajal',
  'heer',
  'veena',
  'madhur',
  'prabhat',
  'rishi',
  'hemant',
  'google hindi',
  'samantha',
];

function selectSoftHindiVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) return null;

  let bestVoice: SpeechSynthesisVoice | null = null;
  let bestScore = -1;

  for (const v of voices) {
    const nameLower = v.name.toLowerCase();
    const langLower = v.lang.toLowerCase();

    let score = 0;
    const prioIdx = SOFT_HINDI_VOICE_PRIORITY.findIndex((p) => nameLower.includes(p));
    if (prioIdx !== -1) {
      score += 120 - prioIdx * 5;
    }
    if (nameLower.includes('natural') || nameLower.includes('online')) score += 24;
    if (langLower === 'hi-in') score += 35;
    else if (langLower === 'en-in') score += 26;
    else if (langLower.startsWith('hi') || langLower.startsWith('en-')) score += 8;

    if (score > bestScore) {
      bestScore = score;
      bestVoice = v;
    }
  }

  return bestVoice || voices[0] || null;
}

export function formatSpeechText(raw: string): string {
  let clean = raw
    .replace(/<<<ACTION>>>[\s\S]*?<<<\/ACTION>>>/g, '')
    .replace(/<<<TRANSCRIPT>>>[\s\S]*?<<<\/TRANSCRIPT>>>/g, '')
    .replace(/[*_#`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!clean) return '';

  clean = clean
    .replace(/\s*\/\s*/g, ', ')
    .replace(/:\s*/g, ', ')
    .replace(/([a-zA-Z0-9])([.,!?])([A-Za-z])/g, '$1$2 $3')
    .replace(/^(Haan\s+[A-Za-z]+|Arre\s+[A-Za-z]+|Namaste|Listen|Hey\s+[A-Za-z]+|Ok|Done|Shabaash|Chalo)\s+(?![,!?])/i, '$1, ')
    .replace(/\bS\.O\.L\.?\b/g, 'Sol')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return clean;
}

function loadMuteState(): MuteState {
  if (typeof window === 'undefined') {
    return { globalMuted: false, sectionMutes: { ...DEFAULT_SECTION_MUTES } };
  }
  try {
    const raw = window.localStorage.getItem(MUTE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        globalMuted: Boolean(parsed?.globalMuted),
        sectionMutes: {
          ...DEFAULT_SECTION_MUTES,
          ...(parsed?.sectionMutes || {}),
        },
      };
    }
  } catch {
    // Ignore storage parse error
  }
  return { globalMuted: false, sectionMutes: { ...DEFAULT_SECTION_MUTES } };
}

function saveMuteState(state: MuteState) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MUTE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota error
  }
}

interface QueuedSpeechItem {
  text: string;
  section: VoiceSection;
  style: VoiceTtsStyle;
  audioPromise: Promise<ArrayBuffer | null>;
  abortController: AbortController;
  onEnd?: () => void;
}

class VoiceController {
  private synth: SpeechSynthesis | null = null;
  private softVoice: SpeechSynthesisVoice | null = null;
  private isSpeaking = false;
  private keepAliveTimer: any = null;
  private prefetchPollTimer: any = null;
  private prefetched = false;
  private audioCtx: AudioContext | null = null;
  private activeSourceNode: AudioBufferSourceNode | null = null;
  private onSpeakingStateChange?: (speaking: boolean) => void;

  private queue: QueuedSpeechItem[] = [];
  private activeQueueOnAllDone?: () => void;
  private activeSessionId = 0;
  private activeStreamSection: VoiceSection = 'dashboard';
  private activeStreamStyle: VoiceTtsStyle = 'soft';

  private muteState: MuteState = loadMuteState();
  private muteListeners = new Set<(state: MuteState) => void>();

  constructor() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      this.synth = window.speechSynthesis;
      this.prefetch();
      if (this.synth.onvoiceschanged !== undefined) {
        this.synth.onvoiceschanged = () => this.initVoices();
      }
    }
  }

  public getMuteState(): MuteState {
    return {
      globalMuted: this.muteState.globalMuted,
      sectionMutes: { ...this.muteState.sectionMutes },
    };
  }

  public subscribeMutes(listener: (state: MuteState) => void): () => void {
    this.muteListeners.add(listener);
    listener(this.getMuteState());
    return () => {
      this.muteListeners.delete(listener);
    };
  }

  private emitMuteChange() {
    saveMuteState(this.muteState);
    const snap = this.getMuteState();
    this.muteListeners.forEach((cb) => cb(snap));
  }

  public isSectionMuted(section: VoiceSection = 'dashboard'): boolean {
    return Boolean(this.muteState.globalMuted || this.muteState.sectionMutes[section]);
  }

  public setGlobalMuted(muted: boolean) {
    this.muteState = {
      ...this.muteState,
      globalMuted: Boolean(muted),
    };
    if (muted) {
      this.stop();
    }
    this.emitMuteChange();
  }

  public setSectionMuted(section: VoiceSection, muted: boolean) {
    this.muteState = {
      ...this.muteState,
      sectionMutes: {
        ...this.muteState.sectionMutes,
        [section]: Boolean(muted),
      },
    };
    if (muted && this.isSpeaking && this.activeStreamSection === section) {
      this.stop();
    }
    this.emitMuteChange();
  }

  public applyRemoteMutes(globalMuted: boolean, sectionMutes: Partial<Record<VoiceSection, boolean>>) {
    this.muteState = {
      globalMuted: Boolean(globalMuted),
      sectionMutes: {
        ...DEFAULT_SECTION_MUTES,
        ...this.muteState.sectionMutes,
        ...(sectionMutes || {}),
      },
    };
    if (this.muteState.globalMuted || this.muteState.sectionMutes[this.activeStreamSection]) {
      this.stop();
    }
    this.emitMuteChange();
  }

  public setSpeakingListener(listener: (speaking: boolean) => void) {
    this.onSpeakingStateChange = listener;
  }

  private ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    try {
      if (!this.audioCtx) {
        const Ctx =
          window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (Ctx) {
          this.audioCtx = new Ctx();
        }
      }
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume().catch(() => {});
      }
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  /** Pre-fetch speech voices & warm Web Audio Context */
  public prefetch() {
    this.initVoices();
    if (typeof window === 'undefined' || !this.synth) return;

    if (!this.prefetched) {
      this.prefetched = true;
      let attempts = 0;
      clearInterval(this.prefetchPollTimer);
      this.prefetchPollTimer = setInterval(() => {
        attempts += 1;
        this.initVoices();
        if (this.softVoice || attempts >= 15) {
          clearInterval(this.prefetchPollTimer);
          this.prefetchPollTimer = null;
        }
      }, 150);
    }
  }

  public unlock() {
    this.prefetch();
    this.ensureAudioContext();
    if (!this.synth) return;
    try {
      this.synth.resume();
    } catch {
      // Ignore
    }
  }

  private initVoices() {
    if (!this.synth) return;
    const voices = this.synth.getVoices();
    if (!voices || voices.length === 0) return;

    const chosen = selectSoftHindiVoice(voices);
    if (chosen) {
      this.softVoice = chosen;
    }
  }

  private clearKeepAlive() {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  private fetchBuntyAudio(text: string, style: VoiceTtsStyle, signal: AbortSignal): Promise<ArrayBuffer | null> {
    return fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, style }),
      signal,
    })
      .then((resp) => {
        if (!resp.ok) return null;
        return resp.arrayBuffer();
      })
      .catch(() => null);
  }

  private playViaBrowserSoftVoice(text: string, style: VoiceTtsStyle, sessionId: number, onDone: () => void) {
    if (!this.synth || this.activeSessionId !== sessionId) {
      onDone();
      return;
    }

    const utterance = new SpeechSynthesisUtterance(text);
    if (!this.softVoice) this.initVoices();

    if (this.softVoice) {
      utterance.voice = this.softVoice;
      utterance.lang = this.softVoice.lang;
    } else {
      utterance.lang = /[\u0900-\u097F]/.test(text) ? 'hi-IN' : 'en-IN';
    }

    utterance.pitch = style === 'meditation' ? 0.96 : 1.02;
    utterance.rate = style === 'meditation' ? 0.82 : 0.94;
    utterance.volume = style === 'meditation' ? 0.85 : 0.95;

    this.clearKeepAlive();
    this.keepAliveTimer = setInterval(() => {
      try {
        if (this.synth?.speaking && !this.synth?.paused) {
          this.synth.pause();
          this.synth.resume();
        }
      } catch {
        // Ignore
      }
    }, 9000);

    let finished = false;
    const safetyTimer = setTimeout(() => {
      if (!finished) finalize();
    }, Math.max(5000, text.length * 195));

    const finalize = () => {
      if (finished) return;
      finished = true;
      clearTimeout(safetyTimer);
      this.clearKeepAlive();
      onDone();
    };
    utterance.onend = finalize;
    utterance.onerror = finalize;

    try {
      this.synth.resume();
    } catch {
      // Ignore
    }
    this.synth.speak(utterance);
  }

  private async playArrayBuffer(rawBuf: ArrayBuffer, sessionId: number): Promise<boolean> {
    if (this.activeSessionId !== sessionId) return false;
    const ctx = this.ensureAudioContext();
    if (!ctx) return false;

    try {
      if (ctx.state === 'suspended') {
        await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 150))]);
      }
      if (ctx.state !== 'running' || this.activeSessionId !== sessionId) {
        return false;
      }

      const decoded = await ctx.decodeAudioData(rawBuf.slice(0));
      if (this.activeSessionId !== sessionId) return false;

      return await new Promise<boolean>((resolve) => {
        if (this.activeSessionId !== sessionId) {
          resolve(false);
          return;
        }
        const source = ctx.createBufferSource();
        source.buffer = decoded;
        source.connect(ctx.destination);
        this.activeSourceNode = source;

        const maxMs = Math.max(2500, Math.ceil(decoded.duration * 1000) + 900);
        const watchdog = setTimeout(() => {
          if (this.activeSourceNode === source) {
            this.activeSourceNode = null;
          }
          resolve(true);
        }, maxMs);

        source.onended = () => {
          clearTimeout(watchdog);
          if (this.activeSourceNode === source) {
            this.activeSourceNode = null;
          }
          resolve(true);
        };
        source.start(0);
      });
    } catch {
      return false;
    }
  }

  private setSpeaking(val: boolean) {
    if (this.isSpeaking !== val) {
      this.isSpeaking = val;
      this.onSpeakingStateChange?.(val);
    }
  }

  /** Standard soft Hindi speech respecting global + per-section mutes */
  public speak(
    text: string,
    optionsOrOnEnd?: (() => void) | VoiceSpeakOptions,
    onEndOrOptions?: (() => void) | VoiceSpeakOptions
  ) {
    const opts: VoiceSpeakOptions =
      typeof optionsOrOnEnd === 'function'
        ? { ...(typeof onEndOrOptions === 'object' ? onEndOrOptions : {}), onEnd: optionsOrOnEnd }
        : {
            ...(optionsOrOnEnd || {}),
            onEnd: optionsOrOnEnd?.onEnd || (typeof onEndOrOptions === 'function' ? onEndOrOptions : undefined),
          };

    const section: VoiceSection = opts.section || 'dashboard';
    const style: VoiceTtsStyle = opts.style || (section === 'meditation' ? 'meditation' : 'soft');
    const onEnd = opts.onEnd;

    const formatted = formatSpeechText(text);
    this.stop();

    if (!formatted || this.isSectionMuted(section)) {
      onEnd?.();
      return;
    }

    this.activeStreamSection = section;
    this.activeStreamStyle = style;
    const sessionId = ++this.activeSessionId;
    this.activeQueueOnAllDone = onEnd;

    const ac = new AbortController();
    this.queue.push({
      text: formatted,
      section,
      style,
      abortController: ac,
      audioPromise: this.fetchBuntyAudio(formatted, style, ac.signal),
    });
    void this.pumpQueue(sessionId);
  }

  /** Begin streaming clause sequence (cancels prior speech cleanly once) */
  public beginStreamSpeech(onAllDone?: () => void, section: VoiceSection = 'assistant', style: VoiceTtsStyle = 'soft') {
    this.stop();
    this.activeSessionId += 1;
    this.activeStreamSection = section;
    this.activeStreamStyle = style;
    this.activeQueueOnAllDone = onAllDone;
  }

  /** Enqueue streamed clause and immediately prefetch soft Hindi audio in parallel */
  public enqueueSpeak(clause: string) {
    if (this.isSectionMuted(this.activeStreamSection)) return;
    const formatted = formatSpeechText(clause);
    if (!formatted) return;

    const ac = new AbortController();
    this.queue.push({
      text: formatted,
      section: this.activeStreamSection,
      style: this.activeStreamStyle,
      abortController: ac,
      audioPromise: this.fetchBuntyAudio(formatted, this.activeStreamStyle, ac.signal),
    });

    if (!this.isSpeaking) {
      void this.pumpQueue(this.activeSessionId);
    }
  }

  /** Attach completion callback once SSE stream finishes */
  public completeStreamSpeech(onAllDone?: () => void) {
    if (onAllDone) {
      this.activeQueueOnAllDone = onAllDone;
    }
    if (!this.isSpeaking && this.queue.length === 0) {
      const cb = this.activeQueueOnAllDone;
      this.activeQueueOnAllDone = undefined;
      cb?.();
    }
  }

  private async pumpQueue(sessionId: number) {
    if (this.activeSessionId !== sessionId) return;

    const next = this.queue.shift();
    if (!next) {
      this.clearKeepAlive();
      this.setSpeaking(false);
      const cb = this.activeQueueOnAllDone;
      this.activeQueueOnAllDone = undefined;
      cb?.();
      return;
    }

    if (this.isSectionMuted(next.section)) {
      next.onEnd?.();
      void this.pumpQueue(sessionId);
      return;
    }

    this.setSpeaking(true);

    const buf = await next.audioPromise;
    if (this.activeSessionId !== sessionId) return;

    if (this.isSectionMuted(next.section)) {
      this.stop();
      return;
    }

    let playedViaServer = false;
    if (buf && buf.byteLength > 256) {
      playedViaServer = await this.playArrayBuffer(buf, sessionId);
    }

    if (this.activeSessionId !== sessionId) return;

    if (playedViaServer) {
      next.onEnd?.();
      void this.pumpQueue(sessionId);
    } else {
      this.playViaBrowserSoftVoice(next.text, next.style, sessionId, () => {
        if (this.activeSessionId !== sessionId) return;
        next.onEnd?.();
        void this.pumpQueue(sessionId);
      });
    }
  }

  public stop() {
    this.activeSessionId += 1;
    for (const item of this.queue) {
      try {
        item.abortController.abort();
      } catch {
        // Ignore
      }
    }
    this.queue = [];
    this.activeQueueOnAllDone = undefined;
    this.clearKeepAlive();

    if (this.activeSourceNode) {
      try {
        this.activeSourceNode.onended = null;
        this.activeSourceNode.stop();
        this.activeSourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.activeSourceNode = null;
    }

    if (this.synth) {
      try {
        this.synth.cancel();
      } catch {
        // Ignore
      }
    }

    this.setSpeaking(false);
  }

  public getSpeaking(): boolean {
    return this.isSpeaking;
  }

  public getActiveVoiceName(): string {
    return 'SOL Soft Hindi (Swara / Neerja)';
  }
}

export const voiceController = new VoiceController();

export const getMuteState = (): MuteState => voiceController.getMuteState();
export const subscribeMutes = (listener: (state: MuteState) => void): (() => void) =>
  voiceController.subscribeMutes(listener);
export const isSectionMuted = (section: VoiceSection = 'dashboard'): boolean =>
  voiceController.isSectionMuted(section);
export const setGlobalMuted = (muted: boolean): void => voiceController.setGlobalMuted(muted);
export const setSectionMuted = (section: VoiceSection, muted: boolean): void =>
  voiceController.setSectionMuted(section, muted);
export const applyRemoteMutes = (
  globalMuted: boolean,
  sectionMutes: Partial<Record<VoiceSection, boolean>>
): void => voiceController.applyRemoteMutes(globalMuted, sectionMutes);

// Web Speech Recognition tuned for Hindi + Hinglish ("en-IN")
export type SpeechResultCallback = (text: string, isFinal: boolean) => void;

export class SpeechRecognizer {
  private recognition: any = null;
  private isListening = false;
  private shouldKeepListening = false;
  private wakeWordActive = false;
  private onResultCallback?: SpeechResultCallback;
  private onErrorCallback?: (err: string) => void;
  private onStateChangeCallback?: (listening: boolean) => void;
  private restartTimer: any = null;
  private wakePauseTimer: any = null;
  private wakeFired = false;

  constructor() {
    if (typeof window !== 'undefined') {
      const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (SR) {
        this.recognition = new SR();
        this.recognition.continuous = false;
        this.recognition.interimResults = true;
        this.recognition.lang = 'en-IN';
        this.recognition.maxAlternatives = 1;

        this.recognition.onresult = (event: any) => {
          let interimTranscript = '';
          let finalTranscript = '';

          for (let i = event.resultIndex; i < event.results.length; ++i) {
            const transcript = event.results[i][0].transcript;
            if (event.results[i].isFinal) {
              finalTranscript += transcript;
            } else {
              interimTranscript += transcript;
            }
          }

          if (finalTranscript.trim()) {
            clearTimeout(this.wakePauseTimer);
            this.handleTranscript(finalTranscript.trim(), true);
          } else if (interimTranscript.trim()) {
            this.handleTranscript(interimTranscript.trim(), false);
          }
        };

        this.recognition.onerror = (event: any) => {
          const errCode = event?.error || 'unknown';
          if (errCode === 'no-speech' || errCode === 'aborted') return;
          this.isListening = false;
          this.onStateChangeCallback?.(false);
          if (errCode === 'not-allowed' || errCode === 'service-not-allowed' || errCode === 'network') {
            this.shouldKeepListening = false;
          }
          this.onErrorCallback?.(errCode);
        };

        this.recognition.onend = () => {
          clearTimeout(this.wakePauseTimer);
          this.wakeFired = false;
          this.isListening = false;
          this.onStateChangeCallback?.(false);
          if (this.shouldKeepListening && !voiceController.getSpeaking()) {
            clearTimeout(this.restartTimer);
            this.restartTimer = setTimeout(() => {
              if (this.shouldKeepListening && !this.isListening && !voiceController.getSpeaking()) {
                try {
                  this.recognition.start();
                  this.isListening = true;
                  this.onStateChangeCallback?.(true);
                } catch {
                  // Ignore
                }
              }
            }, 60);
          }
        };
      }
    }
  }

  public isSupported(): boolean {
    return Boolean(this.recognition);
  }

  public setCallbacks(
    onResult: SpeechResultCallback,
    onError?: (err: string) => void,
    onStateChange?: (listening: boolean) => void
  ) {
    this.onResultCallback = onResult;
    this.onErrorCallback = onError;
    this.onStateChangeCallback = onStateChange;
  }

  public setWakeWordActive(active: boolean) {
    this.wakeWordActive = active;
    clearTimeout(this.wakePauseTimer);
    this.wakeFired = false;
  }

  private handleTranscript(text: string, isFinal: boolean) {
    if (!this.onResultCallback) return;

    if (this.wakeWordActive) {
      const lower = text.toLowerCase().trim();
      if (
        lower.includes('game khel') ||
        lower.includes('play game') ||
        lower.includes('find gf') ||
        lower.includes('girlfriend')
      ) {
        clearTimeout(this.wakePauseTimer);
        this.onResultCallback(text, isFinal);
        return;
      }

      const solMatch = lower.match(/\b(?:hey\s+)?(?:sol|soul)\b/);
      if (solMatch && solMatch.index !== undefined) {
        const afterIndex = solMatch.index + solMatch[0].length;
        const command = text.slice(afterIndex).replace(/^[\s,.:;!?-]+/, '').trim();

        if (command) {
          clearTimeout(this.wakePauseTimer);
          this.wakeFired = false;
          this.onResultCallback(command, isFinal);
        } else if (isFinal) {
          clearTimeout(this.wakePauseTimer);
          if (!this.wakeFired) {
            this.wakeFired = true;
            this.onResultCallback('__WAKE_OPEN__', true);
          }
        } else {
          clearTimeout(this.wakePauseTimer);
          this.wakePauseTimer = setTimeout(() => {
            if (!this.wakeFired && this.wakeWordActive && this.onResultCallback) {
              this.wakeFired = true;
              this.onResultCallback('__WAKE_OPEN__', true);
            }
          }, 550);
        }
      }
    } else {
      this.onResultCallback(text, isFinal);
    }
  }

  public start(continuous = true) {
    if (!this.recognition) {
      this.onErrorCallback?.('unsupported');
      return;
    }
    this.shouldKeepListening = continuous;
    if (!this.isListening) {
      try {
        this.recognition.start();
        this.isListening = true;
        this.onStateChangeCallback?.(true);
      } catch {
        // Already started
      }
    }
  }

  public stop() {
    this.shouldKeepListening = false;
    clearTimeout(this.restartTimer);
    clearTimeout(this.wakePauseTimer);
    if (this.recognition && this.isListening) {
      try {
        this.recognition.stop();
      } catch {
        // Ignore
      }
      this.isListening = false;
      this.onStateChangeCallback?.(false);
    }
  }

  public pause() {
    clearTimeout(this.restartTimer);
    clearTimeout(this.wakePauseTimer);
    if (this.recognition && this.isListening) {
      try {
        this.recognition.stop();
      } catch {
        // Ignore
      }
      this.isListening = false;
      this.onStateChangeCallback?.(false);
    }
  }

  public resume() {
    if (this.shouldKeepListening && !this.isListening && !voiceController.getSpeaking()) {
      try {
        this.recognition.start();
        this.isListening = true;
        this.onStateChangeCallback?.(true);
      } catch {
        // Ignore
      }
    }
  }

  public getIsListening(): boolean {
    return this.isListening;
  }
}

export const speechRecognizer = new SpeechRecognizer();

export class SmartAudioRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private audioCtx: AudioContext | null = null;
  private vadRaf: number | null = null;
  private isRecording = false;
  private onLevel?: (level: number) => void;
  private onComplete?: (audioBase64: string, mimeType: string) => void;
  private onError?: (err: string) => void;

  public async start(options: {
    autoStopOnSilence?: boolean;
    onLevel?: (level: number) => void;
    onComplete: (audioBase64: string, mimeType: string) => void;
    onError?: (err: string) => void;
  }): Promise<boolean> {
    if (this.isRecording) return true;
    this.onLevel = options.onLevel;
    this.onComplete = options.onComplete;
    this.onError = options.onError;

    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        this.onError?.('Microphone recording unavailable in this browser.');
        return false;
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      this.stream = stream;

      const mimeCandidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac'];
      const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';

      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      this.recorder = recorder;
      this.chunks = [];

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          this.chunks.push(e.data);
        }
      };

      recorder.onstop = async () => {
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(this.chunks, { type: finalMime });
        this.cleanupStream();

        if (blob.size < 650) {
          this.onError?.('Awaaz clear nahi aayi, firse boliye.');
          return;
        }

        const reader = new FileReader();
        reader.onloadend = () => {
          const dataUrl = String(reader.result || '');
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          this.onComplete?.(base64, finalMime);
        };
        reader.readAsDataURL(blob);
      };

      recorder.start(80);
      this.isRecording = true;

      try {
        const Ctx =
          window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new Ctx();
        this.audioCtx = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);

        let speechDetected = false;
        let lastSpeechAt = Date.now();
        const startedAt = Date.now();

        const tick = () => {
          if (!this.isRecording) return;
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) {
            const v = (data[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / data.length);
          const normalizedLevel = Math.min(1, rms * 6);
          this.onLevel?.(normalizedLevel);

          const now = Date.now();
          if (rms > 0.025) {
            speechDetected = true;
            lastSpeechAt = now;
          }

          if (options.autoStopOnSilence) {
            if (speechDetected && now - lastSpeechAt > 480 && now - startedAt > 400) {
              this.stop();
              return;
            }
            if (!speechDetected && now - startedAt > 5000) {
              this.stop();
              return;
            }
          }

          if (now - startedAt > 11000) {
            this.stop();
            return;
          }

          this.vadRaf = requestAnimationFrame(tick);
        };
        this.vadRaf = requestAnimationFrame(tick);
      } catch {
        // Recording continues cleanly
      }

      return true;
    } catch (err: any) {
      this.cleanupStream();
      this.onError?.(err?.message || 'Microphone permission denied.');
      return false;
    }
  }

  public stop() {
    this.isRecording = false;
    if (this.vadRaf !== null) {
      cancelAnimationFrame(this.vadRaf);
      this.vadRaf = null;
    }
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        this.cleanupStream();
      }
    } else {
      this.cleanupStream();
    }
  }

  public cancel() {
    this.isRecording = false;
    this.onComplete = undefined;
    if (this.vadRaf !== null) {
      cancelAnimationFrame(this.vadRaf);
      this.vadRaf = null;
    }
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // Ignore
      }
    }
    this.cleanupStream();
  }

  private cleanupStream() {
    this.isRecording = false;
    this.onLevel?.(0);
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
  }

  public getIsRecording(): boolean {
    return this.isRecording;
  }
}

export const smartAudioRecorder = new SmartAudioRecorder();
