import Link from 'next/link';
import { getSessionUser } from '@/server/session';

/** Organizer pages: header with navigation. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  return (
    <>
      <header className="header">
        <div className="header-inner">
          <Link href="/" className="brand">
            <span className="brand-mark" aria-hidden>
              文A
            </span>
            <span className="brand-text">Live Translator</span>
          </Link>
          {user ? (
            <>
              <nav className="nav" aria-label="Main">
                <Link href="/">Events</Link>
                <Link href="/events/new">New event</Link>
                <Link href="/settings">Settings</Link>
              </nav>
              <span className="header-user">{user.name}</span>
            </>
          ) : (
            <>
              <span className="spacer" />
              <Link href="/login" className="btn btn-small">
                Sign in
              </Link>
            </>
          )}
        </div>
      </header>
      <main className="container">{children}</main>
    </>
  );
}
