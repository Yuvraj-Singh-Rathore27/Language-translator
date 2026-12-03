import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AudienceClient } from '@/components/AudienceClient';
import { getEventByCode, publicEvent } from '@/server/events/model';
import { services } from '@/server/registry';

async function load(code: string) {
  return /^[A-Za-z0-9]{4,12}$/.test(code) ? getEventByCode(services().db, code) : null;
}

export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const event = await load((await params).code);
  return { title: event ? `${event.title} · Live translation` : 'Live translation' };
}

/** What listeners open from the QR code. No account needed. */
export default async function ListenPage({ params }: { params: Promise<{ code: string }> }) {
  const event = await load((await params).code);
  if (!event) notFound();
  return <AudienceClient event={publicEvent(event)} />;
}
