import { route, type IdParams } from '@/server/http';
import { services } from '@/server/registry';

export const dynamic = 'force-dynamic';

// Generated audio. IDs are unguessable 128-bit values and expire after AUDIO_TTL_SECONDS.
// If the voice is still being generated, this streams it as it arrives (or waits for it).
export const GET = route<IdParams>(async (req, ctx) => {
  const { id } = await ctx.params;
  if (!/^[0-9a-f]{32}$/.test(id)) return notFound();

  // Still arriving: stream it so the phone starts playing the first words right away. Players
  // that ask for a part of the file (Safari's "bytes=0-1" probe) wait for the whole clip below.
  const range = req.headers.get('range');
  if (!range || /^bytes=0-$/.test(range.trim())) {
    const live = services().audio.open(id);
    if (live) {
      return new Response(live.stream, { headers: { 'Content-Type': live.mimeType, 'Cache-Control': 'no-store' } });
    }
  }

  let item;
  try {
    item = await services().audio.resolve(id);
  } catch (err) {
    console.error('[audio] generation failed', err);
    return Response.json({ error: { code: 'voice_failed', message: 'Voice generation failed' } }, { status: 502 });
  }
  if (!item) return notFound();
  return new Response(new Uint8Array(item.data), {
    // Every listener of a language fetches the same clip, so let a CDN cache it.
    headers: { 'Content-Type': item.mimeType, 'Cache-Control': 'public, max-age=3600, immutable', 'Content-Length': String(item.data.length) },
  });
});

function notFound() {
  return Response.json({ error: { code: 'not_found', message: 'Audio expired or not found' } }, { status: 404 });
}
