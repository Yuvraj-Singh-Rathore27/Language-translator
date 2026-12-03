import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { language as languageInfo } from '@/lib/languages';
import { getEventByCode, publicEvent } from '@/server/events/model';
import { audienceUrlFor } from '@/server/pageHelpers';
import { services } from '@/server/registry';

export const metadata: Metadata = { title: 'Scan to listen' };

/** Full-screen QR code for the auditorium projector. */
export default async function ScreenPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const event = /^[A-Za-z0-9]{4,12}$/.test(code) ? await getEventByCode(services().db, code) : null;
  if (!event) notFound();
  const info = publicEvent(event);
  const { url } = await audienceUrlFor(event.code);
  return (
    <main className="screen">
      <div>
        <h1>{info.title}</h1>
        <div className="speaker">
          {info.speakerName}
          {info.venue ? ` · ${info.venue}` : ''}
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="qr" src={`/api/public/events/${info.code}/qr`} alt={`QR code for ${url}`} />
        <div className="cta">Scan to listen in your language</div>
        <div className="url">{url.replace(/^https?:\/\//, '')}</div>
        {event.accessPin ? <div className="cta" style={{ marginTop: '1vh' }}>PIN: {event.accessPin}</div> : null}
        {/* Native names, not flags: most Indian languages share one flag. */}
        <div className="flags" aria-label={info.languages.map((l) => languageInfo(l)?.name).join(', ')}>
          {info.languages.map((l, i) => (
            <span key={l} lang={l}>
              {i > 0 ? ' · ' : ''}
              {languageInfo(l)?.nativeName ?? l}
            </span>
          ))}
        </div>
      </div>
    </main>
  );
}
