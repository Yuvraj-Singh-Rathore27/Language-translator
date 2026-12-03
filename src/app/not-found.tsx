import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="narrow card center">
      <h1>Not found</h1>
      <p className="muted">This page or conversation doesn’t exist, or you’re not part of it.</p>
      <Link href="/" className="btn">
        Go home
      </Link>
    </div>
  );
}
