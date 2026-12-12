import { GoogleGenAI } from '@google/genai';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

export type VoiceTtsStyle = 'soft' | 'meditation' | 'normal';

export const DEFAULT_SOFT_VOICE_ID = 'FZkK3TvQ0pjyDmT8fzIW';

export type SolTtsProvider =
  | 'gemini-soft-hindi-tts'
  | 'edge-neural-hindi'
  | 'elevenlabs-soft';

interface ElevenKeySlot {
  key: string;
  cooldownUntil: number;
}

interface CachedTtsAudio {
  buffer: Buffer;
  contentType: 'audio/mpeg' | 'audio/wav';
  provider: SolTtsProvider;
  createdAt: number;
}

const AUDIO_CACHE = new Map<string, CachedTtsAudio>();
const MAX_CACHE_ENTRIES = 120;

function setAudioCache(cacheKey: string, value: CachedTtsAudio) {
  if (AUDIO_CACHE.has(cacheKey)) {
    AUDIO_CACHE.delete(cacheKey);
  } else if (AUDIO_CACHE.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = AUDIO_CACHE.keys().next().value;
    if (oldestKey) AUDIO_CACHE.delete(oldestKey);
  }
  AUDIO_CACHE.set(cacheKey, value);
}

function getOrderedElevenLabsKeys(): ElevenKeySlot[] {
  const unique = new Set<string>();
  for (const raw of [process.env.ELEVENLABS_API_KEYS, process.env.ELEVENLABS_API_KEY]) {
    if (!raw) continue;
    for (const part of raw.split(/[\s,;]+/)) {
      const clean = part.trim();
      if (clean && !clean.startsWith('""')) {
        unique.add(clean);
      }
    }
  }
  return Array.from(unique).map((key) => ({ key, cooldownUntil: 0 }));
}

function getOrderedGeminiKeys(): string[] {
  const unique = new Set<string>();
  for (const raw of [process.env.GEMINI_API_KEYS, process.env.GEMINI_API_KEY]) {
    if (!raw) continue;
    for (const part of raw.split(/[\s,;]+/)) {
      const clean = part.trim();
      if (clean && clean !== 'MY_GEMINI_API_KEY' && clean !== 'YOUR_API_KEY') {
        unique.add(clean);
      }
    }
  }
  return Array.from(unique);
}

const keyCooldowns = new Map<string, number>();

export function hasElevenLabsConfigured(): boolean {
  return getOrderedElevenLabsKeys().length > 0;
}

function escapeXmlForSsml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function pickSoftHindiNeuralVoice(text: string): string {
  // Prefer warm, clear, non-irritating Hindi/Indian voices (Swara / Neerja)
  const hasDevanagari = /[\u0900-\u097F]/.test(text);
  const hasHinglishCue =
    /\b(hai|hain|kya|kaisa|kaise|kaisi|karo|bhai|bol|haan|nahi|yaar|mast|badiya|sun|sunn|chalo|aaj|kal|mera|meri|tera|teri|sab|kuch|mill|gaya|bada|dhoond|dhundu|bhagwan|samajh|sambhal|paani|kaam|naam|jaldi|hato|yahan|wahan|abhi|baad|fir|firse|aankhein|band|shaanti|dheere|mehsoos|namaste|sir|pranav|prasad|socho|rasta|saamne|bachao|ruk|aage|peeche)\b/i.test(
      text
    );
  return hasDevanagari || hasHinglishCue ? 'hi-IN-SwaraNeural' : 'en-IN-NeerjaNeural';
}

