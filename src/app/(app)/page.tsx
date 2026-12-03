import Link from 'next/link';
import { language as languageInfo } from '@/lib/languages';
import { listEvents } from '@/server/events/model';
import { services } from '@/server/registry';
import { getSessionUser } from '@/server/session';

const STATUS: Record<string, string> = { scheduled: 'Not started', live: 'Live', paused: 'Paused', ended: 'Ended' };
const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });

export default async function Home() {
  const user = await getSessionUser();
  if (!user) return <Landing />;
  const events = await listEvents(services().db, user.id);
  return (
    <div className="stack">
      <div className="row">
        <div style={{ flex: 1 }}>
          <h1>Your events</h1>
          <p className="muted" style={{ margin: 0 }}>
            Each event gets its own QR code and one audio channel per language.
          </p>
        </div>
        <Link href="/events/new" className="btn btn-primary">
          + New event
        </Link>
      </div>
      {events.length === 0 ? (
        <div className="card center stack" style={{ padding: 32 }}>
          <h2 style={{ margin: 0 }}>Create your first event</h2>
          <p className="muted" style={{ margin: 0 }}>
            Set the speaker’s language and the languages your audience needs. You’ll get a QR code to put on screen.
          </p>
          <div>
            <Link href="/events/new" className="btn btn-primary">
              Create event
            </Link>
          </div>
        </div>
      ) : (
        <div className="card">
          <ul className="list">
            {events.map((e) => (
              <li key={e.id}>
                <div style={{ minWidth: 0 }}>
                  <div className="row" style={{ gap: 8 }}>
                    <span className={`badge ${e.status}`}>{STATUS[e.status]}</span>
                    <strong>{e.title}</strong>
                  </div>
                  <div className="muted small" style={{ marginTop: 4 }}>
                    {e.speakerName} · {dateFormat.format(e.createdAt)} · {languageInfo(e.sourceLanguage)?.flag} →{' '}
                    {e.languages.map((l) => languageInfo(l)?.flag).join(' ')}
                  </div>
                </div>
                <Link className="btn btn-small" href={`/events/${e.id}`}>
                  {e.status === 'ended' ? 'Details' : 'Control room'}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Landing() {
  return (
    <div className="stack">
      <section className="hero">
        <h1>Every seat hears the speaker in their own language</h1>
        <p>
          Live AI translation for seminars, conferences and motivational talks. The speaker talks on stage as usual; the audience
          scans a QR code and listens on their phone, in Hindi, Nepali, French, Arabic and more, in a voice that carries the
          speaker’s energy.
        </p>
        <div className="row">
          <Link href="/register" className="btn btn-primary">
            Create an organizer account
          </Link>
          <Link href="/login" className="btn">
            Sign in
          </Link>
        </div>
      </section>
      <div className="steps">
        <div className="card">
          <h2>Connect the stage audio</h2>
          <p className="muted small">Plug the sound mixer or wireless mic receiver into a laptop and open the event console.</p>
        </div>
        <div className="card">
          <h2>Show the QR code</h2>
          <p className="muted small">Listeners scan it, pick a language and press play. No app to install.</p>
        </div>
        <div className="card">
          <h2>Go live</h2>
          <p className="muted small">AI translates each sentence and streams it to everyone on that language’s channel.</p>
        </div>
      </div>
    </div>
  );
}
