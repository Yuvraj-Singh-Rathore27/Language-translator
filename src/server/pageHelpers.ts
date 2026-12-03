import { headers } from 'next/headers';
import { LANGUAGES } from '@/lib/languages';
import type { EventInfo } from './events/model';
import { services } from './registry';
import { audienceBaseUrl } from './util';

/** Audience link for an event, as phones should open it. */
export async function audienceUrlFor(code: string): Promise<{ url: string; isLocalhost: boolean }> {
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost';
  const base = audienceBaseUrl(services().config, {
    host,
    'x-forwarded-host': h.get('x-forwarded-host') ?? undefined,
    'x-forwarded-proto': h.get('x-forwarded-proto') ?? undefined,
  });
  return { url: `${base}/e/${code}`, isLocalhost: /^(localhost|127\.0\.0\.1)(:|$)/.test(host) };
}

/** What the event form needs to know about the voices this server offers. */
export function voiceSupport() {
  const { clone, match } = services().providers;
  return {
    matchConfigured: Boolean(match),
    matchLanguages: match ? LANGUAGES.filter((l) => match.supports(l.code)).map((l) => l.code) : [],
    cloneConfigured: Boolean(clone),
    cloneLanguages: clone ? LANGUAGES.filter((l) => clone.supports(l.code)).map((l) => l.code) : [],
  };
}

export function formValues(e: EventInfo) {
  return {
    title: e.title,
    speakerName: e.speakerName,
    venue: e.venue ?? '',
    sourceLanguage: e.sourceLanguage,
    languages: e.languages,
    accessPin: e.accessPin ?? '',
    voiceMode: e.voiceMode,
    naturalVoice: e.naturalVoice,
    voiceStyle: e.voiceStyle,
    speakingSpeed: e.speakingSpeed,
    cloneVoiceId: e.cloneVoiceId ?? '',
    cloneConsentBy: e.cloneConsentBy ?? '',
    saveTranscript: e.saveTranscript,
  };
}
