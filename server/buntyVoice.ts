import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

export type VoiceTtsStyle = 'soft' | 'meditation' | 'normal';

export interface SynthesizedSpeech {
  buffer: Buffer;
  contentType: string;
  provider: string;
}

const EDGE_VOICE_CANDIDATES: Record<VoiceTtsStyle, Array<{ voice: string; rate: number; pitch: string }>> = {
  soft: [
    { voice: 'hi-IN-SwaraNeural', rate: 0.96, pitch: '+0Hz' },
    { voice: 'en-IN-NeerjaNeural', rate: 0.95, pitch: '+0Hz' },
  ],
  meditation: [
    { voice: 'hi-IN-SwaraNeural', rate: 0.84, pitch: '-4Hz' },
    { voice: 'en-IN-NeerjaNeural', rate: 0.84, pitch: '-4Hz' },
  ],
  normal: [
    { voice: 'hi-IN-SwaraNeural', rate: 1.0, pitch: '+0Hz' },
    { voice: 'en-IN-NeerjaNeural', rate: 1.0, pitch: '+0Hz' },
  ],
};

async function synthesizeViaEdge(
  text: string,
  voice: string,
  rate: number,
  pitch: string
): Promise<Buffer | null> {
  const tts = new MsEdgeTTS({
    connectionTimeoutMs: 6000,
    synthesisTimeoutMs: 12000,
  });

  await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
  const { audioStream } = await tts.toStream(text, { rate, pitch });

  return await new Promise<Buffer | null>((resolve) => {
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      try {
        audioStream.destroy();
      } catch {
        // Ignore
      }
      resolve(chunks.length > 0 ? Buffer.concat(chunks) : null);
    }, 10000);

    audioStream.on('data', (chunk: Buffer | Uint8Array) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    audioStream.on('end', () => {
      clearTimeout(timer);
      const out = Buffer.concat(chunks);
      resolve(out.length > 128 ? out : null);
    });
    audioStream.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
  });
}

export async function generateBuntySpeech(
  text: string,
  style: VoiceTtsStyle = 'soft'
): Promise<SynthesizedSpeech | null> {
  const clean = String(text || '')
    .replace(/[*_#`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return null;

  const candidates = EDGE_VOICE_CANDIDATES[style] || EDGE_VOICE_CANDIDATES.soft;
  for (const cfg of candidates) {
    try {
      const buffer = await synthesizeViaEdge(clean, cfg.voice, cfg.rate, cfg.pitch);
      if (buffer && buffer.length > 128) {
        return {
          buffer,
          contentType: 'audio/mpeg',
          provider: `edge-${cfg.voice}`,
        };
      }
    } catch {
      // Try next neural voice
    }
  }

  return null;
}
