import { LANGUAGES, VOICES, VOICE_STYLES } from '@/lib/languages';

export function GET() {
  return Response.json({ languages: LANGUAGES, voices: VOICES, voiceStyles: VOICE_STYLES });
}
