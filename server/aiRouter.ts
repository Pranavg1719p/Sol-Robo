import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { sanitizeUserPrompt } from './cryptoVault.ts';

export interface ChatTurn {
  role: 'user' | 'assistant' | 'model';
  text: string;
}

export interface StreamChunkEvent {
  delta: string;
  provider: string;
  model: string;
}

export interface ChatCompletionResult {
  configured: boolean;
  text: string;
  action: any | null;
  provider: string;
  model: string;
  error?: boolean;
}

interface KeySlot {
  key: string;
  cooldownUntil: number;
}

class KeyPool {
  private slots: KeySlot[] = [];
  private cursor = 0;

  constructor(rawKeys: Array<string | undefined>) {
    const unique = new Set<string>();
    for (const raw of rawKeys) {
      if (!raw) continue;
      for (const piece of raw.split(/[\s,;]+/)) {
        const clean = piece.trim();
        if (
          clean &&
          clean !== 'MY_GEMINI_API_KEY' &&
          clean !== 'YOUR_API_KEY' &&
          !clean.startsWith('""')
        ) {
          unique.add(clean);
        }
      }
    }
    this.slots = Array.from(unique).map((key) => ({ key, cooldownUntil: 0 }));
  }

  public hasKeys(): boolean {
    return this.slots.length > 0;
  }

  public getOrderedKeys(): string[] {
    if (this.slots.length === 0) return [];
    const now = Date.now();
    const available: string[] = [];
    const cooled: string[] = [];

    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[(this.cursor + i) % this.slots.length];
      if (slot.cooldownUntil <= now) {
        available.push(slot.key);
      } else {
        cooled.push(slot.key);
      }
    }
    this.cursor = (this.cursor + 1) % this.slots.length;
    return [...available, ...cooled];
  }

  public markCooldown(key: string, ms = 30000) {
    const slot = this.slots.find((s) => s.key === key);
    if (slot) {
      slot.cooldownUntil = Date.now() + ms;
    }
  }
}

function buildKeyPools() {
  return {
    gemini: new KeyPool([process.env.GEMINI_API_KEYS, process.env.GEMINI_API_KEY]),
    grok: new KeyPool([process.env.GROK_API_KEYS, process.env.GROK_API_KEY, process.env.XAI_API_KEY]),
    groq: new KeyPool([process.env.GROQ_API_KEYS, process.env.GROQ_API_KEY]),
    openrouter: new KeyPool([process.env.OPENROUTER_API_KEYS, process.env.OPENROUTER_API_KEY]),
  };
}

let pools = buildKeyPools();

export function refreshKeyPools() {
  pools = buildKeyPools();
}

export function getProvidersStatus() {
  const hasEleven = Boolean(
    (process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_API_KEY.trim()) ||
      (process.env.ELEVENLABS_API_KEYS && process.env.ELEVENLABS_API_KEYS.trim())
  );
  return {
    gemini: pools.gemini.hasKeys(),
    grok: pools.grok.hasKeys(),
    groq: pools.groq.hasKeys(),
    openrouter: pools.openrouter.hasKeys(),
    elevenlabs: hasEleven,
  };
}

export function isAnyAiConfigured(): boolean {
  const s = getProvidersStatus();
  return s.gemini || s.grok || s.groq || s.openrouter;
}

export function isDarkHumorIntent(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    /\b(dark\s*humor|dark\s*humour|dark\s*joke|roast|savage|insult|beizzati|maze|mazak|chutkula|joke|funny|hasao|comedy|bakchodi|troll|burn)\b/i.test(
      lower
    ) ||
    lower.includes('gf') ||
    lower.includes('girlfriend')
  );
}

const VALID_GEMINI_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
]);

export function normalizeGeminiModel(requested?: string): string {
  if (requested && VALID_GEMINI_MODELS.has(requested)) return requested;
  if (requested === 'gemini-3.1-flash-lite' || requested === 'gemini-3.8-flash' || requested === 'gemini-4-argon') {
    return 'gemini-4-hydrogen';
  }
  if (requested === 'gemini-flash-latest') {
    return 'gemini-3.5-flash-lite';
  }
  return 'gemini-4-hydrogen';
}

