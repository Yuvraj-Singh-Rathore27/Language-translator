import QRCode from 'qrcode';
import { getEventByCode } from '@/server/events/model';
import { HttpError, route } from '@/server/http';
import { services } from '@/server/registry';
import { audienceBaseUrl } from '@/server/util';

export const dynamic = 'force-dynamic';

/** QR code (SVG) for the audience link, to show on the auditorium screen or print. */
export const GET = route<{ params: Promise<{ code: string }> }>(async (req, ctx) => {
  const { config, db } = services();
  const { code } = await ctx.params;
  const event = /^[A-Za-z0-9]{4,12}$/.test(code) ? await getEventByCode(db, code) : null;
  if (!event) throw new HttpError(404, 'Event not found', 'not_found');
  const url = `${audienceBaseUrl(config, req.headers, new URL(req.url).protocol === 'https:')}/e/${event.code}`;
  const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  return new Response(svg, { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache', 'X-Audience-Url': url } });
});
