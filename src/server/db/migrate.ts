import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Db } from './pool';

// migrations/ sits at the project root; scripts run from there.
const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');
const LOCK = 'ai_live_translator_migrations';

/** Splits a migration file into statements. Comments go on their own lines and contain no semicolons. */
export function splitStatements(sql: string): string[] {
  return sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Applies pending migrations/*.sql files in name order. Note that MySQL commits schema
 * changes immediately, so a migration that fails halfway is not rolled back.
 */
export async function migrate(db: Db, log: (msg: string) => void = console.log): Promise<void> {
  const conn = await db.connect();
  try {
    // A named lock keeps several app instances from migrating at the same time.
    await conn.query('SELECT GET_LOCK(?, 60)', [LOCK]);
    await conn.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name VARCHAR(255) NOT NULL PRIMARY KEY,
         applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
       )`,
    );
    const { rows } = await conn.query<{ name: string }>('SELECT name FROM schema_migrations');
    const applied = new Set(rows.map((r) => r.name));
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      try {
        for (const statement of splitStatements(sql)) await conn.query(statement);
      } catch (err) {
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
      await conn.query('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
      log(`[db] applied migration ${file}`);
    }
  } finally {
    await conn.query('SELECT RELEASE_LOCK(?)', [LOCK]).catch(() => {});
    conn.release();
  }
}

// `npm run migrate`
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { createPool } = await import('./pool');
  const db = createPool(process.env.DATABASE_URL ?? 'mysql://translator:translator@localhost:3306/translator');
  try {
    await migrate(db);
    console.log('[db] migrations up to date');
  } finally {
    await db.end();
  }
}