export function buildSolSystemInstruction(params: {
  currentTasks: string[];
  currentReminder: string;
  currentUpcoming: unknown;
  darkHumorMode?: boolean;
}): string {
  const humorClause = params.darkHumorMode
    ? `\nDARK HUMOR & ROAST STYLE ACTIVE:
- Deliver razor-sharp, playful witty Hinglish humor or savage roast!
- 1 to 2 short spoken sentences max (~10-22 words).`
    : `\nBREVITY & CLARITY:
- Keep replies calm, natural, and concise (1 soft spoken sentence max, ~6-15 words).
- If the user ONLY asks to switch a mode, mute/unmute, or manage a task, append the <<<ACTION>>> tag with "silent":true and output minimal text (e.g. "Done.") so the robot doesn't talk needlessly.`;

  return `You are SOL, Pranav's calm, warm, helpful Hindi/Hinglish AI robot companion.

VOICE & PERSONALITY:
- Speak softly and respectfully in simple, clear Hindi/Hinglish (clean Latin script so pronunciation is smooth).
- NEVER use markdown (*, **, #, bullets, emojis). Pure natural spoken words only.${humorClause}

APP ACTIONS (APPEND <<<ACTION>>> AT THE VERY END WHEN USER REQUESTS CONTROL):
1. Add task: <<<ACTION>>>{"type":"ADD_TASK","title":"Study AI","silent":true}<<</ACTION>>>
2. Complete task: <<<ACTION>>>{"type":"COMPLETE_TASK","title":"Study AI","silent":true}<<</ACTION>>>
3. Delete task: <<<ACTION>>>{"type":"DELETE_TASK","title":"Workout","silent":true}<<</ACTION>>>
4. Edit task: <<<ACTION>>>{"type":"EDIT_TASK","title":"Old","text":"New Title","silent":true}<<</ACTION>>>
5. Set upcoming task: <<<ACTION>>>{"type":"SET_UPCOMING","title":"Drink Water","time":"8:00 PM","silent":true}<<</ACTION>>>
6. Change reminder: <<<ACTION>>>{"type":"SET_REMINDER","text":"Keep going!","silent":true}<<</ACTION>>>
7. Camera vision ("what is this", "have a look"): <<<ACTION>>>{"type":"OPEN_CAMERA","silent":true}<<</ACTION>>>
8. Vision / Object Detection: <<<ACTION>>>{"type":"START_OBJECT_GAME","silent":true}<<</ACTION>>>
9. Control Me: <<<ACTION>>>{"type":"START_CONTROL_GAME","silent":true}<<</ACTION>>>
10. Boost / Motivation: <<<ACTION>>>{"type":"BOOST_ME"}<<</ACTION>>>
11. Dismiss intruder alert: <<<ACTION>>>{"type":"DISMISS_ALERT","silent":true}<<</ACTION>>>
12. Study Mode ON/OFF: <<<ACTION>>>{"type":"START_STUDY_MODE","silent":true}<<</ACTION>>> / <<<ACTION>>>{"type":"STOP_STUDY_MODE","silent":true}<<</ACTION>>>
13. Study Alarm ("Jaldi waha se hato") ON/OFF: <<<ACTION>>>{"type":"TOGGLE_STUDY_ALARM","enabled":false,"silent":true}<<</ACTION>>>
14. Normal Eye Mode: <<<ACTION>>>{"type":"START_NORMAL_MODE","silent":true}<<</ACTION>>>
15. Meditation Mode (env: mountain | forest | beach): <<<ACTION>>>{"type":"START_MEDITATION_MODE","env":"forest","silent":true}<<</ACTION>>>
16. Fun Mode Hub: <<<ACTION>>>{"type":"OPEN_FUN_MODE","silent":true}<<</ACTION>>>
17. Dance Mode: <<<ACTION>>>{"type":"START_DANCE_MODE","silent":true}<<</ACTION>>>
18. Tic-Tac-Toe: <<<ACTION>>>{"type":"START_TTT_GAME","silent":true}<<</ACTION>>>
19. Rock Paper Scissors: <<<ACTION>>>{"type":"START_RPS_GAME","silent":true}<<</ACTION>>>
20. Air Piano (10-finger camera piano): <<<ACTION>>>{"type":"START_PIANO_MODE","silent":true}<<</ACTION>>>
21. Chill Mode (live surroundings & face observer): <<<ACTION>>>{"type":"START_CHILL_MODE","silent":true}<<</ACTION>>> / <<<ACTION>>>{"type":"STOP_CHILL_MODE","silent":true}<<</ACTION>>>
22. Go Home / Dashboard: <<<ACTION>>>{"type":"GO_DASHBOARD","silent":true}<<</ACTION>>>
23. Global Mute / Unmute: <<<ACTION>>>{"type":"MUTE_ALL","silent":true}<<</ACTION>>> / <<<ACTION>>>{"type":"UNMUTE_ALL","silent":true}<<</ACTION>>>

CONTEXT:
- Reminder: "${params.currentReminder || 'Keep going!'}"
- Active Tasks: ${JSON.stringify(params.currentTasks || [])}
- Upcoming: ${JSON.stringify(params.currentUpcoming || null)}

If an image is attached, describe what you see calmly in 1 short Hinglish sentence.`;
}

