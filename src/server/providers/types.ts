export interface TranscribeInput {
  audio: Buffer;
  mimeType: string;
  /** ISO 639-1 code of the speaker's language. */
  languageHint?: string;
  /** Recent text, used to bias recognition of names and terms. */
  prompt?: string;
}

export interface SpeechToText {
  readonly name: string;
  transcribe(input: TranscribeInput): Promise<{ text: string }>;
}

export interface ContextTurn {
  speaker: string;
  language: string;
  text: string;
}

export interface TranslateInput {
  text: string;
  sourceLanguage: string;
  targetLanguage: string;
  speakerName: string;
  /** Earlier segments of the same speech */
  context: ContextTurn[];
  /** Listeners are falling behind: interpret compactly (same content, fewer words) */
  concise?: boolean;
}

export interface TranslateResult {
  /** ISO 639-1 code of the language the segment was actually spoken in */
  detectedLanguage: string;
  targetLanguage: string;
  translation: string;
  /** Short tone description handed to the voice, e.g. "passionate and rising" */
  delivery: string;
}

export interface Translator {
  readonly name: string;
  translate(input: TranslateInput): Promise<TranslateResult>;
  /**
   * Optional: the bare translation as it is written, piece by piece, so the voice can start on
   * the first phrase before the rest is translated. Only offered when no tone ("delivery") is needed.
   */
  translateStream?(input: TranslateInput): AsyncIterable<string>;
}

export interface SynthesizeInput {
  text: string;
  language: string;
  /** Natural voice name (OpenAI) or cloned voice id (ElevenLabs) */
  voice: string;
  /** Delivery instructions (tone, emotion, pace); used by voices that accept them */
  instructions: string;
  /** 0.7 - 1.3 */
  speed: number;
  /** The previous sentence in this language, so a cloned voice keeps its flow between segments */
  previousText?: string;
}

export interface TextToSpeech {
  readonly name: string;
  synthesize(input: SynthesizeInput): Promise<{ audio: Buffer; mimeType: string }>;
  /**
   * Optional: the same audio as it is generated, so listeners can start hearing it before it is
   * finished. Resolves once the service has accepted the request (errors before that reject).
   */
  stream?(input: SynthesizeInput): Promise<{ chunks: AsyncIterable<Uint8Array>; mimeType: string }>;
}

/** A voice-cloning text-to-speech service. Only some languages are available per model. */
export interface CloneTextToSpeech extends TextToSpeech {
  supports(language: string): boolean;
  /** Why this voice ID can't be used, or null when it works (or can't be checked right now). */
  checkVoice?(voiceId: string): Promise<string | null>;
}

export interface LiveTranslationHandlers {
  /** Audio may be sent from now on. `expiresAt`: when the service will end the session (ms). */
  onReady(expiresAt?: number): void;
  /** Translated speech: 24 kHz mono PCM16, including the pauses between sentences */
  onAudio(pcm: Buffer): void;
  /** The next few characters of the translated text */
  onText(delta: string): void;
  /** A problem that did not end the session */
  onError(message: string): void;
  /** Called once. `reason` is set when the session ended by itself. */
  onClose(reason?: string): void;
}

export interface LiveTranslationSession {
  /** Stage audio: 24 kHz mono PCM16. Ignored until the session is ready. */
  send(pcm: Buffer): void;
  /** Stop sending, but let the rest of the translation arrive. */
  close(): void;
  terminate(): void;
}

/** Continuous speech-to-speech translation in a voice that follows the speaker. */
export interface LiveTranslator {
  readonly name: string;
  supports(language: string): boolean;
  open(language: string, handlers: LiveTranslationHandlers): LiveTranslationSession;
}

export interface Providers {
  stt: SpeechToText;
  translator: Translator;
  /** Natural AI voice, always available */
  tts: TextToSpeech;
  /** Speaker's cloned voice, when configured */
  clone?: CloneTextToSpeech;
  /** Live translation whose voice follows the speaker, when configured */
  match?: LiveTranslator;
}
