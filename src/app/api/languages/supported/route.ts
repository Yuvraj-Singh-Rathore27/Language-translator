import { LANGUAGES } from '@/lib/languages';

export function GET() {
  return Response.json({ codes: LANGUAGES.map((l) => l.code), autoDetect: true });
}
