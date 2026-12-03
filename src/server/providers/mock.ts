import type { CloneTextToSpeech, SpeechToText, TextToSpeech, TranslateInput, TranslateResult, Translator } from './types';

/**
 * Providers that need no API keys, for trying the app and for tests.
 * Mock STT returns the payload itself when it is sent as text/plain, which lets
 * tests drive the whole pipeline with known "speech".
 */
export class MockSpeechToText implements SpeechToText {
  readonly name = 'mock';
  async transcribe({ audio, mimeType }: { audio: Buffer; mimeType: string }) {
    if (mimeType.startsWith('text/')) return { text: audio.toString('utf8').trim() };
    const seconds = Math.max(1, Math.round(audio.length / 16000));
    return { text: `(mock transcript of ~${seconds}s of audio; add OPENAI_API_KEY for real recognition)` };
  }
}

export class MockTranslator implements Translator {
  readonly name = 'mock';
  async translate({ text, sourceLanguage, targetLanguage }: TranslateInput): Promise<TranslateResult> {
    return { detectedLanguage: sourceLanguage, targetLanguage, translation: `[${targetLanguage}] ${text}`, delivery: 'natural' };
  }
}

export class MockTextToSpeech implements TextToSpeech {
  readonly name: string = 'mock';
  async synthesize() {
    return { audio: beepWav(0.25, 660), mimeType: 'audio/wav' };
  }
}

/** A stand-in cloned voice (a lower beep) that supports a fixed set of languages. */
export class MockCloneTextToSpeech extends MockTextToSpeech implements CloneTextToSpeech {
  readonly name = 'mock-clone';
  constructor(private languages: string[] = ['en', 'hi', 'fr', 'ar', 'es', 'ja']) {
    super();
  }
  supports(language: string) {
    return this.languages.includes(language);
  }
  async synthesize() {
    return { audio: beepWav(0.25, 440), mimeType: 'audio/wav' };
  }
}

/** A short, quiet tone as a 16-bit mono WAV. */
function beepWav(seconds: number, hz: number): Buffer {
  const rate = 16000;
  const samples = Math.floor(rate * seconds);
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const fade = Math.min(1, i / 400, (samples - i) / 400);
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 6000 * fade), 44 + i * 2);
  }
  return buf;
}
