import { redirect } from 'next/navigation';
import { safeNext } from '@/client/api';
import { AuthForm } from '@/components/AuthForm';
import { getSessionUser } from '@/server/session';

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  if (await getSessionUser()) redirect(safeNext(next));
  return <AuthForm mode="register" next={next} />;
}