async function synthesizeWithEdgeSoftHindi(
  text: string,
  style: VoiceTtsStyle
): Promise<CachedTtsAudio | null> {
  const primary = pickSoftHindiNeuralVoice(text);
  const voiceOrder = Array.from(
    new Set([primary, 'hi-IN-SwaraNeural', 'en-IN-NeerjaNeural', 'hi-IN-MadhurNeural'])
  );

  const safeText = escapeXmlForSsml(text);
  const rate = style === 'meditation' ? 0.82 : 0.95;
  const pitch = style === 'meditation' ? '-2Hz' : '+0Hz';

  for (const voiceName of voiceOrder) {
    const tts = new MsEdgeTTS({
      connectionTimeoutMs: 4500,
      synthesisTimeoutMs: 8000,
    });

    try {
      await tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(safeText, {
        rate,
        pitch,
        volume: '+0%',
      });

      const chunks: Buffer[] = [];
      const buffer = await new Promise<Buffer>((resolve, reject) => {
        const hardTimer = setTimeout(() => {
          reject(new Error('Edge Neural TTS timeout'));
        }, 8000);

        audioStream.on('data', (chunk: Buffer) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        audioStream.on('error', (err: any) => {
          clearTimeout(hardTimer);
          reject(err);
        });
        audioStream.on('close', () => {
          clearTimeout(hardTimer);
          resolve(Buffer.concat(chunks));
        });
        audioStream.on('end', () => {
          clearTimeout(hardTimer);
          resolve(Buffer.concat(chunks));
        });
      });

      if (buffer.length > 256) {
        return {
          buffer,
          contentType: 'audio/mpeg',
          provider: 'edge-neural-hindi',
          createdAt: Date.now(),
        };
      }
    } catch (err: any) {
      console.warn(`[SoftHindiTTS:Edge:${voiceName}] Failed:`, err?.message || err);
    } finally {
      try {
        tts.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  return null;
}

async function synthesizeWithGeminiSoftHindi(
  text: string,
  style: VoiceTtsStyle
): Promise<CachedTtsAudio | null> {
  const keys = getOrderedGeminiKeys();
  if (keys.length === 0) return null;

  const ttsModels = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
  const stylePrompt =
    style === 'meditation'
      ? 'Speak in a deeply calm, slow, soothing, whisper-soft Hindi and Hinglish meditation guide voice with gentle natural pauses. Never rush.'
      : 'Speak in a warm, soft, pleasant, non-irritating Hindi and Hinglish voice with clear, natural pronunciation and gentle conversational pacing.';

  for (const apiKey of keys) {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    for (const model of ttsModels) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7500);
      try {
        const response = await ai.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `${stylePrompt}\n\nSay naturally: ${text}`,
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: style === 'meditation' ? 'Aoede' : 'Zephyr' },
              },
            },
            abortSignal: controller.signal,
          },
        });

        clearTimeout(timer);
        const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (base64Audio) {
          const wavBuffer = Buffer.from(base64Audio, 'base64');
          if (wavBuffer.length > 256) {
            return {
              buffer: wavBuffer,
              contentType: 'audio/wav',
              provider: 'gemini-soft-hindi-tts',
              createdAt: Date.now(),
            };
          }
        }
      } catch (err: any) {
        clearTimeout(timer);
        const msg = String(err?.message || err);
        if (msg.includes('404') || msg.includes('NOT_FOUND') || msg.includes('PERMISSION_DENIED') || msg.includes('403')) {
          break;
        }
      }
    }
  }

  return null;
}

async function synthesizeWithElevenLabsSoft(
  text: string,
  style: VoiceTtsStyle
): Promise<CachedTtsAudio | null> {
  const slots = getOrderedElevenLabsKeys();
  if (slots.length === 0) return null;

  const now = Date.now();
  const ordered = [
    ...slots.filter((s) => (keyCooldowns.get(s.key) || 0) <= now),
    ...slots.filter((s) => (keyCooldowns.get(s.key) || 0) > now),
  ];

  const primaryModel = process.env.ELEVENLABS_MODEL_ID?.trim() || 'eleven_multilingual_v2';
  const voiceId = process.env.ELEVENLABS_SOFT_VOICE_ID?.trim() || process.env.ELEVENLABS_VOICE_ID?.trim() || DEFAULT_SOFT_VOICE_ID;

  for (const slot of ordered) {
    const endpoint = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(
      voiceId
    )}?optimize_streaming_latency=4&output_format=mp3_44100_128`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7500);
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'xi-api-key': slot.key,
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
        },
        body: JSON.stringify({
          text,
          model_id: primaryModel,
          voice_settings: {
            stability: 0.78,
            similarity_boost: 0.75,
            style: 0.08,
            use_speaker_boost: false,
            speed: style === 'meditation' ? 0.84 : 0.94,
          },
        }),
        signal: controller.signal,
      });

      clearTimeout(timer);
      if (!resp.ok) {
        if (resp.status === 401 || resp.status === 429 || resp.status === 402) {
          keyCooldowns.set(slot.key, Date.now() + (resp.status === 401 ? 300000 : 60000));
        }
        continue;
      }

      const buffer = Buffer.from(await resp.arrayBuffer());
      if (buffer.length > 256) {
        return {
          buffer,
          contentType: 'audio/mpeg',
          provider: 'elevenlabs-soft',
          createdAt: Date.now(),
        };
      }
    } catch {
      clearTimeout(timer);
    }
  }

  return null;
}

export async function generateBuntySpeech(
  rawText: string,
  style: VoiceTtsStyle = 'soft'
): Promise<CachedTtsAudio | null> {
  const text = rawText
    .replace(/<<<ACTION>>>[\s\S]*?<<<\/ACTION>>>/g, '')
    .replace(/<<<TRANSCRIPT>>>[\s\S]*?<<<\/TRANSCRIPT>>>/g, '')
    .replace(/[*_#`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 650);

  if (!text) return null;

  const cacheKey = `${style}:${text.toLowerCase()}`;
  const cached = AUDIO_CACHE.get(cacheKey);
  if (cached) {
    return cached;
  }

  // 1. Soft, clear Hindi Neural voice (hi-IN-SwaraNeural / en-IN-NeerjaNeural) — zero irritation, super clear Hindi pronunciation
  const edgeNeural = await synthesizeWithEdgeSoftHindi(text, style);
  if (edgeNeural) {
    setAudioCache(cacheKey, edgeNeural);
    return edgeNeural;
  }

  // 2. Warm Gemini Soft Hindi TTS fallback
  const geminiTts = await synthesizeWithGeminiSoftHindi(text, style);
  if (geminiTts) {
    setAudioCache(cacheKey, geminiTts);
    return geminiTts;
  }

  // 3. Soft-tuned ElevenLabs fallback
  const eleven = await synthesizeWithElevenLabsSoft(text, style);
  if (eleven) {
    setAudioCache(cacheKey, eleven);
    return eleven;
  }

  return null;
}
