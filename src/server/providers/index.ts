import type { Config } from '../config';
import { ClaudeTranslator } from './anthropic';
import { ElevenLabsTextToSpeech } from './elevenlabs';
import { MockSpeechToText, MockTextToSpeech, MockTranslator } from './mock';
import { OpenAILiveTranslator } from './openaiLive';
import { OpenAISpeechToText, OpenAITextToSpeech, OpenAITranslator } from './openai';
import type { Providers } from './types';

export function createProviders(config: Config): Providers {
  const speechMock = config.SPEECH_PROVIDER === 'mock';
  return {
    stt: speechMock ? new MockSpeechToText() : new OpenAISpeechToText(config),
    tts: speechMock ? new MockTextToSpeech() : new OpenAITextToSpeech(config),
    clone: config.ELEVENLABS_API_KEY ? new ElevenLabsTextToSpeech(config) : undefined,
    match: !speechMock && config.OPENAI_API_KEY ? new OpenAILiveTranslator(config) : undefined,
    translator:
      config.translationProvider === 'anthropic'
        ? new ClaudeTranslator(config)
        : config.translationProvider === 'openai'
          ? new OpenAITranslator(config)
          : new MockTranslator(),
  };
}

export type { Providers } from './types';