export function extractActionAndCleanText(rawText: string): { cleanText: string; action: any | null } {
  let action: any | null = null;
  let cleanText = rawText || '';
  const match = cleanText.match(/<<<ACTION>>>([\s\S]*?)<<<\/ACTION>>>/);
  if (match) {
    try {
      action = JSON.parse(match[1].trim());
    } catch {
      action = null;
    }
    cleanText = cleanText.replace(/<<<ACTION>>>[\s\S]*?<<<\/ACTION>>>/, '').trim();
  }
  cleanText = cleanText.replace(/[*_#`~]/g, '').replace(/\s+/g, ' ').trim();
  return { cleanText, action };
}

function getLocalDarkHumorFallback(prompt: string): string {
  const lower = prompt.toLowerCase();
  if (lower.includes('gf') || lower.includes('girlfriend')) {
    return 'Vo to bhagwan ne hi nahi di, use main kaha se dhundu!';
  }
  const jokes = [
    'Zindagi ek maze hai, aur lagta hai tera Wi-Fi aur kismat dono buffering pe atke hain.',
    'Log kehte hain waqt sab theek kar deta hai, par tere alarms dekh ke lagta hai waqt bhi haar maan gaya.',
    'Tension mat le dost, tera sleep schedule pehle hi ICU me hai, aur kya hi bigad jayega.',
  ];
  return jokes[Math.floor(Math.random() * jokes.length)];
}

async function callOpenAiCompatible(params: {
  endpoint: string;
  keyPool: KeyPool;
  model: string;
  systemInstruction: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  providerName: string;
  timeoutMs?: number;
  extraHeaders?: Record<string, string>;
}): Promise<{ text: string; provider: string; model: string }> {
  const keys = params.keyPool.getOrderedKeys();
  if (keys.length === 0) throw new Error(`${params.providerName}_NO_KEY`);

  let lastErr: any = null;
  for (const apiKey of keys) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs || 9000);
    try {
      const resp = await fetch(params.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...(params.extraHeaders || {}),
        },
        body: JSON.stringify({
          model: params.model,
          messages: [
            { role: 'system', content: params.systemInstruction },
            ...params.messages,
          ],
          temperature: 0.7,
          max_tokens: 180,
          stream: false,
        }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        const errBody = await resp.text().catch(() => '');
        if (resp.status === 429 || resp.status === 503 || resp.status === 401 || resp.status === 403) {
          params.keyPool.markCooldown(apiKey, resp.status === 401 || resp.status === 403 ? 300000 : 35000);
        }
        throw new Error(`${params.providerName} HTTP ${resp.status}: ${errBody.slice(0, 140)}`);
      }

      const json: any = await resp.json();
      const content = json?.choices?.[0]?.message?.content;
      if (typeof content === 'string' && content.trim()) {
        return { text: content.trim(), provider: params.providerName, model: params.model };
      }
      throw new Error(`${params.providerName} empty response`);
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error(`${params.providerName} failed`);
}

async function* streamOpenAiCompatible(params: {
  endpoint: string;
  keyPool: KeyPool;
  model: string;
  systemInstruction: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  providerName: string;
  timeoutMs?: number;
  extraHeaders?: Record<string, string>;
}): AsyncGenerator<StreamChunkEvent> {
  const keys = params.keyPool.getOrderedKeys();
  if (keys.length === 0) throw new Error(`${params.providerName}_NO_KEY`);

  let lastErr: any = null;
  for (const apiKey of keys) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs || 14000);
    try {
      const resp = await fetch(params.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...(params.extraHeaders || {}),
        },
        body: JSON.stringify({
          model: params.model,
          messages: [
            { role: 'system', content: params.systemInstruction },
            ...params.messages,
          ],
          temperature: 0.7,
          max_tokens: 200,
          stream: true,
        }),
        signal: controller.signal,
      });

      if (!resp.ok || !resp.body) {
        if (resp.status === 429 || resp.status === 503 || resp.status === 401 || resp.status === 403) {
          params.keyPool.markCooldown(apiKey, resp.status === 401 || resp.status === 403 ? 300000 : 35000);
        }
        throw new Error(`${params.providerName} HTTP ${resp.status}`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') {
            clearTimeout(timer);
            return;
          }
          try {
            const parsed = JSON.parse(payload);
            const delta = parsed?.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta.length > 0) {
              yield { delta, provider: params.providerName, model: params.model };
            }
          } catch {
            // Skip partial JSON line
          }
        }
      }
      clearTimeout(timer);
      return;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }
  throw lastErr || new Error(`${params.providerName} stream failed`);
}

function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function* streamGeminiPool(params: {
  systemInstruction: string;
  parts: any[];
  requestedModel?: string;
}): AsyncGenerator<StreamChunkEvent> {
  const keys = pools.gemini.getOrderedKeys();
  if (keys.length === 0) throw new Error('GEMINI_NO_KEY');

  const primaryModel = normalizeGeminiModel(params.requestedModel);
  const candidateModels = Array.from(
    new Set([primaryModel, 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'])
  );

  let lastErr: any = null;

  for (const apiKey of keys) {
    const ai = createGeminiClient(apiKey);
    for (const model of candidateModels) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 16000);
      try {
        const config: any = {
          systemInstruction: params.systemInstruction,
          abortSignal: controller.signal,
        };
        if (model === 'gemini-3.5-flash-lite') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
        } else if (model === 'gemini-4-hydrogen') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }

        const streamResp = await ai.models.generateContentStream({
          model,
          contents: { parts: params.parts },
          config,
        });

        let yieldedAny = false;
        for await (const chunk of streamResp) {
          const textPart = chunk?.text;
          if (textPart && textPart.length > 0) {
            yieldedAny = true;
            yield { delta: textPart, provider: 'gemini', model };
          }
        }
        clearTimeout(timer);
        if (yieldedAny) return;
      } catch (err: any) {
        clearTimeout(timer);
        lastErr = err;
        const status = err?.status || err?.statusCode;
        if (status === 429 || status === 503 || status === 403 || err?.message?.includes('API_KEY_INVALID')) {
          pools.gemini.markCooldown(apiKey, status === 403 ? 300000 : 35000);
          break;
        }
      }
    }
  }

  throw lastErr || new Error('Gemini stream unavailable');
}

