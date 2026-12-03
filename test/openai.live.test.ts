import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '@/server/config';
import { OpenAISpeechToText, OpenAITextToSpeech, OpenAITranslator } from '@/server/providers/openai';

/**
 * Calls the real OpenAI API with OPENAI_API_KEY from .env, using the models configured there.
 * Skipped by `npm test`; run with `npm run test:openai` (costs a fraction of a cent).
 */
const live = process.env.RUN_OPENAI_TESTS === '1';
// Read .env directly so its values win: the test worker may already define OPENAI_API_KEY as empty.
const fileEnv = live && existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};

describe.skipIf(!live)('OpenAI live', () => {
  const config = loadConfig({
    ...process.env,
    ...fileEnv,
    NODE_ENV: 'test',
    JWT_SECRET: 'live-test-secret-live-test-secret',
    SPEECH_PROVIDER: 'openai',
    TRANSLATION_PROVIDER: 'openai',
  });
  let speech: Buffer | undefined;

  it(`speaks English (${config.OPENAI_TTS_MODEL})`, async () => {
    const tts = new OpenAITextToSpeech(config);
    const out = await tts.synthesize({
      text: 'Welcome to the summit. Thank you all for coming.',
      language: 'en',
      voice: 'coral',
      instructions: 'Tone: warm and clear.',
      speed: 1,
    });
    expect(out.mimeType).toBe('audio/mpeg');
    expect(out.audio.length).toBeGreaterThan(1000);
    speech = out.audio;
  }, 60_000);

  it(`transcribes that audio back (${config.OPENAI_STT_MODEL})`, async () => {
    expect(speech, 'the TTS test must pass first').toBeDefined();
    const stt = new OpenAISpeechToText(config);
    const { text } = await stt.transcribe({ audio: speech!, mimeType: 'audio/mpeg', languageHint: 'en' });
    expect(text).toMatch(/welcome/i);
    expect(text).toMatch(/summit/i);
  }, 60_000);

  it(`translates English to Hindi (${config.OPENAI_TRANSLATION_MODEL})`, async () => {
    const translator = new OpenAITranslator(config);
    const out = await translator.translate({
      text: 'Thank you all for coming tonight.',
      sourceLanguage: 'en',
      targetLanguage: 'hi',
      speakerName: 'Asha',
      context: [],
    });
    expect(out.detectedLanguage).toBe('en');
    expect(out.targetLanguage).toBe('hi');
    expect(out.translation).toMatch(/[ऀ-ॿ]/); // Devanagari
    expect(out.delivery.length).toBeGreaterThan(0);
  }, 60_000);
});
