import type { DbClient } from './db/pool';

export interface UserRow {
  id: string;
  name: string;
  email: string;
  mobile: string | null;
  preferred_language: string;
  token_version: number;
  created_at: Date;
  password_hash?: string;
}

export function publicUser(u: UserRow) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    mobile: u.mobile,
    preferredLanguage: u.preferred_language,
    createdAt: u.created_at,
  };
}
export type PublicUser = ReturnType<typeof publicUser>;

export async function getUserRow(db: DbClient, id: string): Promise<UserRow | null> {
  const { rows } = await db.query<UserRow>('SELECT * FROM users WHERE id = ?', [id]);
  return rows[0] ?? null;
}

export async function getUser(db: DbClient, id: string): Promise<PublicUser | null> {
  const row = await getUserRow(db, id);
  return row ? publicUser(row) : null;
}
