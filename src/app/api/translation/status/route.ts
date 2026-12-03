import { services } from '@/server/registry';

export const dynamic = 'force-dynamic';

export function GET() {
  const { providers } = services();
  return Response.json({
    speechToText: providers.stt.name,
    translation: providers.translator.name,
    textToSpeech: providers.tts.name,
    clonedVoice: providers.clone?.name ?? null,
    matchVoice: providers.match?.name ?? null,
  });
}