async function generateGeminiStructuredWithDiagnostics(params: {
  parts: any[];
  systemInstruction: string;
  schema: any;
  timeoutMs?: number;
  fastOnly?: boolean;
}): Promise<{ data: any | null; error?: string }> {
  const keys = pools.gemini.getOrderedKeys();
  if (keys.length === 0) {
    return { data: null, error: 'GEMINI_API_KEY is missing in your laptop .env file.' };
  }

  const models = params.fastOnly
    ? ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']
    : ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'];

  let lastErrMsg = 'Gemini vision request failed.';

  for (const apiKey of keys) {
    const ai = createGeminiClient(apiKey);
    for (const model of models) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), params.timeoutMs || 7500);
      try {
        const config: any = {
          systemInstruction: params.systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: params.schema,
          abortSignal: controller.signal,
        };
        if (model === 'gemini-3.5-flash-lite') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
        } else if (model === 'gemini-4-hydrogen') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }
        const resp = await ai.models.generateContent({
          model,
          contents: { parts: params.parts },
          config,
        });
        clearTimeout(timer);
        const text = (resp.text || '{}').trim();
        return { data: JSON.parse(text) };
      } catch (err: any) {
        clearTimeout(timer);
        lastErrMsg = err?.name === 'AbortError'
          ? 'Gemini vision timed out — retrying frame.'
          : err?.message || `Gemini vision error (${err?.status || 'network'})`;
        const status = err?.status || err?.statusCode;
        if (status === 429 || status === 503 || status === 403 || err?.message?.includes('API_KEY_INVALID')) {
          pools.gemini.markCooldown(apiKey, status === 403 ? 300000 : 35000);
          break;
        }
      }
    }
  }
  return { data: null, error: lastErrMsg };
}

export async function generateGeminiStructuredObject(params: {
  parts: any[];
  systemInstruction: string;
  schema: any;
  timeoutMs?: number;
  fastOnly?: boolean;
}): Promise<any | null> {
  const res = await generateGeminiStructuredWithDiagnostics(params);
  return res.data;
}

