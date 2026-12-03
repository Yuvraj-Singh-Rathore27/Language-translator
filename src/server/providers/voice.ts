import { VOICE_STYLES, languageName, type VoiceMode, type VoiceStyle } from '@/lib/languages';
import type { Providers, TextToSpeech } from './types';

export interface VoiceSettings {
  voiceMode: VoiceMode;
  naturalVoice: string;
  cloneVoiceId: string | null;
  cloneConsentBy: string | null;
}

export type VoiceKind = 'cloned' | 'natural';

/**
 * Which voice speaks a language: the speaker's cloned voice when it is configured, consented to
 * and available for that language; otherwise the natural AI voice. (The "match" mode translates
 * the stage audio continuously, see MatchStream; here it only means its natural fallback.)
 */
export function voiceFor(providers: Providers, settings: VoiceSettings, language: string): { tts: TextToSpeech; voice: string; kind: VoiceKind } {
  if (
    settings.voiceMode === 'cloned' &&
    settings.cloneVoiceId &&
    settings.cloneConsentBy &&
    providers.clone &&
    providers.clone.supports(language)
  ) {
    return { tts: providers.clone, voice: settings.cloneVoiceId, kind: 'cloned' };
  }
  return { tts: providers.tts, voice: settings.naturalVoice, kind: 'natural' };
}

/** Rough speaking-pace hint from words per second; skipped for scripts without spaces. */
export function pace(text: string, durationMs?: number): string | undefined {
  if (!durationMs || durationMs < 800) return undefined;
  const words = text.trim().split(/\s+/).length;
  if (words < 3) return undefined;
  const wps = words / (durationMs / 1000);
  if (wps > 3.0) return 'The speaker is talking quickly; keep a brisk pace.';
  if (wps < 1.3) return 'The speaker is talking slowly; keep an unhurried pace with natural pauses.';
  return undefined;
}

export function ttsInstructions(language: string, delivery: string, style: string, paceHint?: string): string {
  const parts = [
    `Speak in natural, fluent ${languageName(language)} with native pronunciation, voicing the speaker in the first person to a live audience.`,
    `Tone of this line: ${delivery || 'natural'}.`,
  ];
  const overall = VOICE_STYLES[style as VoiceStyle];
  if (overall) parts.push(`Overall style: ${overall}.`);
  if (paceHint) parts.push(paceHint);
  return parts.join(' ');
}

/** One voiced sentence: how long its voice plays, at what speed, and how long the speaker took. */
export interface PaceSample {
  audioMs: number;
  speed: number;
  spokenMs: number;
}

/** Fastest the natural voice is asked to speak: still clear at this speed. */
export const MAX_NATURAL_SPEED = 1.35;

/**
 * Translated speech must not take longer than the speaker did, or listeners fall further behind
 * with every sentence (Hindi usually takes 20-40% longer to say than English). From the last few
 * sentences: the voice speed that keeps up, never slower than the organizer's setting; and whether
 * even `max` is not enough, in which case the translation should be more compact, like a
 * simultaneous interpreter's.
 */
export function fitPace(samples: PaceSample[], base: number, max: number): { speed: number; concise: boolean } {
  const recent = samples.slice(-6);
  const spoken = recent.reduce((n, x) => n + x.spokenMs, 0);
  if (recent.length < 2 || spoken <= 0) return { speed: base, concise: false };
  // How long the voice would take at normal speed, against the speaker's time, with 5% to spare.
  const needed = (recent.reduce((n, x) => n + x.audioMs * x.speed, 0) / spoken) * 1.05;
  return { speed: Math.round(Math.min(max, Math.max(base, needed)) * 100) / 100, concise: needed > max };
}
