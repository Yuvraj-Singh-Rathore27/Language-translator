import { randomBytes } from 'node:crypto';
import { z } from 'zod';

const emptyToUndefined = (v: unknown) => (v === '' ? undefined : v);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  HOSTNAME: z.string().default('0.0.0.0'),
  // Set to true behind a load balancer / reverse proxy so client IPs come from X-Forwarded-For.
  TRUST_PROXY: z
    .preprocess(emptyToUndefined, z.enum(['true', 'false']).default('false'))
    .transform((v) => v === 'true'),
  PUBLIC_BASE_URL: optionalString,

  DATABASE_URL: z.string().default('mysql://translator:translator@localhost:3306/translator'),
  AUTO_MIGRATE: z
    .preprocess(emptyToUndefined, z.enum(['true', 'false']).default('true'))
    .transform((v) => v === 'true'),

  // Required in production. In development a temporary one is generated if it's missing.
  JWT_SECRET: z.preprocess(emptyToUndefined, z.string().min(16, 'JWT_SECRET must be at least 16 characters').optional()),
  JWT_EXPIRES_IN: z.string().default('7d'),

  // Empty: "openai" when OPENAI_API_KEY is set, otherwise "mock".
  SPEECH_PROVIDER: z.preprocess(emptyToUndefined, z.enum(['openai', 'mock']).optional()),
  TRANSLATION_PROVIDER: z.preprocess(emptyToUndefined, z.enum(['anthropic', 'openai', 'mock']).optional()),

  OPENAI_API_KEY: optionalString,
  OPENAI_STT_MODEL: z.string().default('gpt-4o-transcribe'),
  OPENAI_TTS_MODEL: z.string().default('gpt-4o-mini-tts'),
  // Send per-sentence tone instructions to the voice. Off by default: with instructions,
  // gpt-4o-mini-tts often stalls for 20 s+ (half the requests in our tests), so listeners get silence.
  OPENAI_TTS_INSTRUCTIONS: z
    .preprocess(emptyToUndefined, z.enum(['true', 'false']).default('false'))
    .transform((v) => v === 'true'),
  OPENAI_TRANSLATION_MODEL: z.string().default('gpt-4.1-mini'),
  // "Match the speaker" voice: live speech-to-speech translation
  OPENAI_LIVE_MODEL: z.string().default('gpt-realtime-translate'),

  ANTHROPIC_API_KEY: optionalString,
  ANTHROPIC_MODEL: z.string().default('claude-opus-5-5'),
  ANTHROPIC_EFFORT: z.preprocess(emptyToUndefined, z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('low')),

  // Speaker voice cloning (optional). eleven_flash_v2_5 is fast; eleven_v3 also speaks Nepali.
  ELEVENLABS_API_KEY: optionalString,
  ELEVENLABS_MODEL: z.string().default('eleven_flash_v2_5'),
  ELEVENLABS_BASE_URL: z.string().default('https://api.elevenlabs.io'),

  // Earlier segments of the speech given to the translator as context
  CONTEXT_TURNS: z.coerce.number().int().min(0).max(30).default(4),
  // Delete saved event transcripts older than this many days (0 = keep)
  TRANSCRIPT_RETENTION_DAYS: z.coerce.number().int().min(0).default(0),
  AUDIO_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  MAX_SEGMENT_BYTES: z.coerce.number().int().positive().default(5_000_000),
});

type Parsed = z.infer<typeof schema>;

export type Config = Omit<Parsed, 'JWT_SECRET' | 'SPEECH_PROVIDER'> & {
  JWT_SECRET: string;
  SPEECH_PROVIDER: 'openai' | 'mock';
  translationProvider: 'anthropic' | 'openai' | 'mock';
  /** Things the operator should know at startup (missing keys, temporary secrets). */
  warnings: string[];
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  const c = parsed.data;
  const production = c.NODE_ENV === 'production';
  const warnings: string[] = [];

  let jwtSecret = c.JWT_SECRET;
  if (!jwtSecret) {
    if (production) throw new Error('JWT_SECRET is required in production. Generate one with: openssl rand -hex 32');
    jwtSecret = randomBytes(32).toString('hex');
    warnings.push('JWT_SECRET is not set, so a temporary one is in use: everyone is signed out when the server restarts. Add JWT_SECRET to .env.');
  }

  let speechProvider = c.SPEECH_PROVIDER;
  if (!speechProvider) {
    if (c.OPENAI_API_KEY) speechProvider = 'openai';
    else if (production) throw new Error('OPENAI_API_KEY is required for speech (or set SPEECH_PROVIDER=mock).');
    else {
      speechProvider = 'mock';
      warnings.push('OPENAI_API_KEY is not set, so speech runs in MOCK mode (placeholder text and a beep). Add OPENAI_API_KEY to .env for real speech.');
    }
  }
  if (speechProvider === 'openai' && !c.OPENAI_API_KEY) {
    throw new Error('SPEECH_PROVIDER=openai needs OPENAI_API_KEY (or leave SPEECH_PROVIDER empty to run in mock mode).');
  }

  const translationProvider =
    c.TRANSLATION_PROVIDER ??
    (c.ANTHROPIC_API_KEY ? 'anthropic' : c.OPENAI_API_KEY ? 'openai' : 'mock');
  if (translationProvider === 'openai' && !c.OPENAI_API_KEY) {
    throw new Error('TRANSLATION_PROVIDER=openai needs OPENAI_API_KEY.');
  }
  if (translationProvider === 'anthropic' && !c.ANTHROPIC_API_KEY) {
    throw new Error('TRANSLATION_PROVIDER=anthropic needs ANTHROPIC_API_KEY.');
  }
  if (translationProvider === 'mock' && !c.TRANSLATION_PROVIDER && !production) {
    warnings.push('No ANTHROPIC_API_KEY or OPENAI_API_KEY, so translation runs in MOCK mode.');
  }
  return { ...c, JWT_SECRET: jwtSecret, SPEECH_PROVIDER: speechProvider, translationProvider, warnings };
}
