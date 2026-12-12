import { SolAction, VoiceSection } from '../types';
import { voiceController } from './speech';

export interface StreamChatOptions {
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  model?: string;
  imageBase64?: string;
  currentTasks?: string[];
  currentReminder?: string;
  currentUpcoming?: unknown;
  speakLive?: boolean;
  section?: VoiceSection;
  signal?: AbortSignal;
  onTextUpdate?: (partialText: string) => void;
  onAction?: (action: SolAction, fullText: string) => void;
  onSpeechFinished?: () => void;
}

export interface StreamChatResult {
  text: string;
  action: SolAction | null;
  provider?: string;
  model?: string;
  error?: boolean;
}

/**
 * Consumes `/api/chat/stream` SSE token-by-token and pipes spoken clauses
 * into soft Hindi TTS ONLY when needed and unmuted.
 */
export async function streamSolChat(options: StreamChatOptions): Promise<StreamChatResult> {
  const {
    message,
    history = [],
    model = 'gemini-4-hydrogen',
    imageBase64,
    currentTasks = [],
    currentReminder = '',
    currentUpcoming = null,
    speakLive = true,
    section = 'assistant',
    signal,
    onTextUpdate,
    onAction,
    onSpeechFinished,
  } = options;

  const canSpeak = speakLive && !voiceController.isSectionMuted(section);
  voiceController.unlock();

  if (canSpeak) {
    voiceController.beginStreamSpeech(onSpeechFinished, section, 'soft');
  }

  let accumulated = '';
  let spokenOffset = 0;
  let finalText = '';
  let finalAction: SolAction | null = null;
  let usedProvider = 'gemini';
  let usedModel = model;
  let hadError = false;

  const flushSpeakableClauses = (forceAll = false) => {
    if (!canSpeak) return;
    const remaining = accumulated.slice(spokenOffset);
    if (!remaining) return;

    if (forceAll) {
      if (remaining.trim()) {
        voiceController.enqueueSpeak(remaining.trim());
        spokenOffset = accumulated.length;
      }
      return;
    }

    const boundaryRegex = /([.!?,;।\n])(?=\s|$)/g;
    let lastFlushIdx = -1;
    let match: RegExpExecArray | null;
    while ((match = boundaryRegex.exec(remaining)) !== null) {
      if (match.index >= 8) {
        lastFlushIdx = match.index + 1;
      }
    }

    if (lastFlushIdx > 0) {
      const clause = remaining.slice(0, lastFlushIdx).trim();
      if (clause) {
        voiceController.enqueueSpeak(clause);
      }
      spokenOffset += lastFlushIdx;
    }
  };

  try {
    const resp = await fetch('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        history,
        model,
        imageBase64,
        currentTasks,
        currentReminder,
        currentUpcoming,
      }),
      signal,
    });

    if (!resp.ok || !resp.body) {
      throw new Error(`HTTP ${resp.status}`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });

      const lines = sseBuffer.split('\n');
      sseBuffer = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr) continue;

        try {
          const evt = JSON.parse(jsonStr);
          if (evt.done) {
            finalText = evt.text || accumulated || 'Haan, bol!';
            finalAction = evt.action || null;
            usedProvider = evt.provider || usedProvider;
            usedModel = evt.model || usedModel;
            hadError = Boolean(evt.error);

            onTextUpdate?.(finalText);
            if (finalAction) {
              onAction?.(finalAction, finalText);
            }

            if (finalAction?.silent) {
              voiceController.stop();
              onSpeechFinished?.();
            } else {
              if (accumulated.length === 0 && finalText) {
                accumulated = finalText;
              } else if (finalText.length > accumulated.length) {
                accumulated = finalText;
              }
              flushSpeakableClauses(true);
              if (canSpeak) {
                voiceController.completeStreamSpeech(onSpeechFinished);
              } else {
                onSpeechFinished?.();
              }
            }

            return {
              text: finalText,
              action: finalAction,
              provider: usedProvider,
              model: usedModel,
              error: hadError,
            };
          } else if (typeof evt.delta === 'string' && evt.delta.length > 0) {
            accumulated += evt.delta;
            usedProvider = evt.provider || usedProvider;
            usedModel = evt.model || usedModel;
            onTextUpdate?.(accumulated);
            flushSpeakableClauses(false);
          }
        } catch {
          // Ignore malformed SSE event line
        }
      }
    }

    const fallbackText = finalText || accumulated.trim() || 'Haan, bol!';
    flushSpeakableClauses(true);
    if (canSpeak) {
      voiceController.completeStreamSpeech(onSpeechFinished);
    } else {
      onSpeechFinished?.();
    }
    return { text: fallbackText, action: finalAction, provider: usedProvider, model: usedModel, error: hadError };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      if (canSpeak) voiceController.stop();
      return { text: accumulated, action: null, error: false };
    }
    const errMsg = 'Network thoda slow lag raha hai, ek second baad firse boliye.';
    onTextUpdate?.(errMsg);
    if (canSpeak) {
      voiceController.speak(errMsg, { section, onEnd: onSpeechFinished });
    } else {
      onSpeechFinished?.();
    }
    return { text: errMsg, action: null, error: true };
  }
}
