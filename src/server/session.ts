import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { SESSION_COOKIE, verifyToken } from './auth';
import { getUser, type PublicUser } from './queries';
import { services } from './registry';

/** The signed-in user for a server component, or null. */
export async function getSessionUser(): Promise<PublicUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const { config, db } = services();
  try {
    const user = await verifyToken(config, db, token);
    return await getUser(db, user.id);
  } catch {
    return null;
  }
}

/** Like getSessionUser, but sends visitors to the sign-in page and back here afterwards. */
export async function requireSessionUser(returnTo: string): Promise<PublicUser> {
  const user = await getSessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(returnTo)}`);
  return user;
}