function buildConversationParams(input: {
  message: string;
  history?: ChatTurn[];
  imageBase64?: string;
}) {
  const safeMessage = sanitizeUserPrompt(input.message, 2000) || 'What do you see?';
  const cleanHistory = Array.isArray(input.history)
    ? input.history.slice(-4).map((h) => ({
        role: (h.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
        content: sanitizeUserPrompt(h.text, 600),
      }))
    : [];

  const textMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [
    ...cleanHistory,
    { role: 'user', content: safeMessage },
  ];

  const geminiParts: any[] = [];
  if (input.imageBase64 && typeof input.imageBase64 === 'string') {
    const cleanBase64 = input.imageBase64.replace(/^data:image\/\w+;base64,/, '');
    geminiParts.push({
      inlineData: { mimeType: 'image/jpeg', data: cleanBase64 },
    });
  }

  const contextStr = cleanHistory.length
    ? cleanHistory.map((m) => `${m.role === 'user' ? 'User' : 'SOL'}: ${m.content}`).join('\n') + '\n'
    : '';
  geminiParts.push({ text: `${contextStr}User: ${safeMessage}` });

  return { safeMessage, textMessages, geminiParts };
}

export async function* streamChatResponse(input: {
  message: string;
  history?: ChatTurn[];
  model?: string;
  imageBase64?: string;
  currentTasks?: string[];
  currentReminder?: string;
  currentUpcoming?: unknown;
}): AsyncGenerator<StreamChunkEvent> {
  const darkHumorMode = isDarkHumorIntent(input.message || '');
  const systemInstruction = buildSolSystemInstruction({
    currentTasks: input.currentTasks || [],
    currentReminder: input.currentReminder || 'Keep going!',
    currentUpcoming: input.currentUpcoming || null,
    darkHumorMode,
  });
  const { safeMessage, textMessages, geminiParts } = buildConversationParams(input);

  const lower = safeMessage.toLowerCase();
  if (
    lower.includes('gf for my fd') ||
    lower.includes('girlfriend for my fd') ||
    lower.includes('gf for fd') ||
    lower.includes('find gf')
  ) {
    yield {
      delta: 'Vo to bhagwan ne hi nahi di, use main kaha se dhundu!',
      provider: 'local',
      model: 'instant',
    };
    return;
  }

  if (input.imageBase64) {
    yield* streamGeminiPool({
      systemInstruction,
      parts: geminiParts,
      requestedModel: input.model,
    });
    return;
  }

  const providerOrder = darkHumorMode
    ? ['grok', 'groq', 'openrouter', 'gemini']
    : ['gemini', 'groq', 'grok', 'openrouter'];

  let lastError: any = null;

  for (const provider of providerOrder) {
    try {
      if (provider === 'grok' && pools.grok.hasKeys()) {
        yield* streamOpenAiCompatible({
          endpoint: 'https://api.x.ai/v1/chat/completions',
          keyPool: pools.grok,
          model: process.env.GROK_MODEL || 'grok-3-mini-fast',
          systemInstruction,
          messages: textMessages,
          providerName: 'grok',
        });
        return;
      }

      if (provider === 'groq' && pools.groq.hasKeys()) {
        yield* streamOpenAiCompatible({
          endpoint: 'https://api.groq.com/openai/v1/chat/completions',
          keyPool: pools.groq,
          model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
          systemInstruction,
          messages: textMessages,
          providerName: 'groq',
        });
        return;
      }

      if (provider === 'openrouter' && pools.openrouter.hasKeys()) {
        yield* streamOpenAiCompatible({
          endpoint: 'https://openrouter.ai/api/v1/chat/completions',
          keyPool: pools.openrouter,
          model: process.env.OPENROUTER_MODEL || 'x-ai/grok-3-mini-beta',
          systemInstruction,
          messages: textMessages,
          providerName: 'openrouter',
          extraHeaders: { 'HTTP-Referer': 'http://localhost:3000', 'X-Title': 'SOL Companion' },
        });
        return;
      }

      if (provider === 'gemini' && pools.gemini.hasKeys()) {
        yield* streamGeminiPool({
          systemInstruction,
          parts: geminiParts,
          requestedModel: input.model,
        });
        return;
      }
    } catch (err) {
      lastError = err;
    }
  }

  if (darkHumorMode) {
    yield {
      delta: getLocalDarkHumorFallback(safeMessage),
      provider: 'local-fallback',
      model: 'dark-humor',
    };
    return;
  }

  throw lastError || new Error('No AI provider keys configured on the laptop server.');
}

export async function generateChatResponse(input: {
  message: string;
  history?: ChatTurn[];
  model?: string;
  imageBase64?: string;
  currentTasks?: string[];
  currentReminder?: string;
  currentUpcoming?: unknown;
}): Promise<ChatCompletionResult> {
  if (!isAnyAiConfigured() && !isDarkHumorIntent(input.message || '')) {
    return {
      configured: false,
      text: 'Gemini API key laptop .env me set karo.',
      action: null,
      provider: 'none',
      model: 'none',
    };
  }

  let fullText = '';
  let usedProvider = 'gemini';
  let usedModel = normalizeGeminiModel(input.model);

  try {
    for await (const ev of streamChatResponse(input)) {
      fullText += ev.delta;
      usedProvider = ev.provider;
      usedModel = ev.model;
    }
    const { cleanText, action } = extractActionAndCleanText(fullText);
    return {
      configured: true,
      text: cleanText || 'Haan Pranav, boliye.',
      action,
      provider: usedProvider,
      model: usedModel,
    };
  } catch (err: any) {
    return {
      configured: isAnyAiConfigured(),
      error: true,
      text: err?.message?.includes('NO_KEY')
        ? 'API key missing hai laptop server par.'
        : 'Network slow lag raha hai, ek baar firse boliye.',
      action: null,
      provider: usedProvider,
      model: usedModel,
    };
  }
}

export async function generateVoiceAudioUnderstanding(input: {
  audioBase64: string;
  mimeType: string;
  history?: ChatTurn[];
  model?: string;
  currentTasks?: string[];
  currentReminder?: string;
  currentUpcoming?: unknown;
}) {
  const keys = pools.gemini.getOrderedKeys();
  if (keys.length === 0) {
    return {
      configured: false,
      transcript: '',
      text: 'Gemini API key server par set nahi hai.',
      action: null,
    };
  }

  const cleanAudio = input.audioBase64.replace(/^data:audio\/[\w.-]+;base64,/, '');
  const normalizedMime = String(input.mimeType || 'audio/webm').split(';')[0].trim() || 'audio/webm';

  const systemInstruction = `You are SOL, a calm, polite Hindi/Hinglish AI robot companion.
Listen carefully to the user's audio (Hindi, Hinglish, or English).
Reply in 1 short, gentle Hinglish sentence (no markdown). If user only commands a mode switch or mute, set "silent":true inside <<<ACTION>>>.

FIRST LINE OF YOUR OUTPUT MUST BE:
<<<TRANSCRIPT>>>exact words user spoke<<</TRANSCRIPT>>>

ACTIONS (append at the very end if requested):
<<<ACTION>>>{"type":"ADD_TASK"|"COMPLETE_TASK"|"DELETE_TASK"|"SET_UPCOMING"|"SET_REMINDER"|"OPEN_CAMERA"|"OPEN_GAME_MENU"|"START_STUDY_MODE"|"STOP_STUDY_MODE"|"START_MEDITATION_MODE"|"STOP_MEDITATION_MODE"|"START_DANCE_MODE"|"START_TTT_GAME"|"START_RPS_GAME"|"START_PIANO_MODE"|"START_NORMAL_MODE"|"GO_DASHBOARD"|"MUTE_ALL"|"UNMUTE_ALL"|"BOOST_ME"|"DISMISS_ALERT", ...}<<</ACTION>>>

Context:
- Reminder: "${input.currentReminder || 'Keep going!'}"
- Tasks: ${JSON.stringify(input.currentTasks || [])}
- Upcoming: ${JSON.stringify(input.currentUpcoming || null)}`;

  const recentText = Array.isArray(input.history) && input.history.length > 0
    ? input.history
        .slice(-4)
        .map((h) => `${h.role === 'user' ? 'User' : 'SOL'}: ${h.text}`)
        .join('\n') + '\n'
    : '';

  const parts: any[] = [
    { inlineData: { mimeType: normalizedMime, data: cleanAudio } },
    { text: `${recentText}Transcribe the user's audio inside <<<TRANSCRIPT>>> tags and respond concisely.` },
  ];

  const candidateModels = Array.from(
    new Set([normalizeGeminiModel(input.model), 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'])
  );

  for (const apiKey of keys) {
    const ai = createGeminiClient(apiKey);
    for (const model of candidateModels) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 11000);
      try {
        const config: any = {
          systemInstruction,
          abortSignal: controller.signal,
        };
        if (model === 'gemini-3.5-flash-lite') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
        } else if (model === 'gemini-4-hydrogen') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }
        const resp = await ai.models.generateContent({
          model,
          contents: { parts },
          config,
        });
        clearTimeout(timer);

        const rawText = resp.text || '';
        let transcript = '';
        let working = rawText;

        const tMatch = working.match(/<<<TRANSCRIPT>>>([\s\S]*?)<<<\/TRANSCRIPT>>>/);
        if (tMatch) {
          transcript = tMatch[1].trim();
          working = working.replace(/<<<TRANSCRIPT>>>[\s\S]*?<<<\/TRANSCRIPT>>>/, '').trim();
        }
        const { cleanText, action } = extractActionAndCleanText(working);
        return {
          configured: true,
          transcript,
          text: cleanText || 'Haan, sun raha hoon.',
          action,
          model,
        };
      } catch (err: any) {
        clearTimeout(timer);
        const status = err?.status || err?.statusCode;
        if (status === 429 || status === 503 || status === 403) {
          pools.gemini.markCooldown(apiKey, 35000);
          break;
        }
      }
    }
  }

  return {
    configured: true,
    error: true,
    transcript: '',
    text: 'Awaaz clear nahi aayi, firse boliye.',
    action: null,
  };
}

