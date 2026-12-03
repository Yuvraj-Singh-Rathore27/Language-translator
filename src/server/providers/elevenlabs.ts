import type { Config } from '../config';
import type { CloneTextToSpeech, SynthesizeInput } from './types';

/**
 * Languages each ElevenLabs model can speak, from the ElevenLabs models page (Nov 2026).
 * eleven_v3 / v3_conversational / v4_turbo cover 70+ languages, including Nepali.
 */
const MULTILINGUAL_V2 = ['en', 'ja', 'zh', 'de', 'hi', 'fr', 'ko', 'pt', 'it', 'es', 'id', 'nl', 'tr', 'fil', 'pl', 'sv', 'bg', 'ro', 'ar', 'cs', 'el', 'fi', 'hr', 'ms', 'sk', 'da', 'ta', 'uk', 'ru'];
const FLASH_V2_5 = [...MULTILINGUAL_V2, 'hu', 'no', 'vi'];
// Of the languages this app offers; not Odia, Sanskrit, Konkani, Kashmiri, Manipuri, Dogri, Bodo or Santali.
const BROAD = ['en', 'hi', 'bn', 'ta', 'te', 'mr', 'gu', 'kn', 'ml', 'pa', 'ur', 'ne', 'fr', 'ar', 'es', 'ja'];

const MODEL_LANGUAGES: Record<string, string[]> = {
  eleven_multilingual_v2: MULTILINGUAL_V2,
  eleven_flash_v2_5: FLASH_V2_5,
  eleven_turbo_v2_5: FLASH_V2_5,
  eleven_flash_v2: ['en'],
  eleven_turbo_v2: ['en'],
  eleven_v3: BROAD,
  eleven_v3_conversational: BROAD,
  eleven_v4_turbo: BROAD,
};

export function cloneModelSupports(model: string, language: string): boolean {
  return (MODEL_LANGUAGES[model] ?? BROAD).includes(language);
}

/** The speaker's own voice, cloned in ElevenLabs (with their consent), speaking the translation. */
export class ElevenLabsTextToSpeech implements CloneTextToSpeech {
  readonly name: string;

  constructor(
    private config: Config,
    private fetchImpl: typeof fetch = fetch,
  ) {
    this.name = `elevenlabs:${config.ELEVENLABS_MODEL}`;
  }

  supports(language: string): boolean {
    return cloneModelSupports(this.config.ELEVENLABS_MODEL, language);
  }

  async synthesize(input: SynthesizeInput): Promise<{ audio: Buffer; mimeType: string }> {
    const res = await this.request(input, '');
    return { audio: Buffer.from(await res.arrayBuffer()), mimeType: 'audio/mpeg' };
  }

  /** The MP3 as it is generated, so phones start playing the first words while the rest is made. */
  async stream(input: SynthesizeInput): Promise<{ chunks: AsyncIterable<Uint8Array>; mimeType: string }> {
    const res = await this.request(input, '/stream');
    if (!res.body) throw new Error('ElevenLabs returned no audio');
    return { chunks: res.body as unknown as AsyncIterable<Uint8Array>, mimeType: 'audio/mpeg' };
  }

  private async request(input: SynthesizeInput, path: '' | '/stream'): Promise<Response> {
    const model = this.config.ELEVENLABS_MODEL;
    const url = `${this.config.ELEVENLABS_BASE_URL}/v1/text-to-speech/${encodeURIComponent(input.voice)}${path}?output_format=mp3_44100_64`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'xi-api-key': this.config.ELEVENLABS_API_KEY ?? '', 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({
        text: input.text.slice(0, 2500),
        model_id: model,
        // multilingual_v2 doesn't take language_code; newer models use it to pin the language.
        ...(model === 'eleven_multilingual_v2' ? {} : { language_code: input.language }),
        // Lower stability = more expressive delivery, which suits live speeches.
        // ElevenLabs accepts speeds from 0.7 to 1.2.
        voice_settings: { stability: 0.35, similarity_boost: 0.85, style: 0.3, use_speaker_boost: true, speed: Math.min(1.2, Math.max(0.7, input.speed)) },
        // The v3 models reject previous_text.
        ...(input.previousText && !model.startsWith('eleven_v3') ? { previous_text: input.previousText.slice(-500) } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      throw new Error(`ElevenLabs ${res.status}: ${errorMessage(await res.text().catch(() => ''))}`);
    }
    return res;
  }

  /**
   * Looks the voice up. API keys without the "voices read" permission can't, so for those this
   * speaks one character instead (costs one credit). Anything that says nothing about the voice
   * itself, such as a network problem, is not held against it.
   */
  async checkVoice(voiceId: string): Promise<string | null> {
    const id = encodeURIComponent(voiceId);
    const headers = { 'xi-api-key': this.config.ELEVENLABS_API_KEY ?? '', 'Content-Type': 'application/json' };
    const request = async (path: string, init: RequestInit): Promise<{ status: number; code: string }> => {
      const res = await this.fetchImpl(`${this.config.ELEVENLABS_BASE_URL}${path}`, { ...init, headers, signal: AbortSignal.timeout(10_000) });
      const body = (await res.json().catch(() => null)) as { detail?: { status?: string; code?: string } } | null;
      return { status: res.status, code: body?.detail?.code ?? body?.detail?.status ?? '' };
    };
    try {
      let res = await request(`/v1/voices/${id}`, { method: 'GET' });
      if (res.status === 401) {
        res = await request(`/v1/text-to-speech/${id}?output_format=mp3_22050_32`, {
          method: 'POST',
          body: JSON.stringify({ text: 'a', model_id: this.config.ELEVENLABS_MODEL }),
        });
      }
      if (res.status === 404 || res.code === 'voice_not_found') {
        return `ElevenLabs has no voice with the ID “${voiceId}”. Copy the voice ID from ElevenLabs → Voices, or choose another voice option.`;
      }
      if (res.status === 402) return 'Your ElevenLabs plan can’t use this voice. Choose another voice, or upgrade the plan.';
      return null;
    } catch {
      return null;
    }
  }
}

/** The readable part of an ElevenLabs error body. */
function errorMessage(body: string): string {
  try {
    const { detail } = JSON.parse(body) as { detail?: string | { message?: string } };
    const message = typeof detail === 'string' ? detail : detail?.message;
    if (message) return message.slice(0, 300);
  } catch {
    /* not JSON */
  }
  return body.slice(0, 300);
}
