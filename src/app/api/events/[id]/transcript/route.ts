import { languageName } from '@/lib/languages';
import { ownedEvent } from '@/server/events/access';
import { eventTranscript } from '@/server/events/model';
import { HttpError, route, type IdParams } from '@/server/http';
import { services } from '@/server/registry';

export const dynamic = 'force-dynamic';

/** ?language=hi&format=json|txt|srt — the speech as text, or as subtitles. */
export const GET = route<IdParams>(async (req, ctx) => {
  const { event } = await ownedEvent(req, ctx);
  const url = new URL(req.url);
  const language = url.searchParams.get('language') ?? event.sourceLanguage;
  if (![event.sourceLanguage, ...event.languages].includes(language)) {
    throw new HttpError(400, 'That language is not part of this event', 'bad_language');
  }
  const lines = await eventTranscript(services().db, event.id, language);
  const format = url.searchParams.get('format') ?? 'json';
  const filename = `${event.title.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 60)}-${language}`;

  if (format === 'txt') {
    const body = `${event.title} — ${event.speakerName}\n${languageName(language)} transcript\n\n${lines.map((l) => l.text).join('\n')}\n`;
    return new Response(body, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}.txt"` },
    });
  }
  if (format === 'srt') {
    // Subtitle timing from when each line was produced, relative to the first line.
    const start = lines[0]?.createdAt.getTime() ?? 0;
    const ts = (ms: number) => {
      const t = Math.max(0, ms);
      const p = (n: number, w = 2) => String(Math.floor(n)).padStart(w, '0');
      return `${p(t / 3600000)}:${p((t / 60000) % 60)}:${p((t / 1000) % 60)},${p(t % 1000, 3)}`;
    };
    const body = lines
      .map((l, i) => {
        const from = l.createdAt.getTime() - start;
        const to = (lines[i + 1]?.createdAt.getTime() ?? l.createdAt.getTime() + 4000) - start;
        return `${i + 1}\n${ts(from)} --> ${ts(Math.max(to, from + 1000))}\n${l.text}\n`;
      })
      .join('\n');
    return new Response(body, {
      headers: { 'Content-Type': 'application/x-subrip; charset=utf-8', 'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}.srt"` },
    });
  }
  return Response.json({ language, lines });
});