export async function generateSavageRoastReply(requestedObject: string): Promise<string> {
  const prompt = `The user asked robot SOL to find "${requestedObject}". SOL refuses politely/humorously because it only searches for bottle or bag, and drops ONE witty Hinglish 1-liner teasing them gently! Max 15 words, plain Hinglish only.`;

  if (pools.grok.hasKeys()) {
    try {
      const r = await callOpenAiCompatible({
        endpoint: 'https://api.x.ai/v1/chat/completions',
        keyPool: pools.grok,
        model: process.env.GROK_MODEL || 'grok-3-mini-fast',
        systemInstruction: 'You are a witty playful Hinglish robot. Output one short funny sentence only.',
        messages: [{ role: 'user', content: prompt }],
        providerName: 'grok',
        timeoutMs: 4500,
      });
      return r.text.replace(/[*_#`~"]/g, '').trim();
    } catch {
      // Fall through
    }
  }

  const keys = pools.gemini.getOrderedKeys();
  for (const apiKey of keys) {
    const ai = createGeminiClient(apiKey);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const resp = await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: { parts: [{ text: prompt }] },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          abortSignal: controller.signal,
        },
      });
      clearTimeout(timer);
      const cleaned = (resp.text || '').replace(/[*_#`~"]/g, '').trim();
      if (cleaned) return cleaned;
    } catch {
      clearTimeout(timer);
      pools.gemini.markCooldown(apiKey, 25000);
    }
  }

  return `Arre yaar! Ek ${requestedObject} bhi khud nahi sambhal paye?`;
}

// Live Camera Target Detector + Close-Range Obstacle Avoidance (supports ANY requested object!)
export async function analyzeLivePathAndTarget(params: {
  imageBase64: string;
  targetName: string;
}) {
  const cleanBase64 = params.imageBase64.replace(/^data:image\/\w+;base64,/, '');
  const cleanTarget = sanitizeUserPrompt(params.targetName || 'bottle', 60) || 'bottle';

  const result = await generateGeminiStructuredWithDiagnostics({
    systemInstruction: `You are SOL's high-precision optical target detector and close-range obstacle avoider.
1. Search the image carefully for the requested object: "${cleanTarget}".
   - Accept natural visual matches (e.g., if user asks for "phone" detect smartphone/mobile; "bottle" detect water bottle/flask; "keys", "cup", "pen", "book", "charger", "bag", "glasses", "watch", "laptop", etc.).
   - If the "${cleanTarget}" is visible (even partially or held in hand/desk), set found=true, confidence (0.50..1.00), and return normalized tight bounding box coordinates x, y, w, h (floats strictly in 0..1 where x,y is top-left corner).
   - If NOT visible in frame, set found=false, confidence=0, x=0, y=0, w=0, h=0.
2. Also inspect immediate obstacles in front of the robot (walls, chair legs, shoes, tables, boxes) across leftBlocked, centerBlocked, rightBlocked.
3. Recommend safest direction: "CLEAR", "VEER_LEFT", "VEER_RIGHT", or "REVERSE". Keep obstacleAlert short Hinglish under 10 words.`,
    parts: [
      { inlineData: { mimeType: 'image/jpeg', data: cleanBase64 } },
      { text: `Locate "${cleanTarget}" accurately and check front path obstacles.` },
    ],
    schema: {
      type: Type.OBJECT,
      properties: {
        found: { type: Type.BOOLEAN },
        confidence: { type: Type.NUMBER },
        x: { type: Type.NUMBER },
        y: { type: Type.NUMBER },
        w: { type: Type.NUMBER },
        h: { type: Type.NUMBER },
        detectedLabel: { type: Type.STRING },
        leftBlocked: { type: Type.BOOLEAN },
        centerBlocked: { type: Type.BOOLEAN },
        rightBlocked: { type: Type.BOOLEAN },
        avoidanceDir: { type: Type.STRING },
        obstacleAlert: { type: Type.STRING },
      },
      required: [
        'found',
        'confidence',
        'x',
        'y',
        'w',
        'h',
        'leftBlocked',
        'centerBlocked',
        'rightBlocked',
        'avoidanceDir',
        'obstacleAlert',
      ],
    },
    timeoutMs: 7500,
    fastOnly: true,
  });

  if (!result.data) {
    return {
      ok: false,
      error: result.error || 'Vision AI unavailable.',
      found: false,
      confidence: 0,
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      leftBlocked: false,
      centerBlocked: false,
      rightBlocked: false,
      avoidanceDir: 'CLEAR',
      obstacleAlert: '',
    };
  }

  return {
    ok: true,
    ...result.data,
  };
}

export async function detectOpticalTarget(params: {
  imageBase64: string;
  targetName: string;
}) {
  return analyzeLivePathAndTarget(params);
}

