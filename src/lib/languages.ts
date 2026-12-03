export interface Language {
  /** ISO 639-1 code; ISO 639-3 (3 letters) for languages that have no 2-letter code, e.g. kok, mni, sat */
  code: string;
  name: string;
  nativeName: string;
  flag: string;
  /** Writing system the translation must use, e.g. "Devanagari", "Ol Chiki" */
  script: string;
  /** Written right to left (Urdu, Kashmiri, Sindhi, Arabic) */
  rtl?: boolean;
  /** BCP 47 locales for browser speech recognition and phone voices; the first is the default */
  locales: string[];
  /** Languages whose phone voice can read this script when the phone has no voice for it */
  voiceFallbacks?: string[];
}

export const LANGUAGES: Language[] = [
  { code: 'en', name: 'English', nativeName: 'English', flag: '🇬🇧', script: 'Latin', locales: ['en-US', 'en-IN', 'en-GB', 'en-AU'] },
  // Indian languages: 21 of the 22 in the Eighth Schedule of the Constitution (Maithili is not added yet)
  { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी', flag: '🇮🇳', script: 'Devanagari', locales: ['hi-IN'] },
  { code: 'bn', name: 'Bengali', nativeName: 'বাংলা', flag: '🇮🇳', script: 'Bengali', locales: ['bn-IN', 'bn-BD'] },
  { code: 'ta', name: 'Tamil', nativeName: 'தமிழ்', flag: '🇮🇳', script: 'Tamil', locales: ['ta-IN'] },
  { code: 'te', name: 'Telugu', nativeName: 'తెలుగు', flag: '🇮🇳', script: 'Telugu', locales: ['te-IN'] },
  { code: 'mr', name: 'Marathi', nativeName: 'मराठी', flag: '🇮🇳', script: 'Devanagari', locales: ['mr-IN'], voiceFallbacks: ['hi'] },
  { code: 'gu', name: 'Gujarati', nativeName: 'ગુજરાતી', flag: '🇮🇳', script: 'Gujarati', locales: ['gu-IN'] },
  { code: 'kn', name: 'Kannada', nativeName: 'ಕನ್ನಡ', flag: '🇮🇳', script: 'Kannada', locales: ['kn-IN'] },
  { code: 'ml', name: 'Malayalam', nativeName: 'മലയാളം', flag: '🇮🇳', script: 'Malayalam', locales: ['ml-IN'] },
  { code: 'pa', name: 'Punjabi', nativeName: 'ਪੰਜਾਬੀ', flag: '🇮🇳', script: 'Gurmukhi', locales: ['pa-IN', 'pa-Guru-IN'] },
  { code: 'or', name: 'Odia', nativeName: 'ଓଡ଼ିଆ', flag: '🇮🇳', script: 'Odia', locales: ['or-IN'] },
  { code: 'as', name: 'Assamese', nativeName: 'অসমীয়া', flag: '🇮🇳', script: 'Assamese (Bengali–Assamese)', locales: ['as-IN'], voiceFallbacks: ['bn'] },
  { code: 'ur', name: 'Urdu', nativeName: 'اردو', flag: '🇮🇳', script: 'Perso-Arabic (Nastaliq)', rtl: true, locales: ['ur-IN', 'ur-PK'] },
  { code: 'ne', name: 'Nepali', nativeName: 'नेपाली', flag: '🇳🇵', script: 'Devanagari', locales: ['ne-NP', 'ne-IN'], voiceFallbacks: ['hi'] },
  { code: 'sa', name: 'Sanskrit', nativeName: 'संस्कृतम्', flag: '🇮🇳', script: 'Devanagari', locales: ['sa-IN'], voiceFallbacks: ['hi', 'mr'] },
  { code: 'kok', name: 'Konkani', nativeName: 'कोंकणी', flag: '🇮🇳', script: 'Devanagari', locales: ['kok-IN'], voiceFallbacks: ['mr', 'hi'] },
  { code: 'ks', name: 'Kashmiri', nativeName: 'كٲشُر', flag: '🇮🇳', script: 'Perso-Arabic', rtl: true, locales: ['ks-IN', 'ks-Arab-IN'], voiceFallbacks: ['ur'] },
  { code: 'mni', name: 'Manipuri', nativeName: 'ꯃꯩꯇꯩꯂꯣꯟ', flag: '🇮🇳', script: 'Meitei Mayek', locales: ['mni-IN', 'mni-Mtei-IN'] },
  { code: 'sd', name: 'Sindhi', nativeName: 'سنڌي', flag: '🇮🇳', script: 'Perso-Arabic', rtl: true, locales: ['sd-IN', 'sd-Arab-IN'], voiceFallbacks: ['ur'] },
  { code: 'doi', name: 'Dogri', nativeName: 'डोगरी', flag: '🇮🇳', script: 'Devanagari', locales: ['doi-IN'], voiceFallbacks: ['hi'] },
  { code: 'brx', name: 'Bodo', nativeName: "बर'", flag: '🇮🇳', script: 'Devanagari', locales: ['brx-IN'], voiceFallbacks: ['hi'] },
  { code: 'sat', name: 'Santali', nativeName: 'ᱥᱟᱱᱛᱟᱲᱤ', flag: '🇮🇳', script: 'Ol Chiki', locales: ['sat-IN', 'sat-Olck-IN'] },
  // International
  { code: 'fr', name: 'French', nativeName: 'Français', flag: '🇫🇷', script: 'Latin', locales: ['fr-FR', 'fr-CA'] },
  { code: 'ar', name: 'Arabic', nativeName: 'العربية', flag: '🇸🇦', script: 'Arabic', rtl: true, locales: ['ar-SA', 'ar-EG', 'ar-AE'] },
  { code: 'es', name: 'Spanish', nativeName: 'Español', flag: '🇪🇸', script: 'Latin', locales: ['es-ES', 'es-MX', 'es-US'] },
  { code: 'ja', name: 'Japanese', nativeName: '日本語', flag: '🇯🇵', script: 'Japanese (kanji and kana)', locales: ['ja-JP'] },
];

const byCode = new Map(LANGUAGES.map((l) => [l.code, l]));

export function isSupportedLanguage(code: string): boolean {
  return byCode.has(code);
}

export function languageName(code: string): string {
  return byCode.get(code)?.name ?? code;
}

export function language(code: string): Language | undefined {
  return byCode.get(code);
}

/** The supported language a BCP 47 tag such as "kok-IN" or "hi_IN" belongs to (not "ko" for Konkani). */
export function languageFromLocale(locale: string | undefined): string | undefined {
  const primary = locale?.toLowerCase().split(/[-_]/)[0];
  return primary && byCode.has(primary) ? primary : undefined;
}

/**
 * natural: an AI voice with the tone the translator picks. cloned: the speaker's cloned voice (ElevenLabs).
 * match: live translation whose voice follows the speaker's own tone and pitch (OpenAI).
 */
export const VOICE_MODES = ['natural', 'cloned', 'match'] as const;
export type VoiceMode = (typeof VOICE_MODES)[number];

/** Natural AI voices (OpenAI). Gender labels describe how the voice usually sounds. */
export const VOICES = [
  { id: 'ash', label: 'Ash', character: 'male, clear' },
  { id: 'onyx', label: 'Onyx', character: 'male, deep' },
  { id: 'ballad', label: 'Ballad', character: 'male, expressive' },
  { id: 'echo', label: 'Echo', character: 'male, even' },
  { id: 'coral', label: 'Coral', character: 'female, warm' },
  { id: 'nova', label: 'Nova', character: 'female, bright' },
  { id: 'shimmer', label: 'Shimmer', character: 'female, soft' },
  { id: 'sage', label: 'Sage', character: 'female, calm' },
  { id: 'alloy', label: 'Alloy', character: 'neutral' },
] as const;

export const VOICE_IDS = VOICES.map((v) => v.id) as [string, ...string[]];

/** Overall delivery for the translated voice, on top of the tone detected in each sentence. */
export const VOICE_STYLES = {
  energetic: 'Energetic and inspiring, like a motivational speaker on stage',
  natural: 'Natural and conversational',
  calm: 'Calm and reassuring',
  formal: 'Formal, like a conference keynote',
  friendly: 'Warm and friendly',
} as const;
export type VoiceStyle = keyof typeof VOICE_STYLES;
export const VOICE_STYLE_IDS = Object.keys(VOICE_STYLES) as [VoiceStyle, ...VoiceStyle[]];

export type EventStatus = 'scheduled' | 'live' | 'paused' | 'ended';
