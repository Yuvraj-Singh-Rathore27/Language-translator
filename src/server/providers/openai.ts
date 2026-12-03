import OpenAI, { toFile, type ClientOptions } from 'openai';
import type { Config } from '../config';
import { TRANSLATION_SYSTEM_PROMPT, TRANSLATION_SYSTEM_PROMPT_PLAIN, TranslationOutput, buildTranslationUserMessage, toResult } from './prompt';
import type {
  SpeechToText,
  SynthesizeInput,
  TextToSpeech,
  TranscribeInput,
  TranslateInput,
  TranslateResult,
  Translator,
} from './types';

function client(config: Config, options: ClientOptions): OpenAI {
  return new OpenAI({ apiKey: config.OPENAI_API_KEY, timeout: 20_000, maxRetries: 1, ...options });
}

/** OpenAI picks the decoder from the file extension, so map the MIME type to one it knows. */
export function extensionFor(mimeType: string): string {
  const base = mimeType.split(';')[0]!.trim().toLowerCase();
  const map: Record<string, string> = {
    'audio/webm': 'webm',
    'video/webm': 'webm',
    'audio/ogg': 'ogg',
    'audio/mp4': 'm4a',
    'audio/m4a': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/aac': 'm4a',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/wave': 'wav',
    'audio/flac': 'flac',
  };
  return map[base] ?? 'm4a';
}

/**
 * Languages OpenAI transcription accepts as a `language` hint (Whisper's list). For the others
 * (Odia, Kashmiri, Konkani, Manipuri, Dogri, Bodo, Santali) the hint is left out and the model
 * detects the language itself; sending an unknown code fails the request.
 */
const STT_HINT_LANGUAGES = new Set(['en', 'hi', 'bn', 'ta', 'te', 'mr', 'gu', 'kn', 'ml', 'pa', 'as', 'ur', 'ne', 'sa', 'sd', 'fr', 'ar', 'es', 'ja']);

export function sttLanguageHint(language: string | undefined): string | undefined {
  return language && STT_HINT_LANGUAGES.has(language) ? language : undefined;
}

export class OpenAISpeechToText implements SpeechToText {
  readonly name: string;
  private client: OpenAI;

  constructor(
    private config: Config,
    clientOptions: ClientOptions = {},
  ) {
    this.client = client(config, clientOptions);
    this.name = `openai:${config.OPENAI_STT_MODEL}`;
  }

  async transcribe(input: TranscribeInput): Promise<{ text: string }> {
    const file = await toFile(input.audio, `segment.${extensionFor(input.mimeType)}`, {
      type: input.mimeType.split(';')[0],
    });
    const hint = sttLanguageHint(input.languageHint);
    const result = await this.client.audio.transcriptions.create({
      file,
      model: this.config.OPENAI_STT_MODEL,
      ...(hint ? { language: hint } : {}),
      ...(input.prompt ? { prompt: input.prompt.slice(-500) } : {}),
    });
    return { text: result.text.trim() };
  }
}

export class OpenAITextToSpeech implements TextToSpeech {
  readonly name: string;
  private client: OpenAI;

  constructor(
    private config: Config,
    clientOptions: ClientOptions = {},
  ) {
    this.client = client(config, clientOptions);
    this.name = `openai:${config.OPENAI_TTS_MODEL}`;
  }

  async synthesize(input: SynthesizeInput): Promise<{ audio: Buffer; mimeType: string }> {
    const res = await this.request(input);
    return { audio: Buffer.from(await res.arrayBuffer()), mimeType: 'audio/mpeg' };
  }

  /** The MP3 arrives in pieces as it is generated; phones start playing the first piece. */
  async stream(input: SynthesizeInput): Promise<{ chunks: AsyncIterable<Uint8Array>; mimeType: string }> {
    const res = await this.request(input);
    if (!res.body) throw new Error('The voice service returned no audio');
    return { chunks: res.body as unknown as AsyncIterable<Uint8Array>, mimeType: 'audio/mpeg' };
  }

  private request(input: SynthesizeInput) {
    // tts-1 / tts-1-hd don't accept instructions; gpt-4o-mini-tts does, but often stalls with them,
    // so they are only sent when OPENAI_TTS_INSTRUCTIONS=true.
    const sendInstructions = this.config.OPENAI_TTS_INSTRUCTIONS && !this.config.OPENAI_TTS_MODEL.startsWith('tts-1');
    return this.client.audio.speech.create(
      {
        model: this.config.OPENAI_TTS_MODEL,
        voice: input.voice,
        input: input.text.slice(0, 4096),
        response_format: 'mp3',
        speed: input.speed,
        ...(sendInstructions && input.instructions ? { instructions: input.instructions } : {}),
      },
      // A sentence that isn't voiced within 10 s is too late for a live listener anyway;
      // don't keep a request (and a retry) waiting for 40 s.
      { timeout: 10_000 },
    );
  }
}

export class OpenAITranslator implements Translator {
  readonly name: string;
  readonly translateStream?: (input: TranslateInput) => AsyncIterable<string>;
  private client: OpenAI;

  constructor(
    private config: Config,
    clientOptions: ClientOptions = {},
  ) {
    this.client = client(config, clientOptions);
    this.name = `openai:${config.OPENAI_TRANSLATION_MODEL}`;
    // With voice instructions the tone is needed too, which comes as JSON at the end: no streaming.
    if (!config.OPENAI_TTS_INSTRUCTIONS) this.translateStream = (input) => this.streamPlain(input);
  }

  private async *streamPlain(input: TranslateInput): AsyncIterable<string> {
    const stream = await this.client.chat.completions.create({
      model: this.config.OPENAI_TRANSLATION_MODEL,
      stream: true,
      messages: [
        { role: 'system', content: TRANSLATION_SYSTEM_PROMPT_PLAIN },
        { role: 'user', content: buildTranslationUserMessage(input) },
      ],
    });
    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) yield delta;
    }
  }

  async translate(input: TranslateInput): Promise<TranslateResult> {
    // The tone ("delivery") is only used when the voice gets instructions. Without them, ask for
    // the bare translation: fewer words to generate, about 0.8 s faster per sentence.
    if (!this.config.OPENAI_TTS_INSTRUCTIONS) return this.plain(input);
    return toResult(await this.complete(buildTranslationUserMessage(input)), input);
  }

  private async plain(input: TranslateInput): Promise<TranslateResult> {
    const completion = await this.client.chat.completions.create({
      model: this.config.OPENAI_TRANSLATION_MODEL,
      messages: [
        { role: 'system', content: TRANSLATION_SYSTEM_PROMPT_PLAIN },
        { role: 'user', content: buildTranslationUserMessage(input) },
      ],
    });
    const translation = completion.choices[0]?.message?.content?.trim();
    if (!translation) throw new Error('The translation came back empty');
    return { detectedLanguage: input.sourceLanguage, targetLanguage: input.targetLanguage, translation, delivery: '' };
  }

  private async complete(userMessage: string): Promise<TranslationOutput> {
    const completion = await this.client.chat.completions.create({
      model: this.config.OPENAI_TRANSLATION_MODEL,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: `${TRANSLATION_SYSTEM_PROMPT}\n\nReply with a JSON object with exactly these string fields: detected_language, target_language, translation, delivery.`,
        },
        { role: 'user', content: userMessage },
      ],
    });
    return TranslationOutput.parse(JSON.parse(completion.choices[0]?.message?.content ?? ''));
  }
}