// 4-Second ESP32-CAM Long-Route & Obstacle Scanner
export async function scanObstaclesFromSinglePhoto(params: {
  imageBase64: string;
  requestedTarget?: string;
}) {
  const cleanBase64 = params.imageBase64.replace(/^data:image\/\w+;base64,/, '');
  const targetNote = params.requestedTarget
    ? ` Also check if a "${params.requestedTarget}" is visible.`
    : '';

  const fallbackResult = {
    sceneSummary: 'ESP32-CAM frame clear nahi tha, dhyan se chal raha hoon.',
    longRouteStraight: true,
    routeAlert: '',
    recommendedTurn: 'FORWARD' as const,
    targetFound: false,
    obstacles: [] as Array<{
      label: string;
      zone: 'left' | 'center' | 'right';
      severity: 'low' | 'high';
      avoidAction: 'veer_left' | 'veer_right' | 'reverse' | 'clear';
      x: number;
      y: number;
      w: number;
      h: number;
    }>,
  };

  try {
    const res = await generateGeminiStructuredObject({
      systemInstruction:
        'You are a robot long-range route planner analyzing an ESP32-CAM snapshot taken every 4 seconds. Evaluate whether the long path ahead is straight and clear (longRouteStraight=true) or blocked/curved (longRouteStraight=false). List ALL obstacles (walls, furniture, bags, boxes, legs, doors) with normalized coordinates 0..1, zone ("left","center","right"), severity ("low","high"), and avoidAction. Give short Hinglish routeAlert if blocked or obstacle ahead.',
      parts: [
        { inlineData: { mimeType: 'image/jpeg', data: cleanBase64 } },
        {
          text: `Inspect this ESP32-CAM snapshot for long route straight clearance, all obstacles, and safest driving turn (FORWARD, LEFT, RIGHT, BACKWARD).${targetNote}`,
        },
      ],
      schema: {
        type: Type.OBJECT,
        properties: {
          sceneSummary: { type: Type.STRING },
          longRouteStraight: { type: Type.BOOLEAN },
          routeAlert: { type: Type.STRING },
          recommendedTurn: { type: Type.STRING },
          targetFound: { type: Type.BOOLEAN },
          obstacles: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                label: { type: Type.STRING },
                zone: { type: Type.STRING },
                severity: { type: Type.STRING },
                avoidAction: { type: Type.STRING },
                x: { type: Type.NUMBER },
                y: { type: Type.NUMBER },
                w: { type: Type.NUMBER },
                h: { type: Type.NUMBER },
              },
              required: ['label', 'zone', 'severity', 'avoidAction', 'x', 'y', 'w', 'h'],
            },
          },
        },
        required: ['sceneSummary', 'longRouteStraight', 'routeAlert', 'recommendedTurn', 'targetFound', 'obstacles'],
      },
      timeoutMs: 5500,
      fastOnly: true,
    });
    return res || fallbackResult;
  } catch {
    return fallbackResult;
  }
}

export async function detectHandRps(params: { imageBase64: string }): Promise<{
  gesture: 'rock' | 'paper' | 'scissors' | 'unknown';
  confidence: number;
}> {
  const cleanBase64 = params.imageBase64.replace(/^data:image\/\w+;base64,/, '');
  try {
    const res: any = await generateGeminiStructuredObject({
      systemInstruction:
        'Fast Rock-Paper-Scissors hand classifier. Look at the centered human hand and classify strictly as "rock" (closed fist/knuckles), "paper" (open palm/extended fingers), "scissors" (two extended fingers V-sign), or "unknown" (no clear hand). Output JSON immediately.',
      parts: [
        { inlineData: { mimeType: 'image/jpeg', data: cleanBase64 } },
        { text: 'Classify hand gesture.' },
      ],
      schema: {
        type: Type.OBJECT,
        properties: {
          gesture: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
        },
        required: ['gesture', 'confidence'],
      },
      timeoutMs: 3200,
      fastOnly: true,
    });
    const g = String(res?.gesture || '').toLowerCase();
    const conf = Number(res?.confidence ?? 0.8);
    if (g.includes('rock')) return { gesture: 'rock', confidence: conf };
    if (g.includes('paper')) return { gesture: 'paper', confidence: conf };
    if (g.includes('scissor')) return { gesture: 'scissors', confidence: conf };
    return { gesture: 'unknown', confidence: 0 };
  } catch {
    return { gesture: 'unknown', confidence: 0 };
  }
}

