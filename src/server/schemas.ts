import { z } from 'zod';
import { LANGUAGES, VOICE_IDS, VOICE_MODES, VOICE_STYLE_IDS } from '@/lib/languages';

export const languageCode = z.string().refine((c) => LANGUAGES.some((l) => l.code === c), 'Unsupported language');
export const voiceId = z.enum(VOICE_IDS);

/** Event fields as submitted; PATCH accepts any subset. */
export const EventFields = z.object({
    title: z.string().trim().min(1, 'Give the event a title').max(120),
    speakerName: z.string().trim().min(1, 'Enter the speaker’s name').max(80),
    venue: z.string().trim().max(120).nullish(),
    sourceLanguage: languageCode,
    languages: z.array(languageCode).max(LANGUAGES.length),
    accessPin: z
      .string()
      .trim()
      .regex(/^\d{4,8}$/, 'The PIN must be 4–8 digits')
      .nullish()
      .or(z.literal('').transform(() => null)),
    voiceMode: z.enum(VOICE_MODES).default('natural'),
    naturalVoice: voiceId.default('ash'),
    voiceStyle: z.enum(VOICE_STYLE_IDS).default('energetic'),
    speakingSpeed: z.number().min(0.7).max(1.3).default(1),
    cloneVoiceId: z
      .string()
      .trim()
      .max(64)
      .regex(/^[A-Za-z0-9_-]*$/, 'That doesn’t look like an ElevenLabs voice ID')
      .nullish(),
    cloneConsentBy: z.string().trim().max(120).nullish(),
    saveTranscript: z.boolean().default(true),
});

/** Validated, normalised event settings (create, or the merged result of an edit). */
export const EventSettings = EventFields
  .transform((e) => ({
    ...e,
    venue: e.venue || null,
    accessPin: e.accessPin || null,
    cloneVoiceId: e.cloneVoiceId || null,
    cloneConsentBy: e.cloneConsentBy || null,
    // The speaker's own language is always available; list only the translations.
    languages: [...new Set(e.languages)].filter((l) => l !== e.sourceLanguage),
  }))
  .superRefine((e, ctx) => {
    if (e.languages.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['languages'], message: 'Pick at least one language to translate into' });
    }
    if (e.voiceMode === 'cloned') {
      if (!e.cloneVoiceId) ctx.addIssue({ code: 'custom', path: ['cloneVoiceId'], message: 'Enter the speaker’s ElevenLabs voice ID' });
      if (!e.cloneConsentBy) {
        ctx.addIssue({ code: 'custom', path: ['cloneConsentBy'], message: 'Record who confirmed the speaker’s consent to voice cloning' });
      }
    }
  });
export type EventSettings = z.infer<typeof EventSettings>;