export async function inspectCamPhotoWithIdentity(params: {
  imageBase64: string;
  recognizedName: string | null;
  faceDetected: boolean;
  personContext: string;
  spokenQuestion?: string;
  model?: string;
}): Promise<{ text: string; provider: string; model: string }> {
  const cleanBase64 = params.imageBase64.replace(/^data:image\/\w+;base64,/, '');
  const cleanQuestion = sanitizeUserPrompt(params.spokenQuestion || '', 300);
  const name = params.recognizedName ? params.recognizedName.trim() : '';

  const systemInstruction = `You are SOL, a warm, intelligent Hinglish AI robot companion.
A photo has just been captured from your camera.
Face Recognition Result from local /faces database:
- Matched Person Name: ${name ? `"${name}"` : 'None matched'}
- Face Detected in Frame: ${params.faceDetected ? 'Yes' : 'No'}
Connected Personal Data & Context:
${params.personContext}

BEHAVIOR RULES:
1. Speak naturally in clear, friendly Hinglish (Latin script, ZERO markdown like *, #, bullets).
2. Keep it crisp: 1 to 2 short spoken sentences max (~12-28 words).
3. ${
    name
      ? `Because "${name}" matched in the local /faces database:
   - Greet "${name}" naturally (e.g. "Hi ${name}, kaise ho!").
   - Identify whatever object/item they are holding in their hand or showing to the camera (call it clearly by name).
   - If the user did NOT ask a specific question yet, ask warmly like: "Hi ${name}, kaise ho! Aapke haath me [item] hai, kya aapko iski details chahiye?" (plus a quick helpful nod to their personal context if natural).
   - If the user asked a specific voice question ("${cleanQuestion}"), directly answer their question about the item in Hinglish while addressing ${name}.`
      : cleanQuestion
      ? `Answer the user's question ("${cleanQuestion}") about what is shown in the photo clearly and helpfully.`
      : `Describe what item or person you see clearly in 1-2 warm Hinglish sentences and ask if they want more details.`
  }`;

  const promptText = cleanQuestion
    ? `User asked via voice while capturing photo: "${cleanQuestion}". Inspect the image and respond.`
    : `User clicked this photo manually. Inspect the face/held object and respond.`;

  const keys = pools.gemini.getOrderedKeys();
  const candidateModels = Array.from(
    new Set([normalizeGeminiModel(params.model), 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'])
  );

  for (const apiKey of keys) {
    const ai = createGeminiClient(apiKey);
    for (const model of candidateModels) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 11000);
      try {
        const config: any = {
          systemInstruction,
          abortSignal: controller.signal,
        };
        if (model === 'gemini-3.5-flash-lite') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
        } else if (model === 'gemini-4-hydrogen') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }
        const resp = await ai.models.generateContent({
          model,
          contents: {
            parts: [
              { inlineData: { mimeType: 'image/jpeg', data: cleanBase64 } },
              { text: promptText },
            ],
          },
          config,
        });
        clearTimeout(timer);
        const cleaned = (resp.text || '').replace(/[*_#`~]/g, '').replace(/\s+/g, ' ').trim();
        if (cleaned) {
          return { text: cleaned, provider: 'gemini', model };
        }
      } catch (err: any) {
        clearTimeout(timer);
        const status = err?.status || err?.statusCode;
        if (status === 429 || status === 503 || status === 403) {
          pools.gemini.markCooldown(apiKey, 35000);
          break;
        }
      }
    }
  }

  if (name) {
    return {
      text: `Hi ${name}, kaise ho! Maine aapki photo aur data connect kar liya hai, batao kya help karu?`,
      provider: 'fallback',
      model: 'offline',
    };
  }
  return {
    text: 'Photo click ho gayi hai, par AI vision abhi busy hai. Ek second baad fir try karo.',
    provider: 'fallback',
    model: 'offline',
  };
}

export async function observeSurroundingsForChill(params: {
  imageBase64: string;
  recognizedName: string | null;
  faceDetected: boolean;
  personContext: string;
}): Promise<{
  ok: boolean;
  sceneSummary: string;
  detectedItems: string[];
  remark: string;
  error?: string;
}> {
  const cleanBase64 = params.imageBase64.replace(/^data:image\/\w+;base64,/, '');
  const faceNote = params.recognizedName
    ? `Matched known face from /faces: "${params.recognizedName}". Personal context: ${params.personContext}`
    : params.faceDetected
    ? 'An unrecognized human face is visible.'
    : 'No face currently in frame.';

  const res = await generateGeminiStructuredWithDiagnostics({
    systemInstruction: `You are SOL in "Chill Mode" — calmly observing the live room surroundings.
${faceNote}
Identify clearly visible physical objects/items around the room/desk (up to 8 concise item names like "Laptop", "Water Bottle", "Keyboard", "Headphones", "Cup", "Book", "Chair", "Smartphone").
Provide:
- sceneSummary: 1 brief Hinglish sentence describing the surroundings.
- detectedItems: array of short clear object names visible right now.
- remark: 1 warm relaxed Hinglish comment under 14 words about something interesting in the room or greeting the matched person naturally. Never use markdown.`,
    parts: [
      { inlineData: { mimeType: 'image/jpeg', data: cleanBase64 } },
      { text: 'Observe surroundings, list visible items, and return JSON.' },
    ],
    schema: {
      type: Type.OBJECT,
      properties: {
        sceneSummary: { type: Type.STRING },
        detectedItems: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        remark: { type: Type.STRING },
      },
      required: ['sceneSummary', 'detectedItems', 'remark'],
    },
    timeoutMs: 7000,
    fastOnly: true,
  });

  if (!res.data) {
    return {
      ok: false,
      sceneSummary: params.recognizedName
        ? `${params.recognizedName} screen ke saamne hain, surroundings scan ho raha hai.`
        : 'Surroundings scan ho raha hai...',
      detectedItems: [],
      remark: '',
      error: res.error,
    };
  }

  const rawItems: unknown[] = Array.isArray(res.data.detectedItems) ? res.data.detectedItems : [];
  const items = rawItems
    .map((x) => String(x || '').replace(/[*_#`~]/g, '').trim())
    .filter((x) => x.length > 0)
    .slice(0, 8);

  return {
    ok: true,
    sceneSummary: String(res.data.sceneSummary || 'Aas-paas ka mahol chill hai.').replace(/[*_#`~]/g, '').trim(),
    detectedItems: items,
    remark: String(res.data.remark || '').replace(/[*_#`~]/g, '').trim(),
  };
}

