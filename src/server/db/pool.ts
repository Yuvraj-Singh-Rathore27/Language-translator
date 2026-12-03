import mysql from 'mysql2/promise';
import type { FieldPacket, PoolConnection, ResultSetHeader } from 'mysql2/promise';

export interface QueryResult<T> {
  rows: T[];
  /** Rows changed by INSERT/UPDATE/DELETE (0 for SELECT) */
  affectedRows: number;
}

/** One connection: use inside transactions. */
export interface DbClient {
  query<T = any>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface Db extends DbClient {
  /** Runs `work` in a transaction on one connection; commits, or rolls back if it throws. */
  transaction<R>(work: (tx: DbClient) => Promise<R>): Promise<R>;
  /** A dedicated connection (for session-level things like named locks). Call release() when done. */
  connect(): Promise<DbClient & { release(): void }>;
  end(): Promise<void>;
}

function toResult<T>([result]: [unknown, FieldPacket[] | undefined]): QueryResult<T> {
  if (Array.isArray(result)) return { rows: result as T[], affectedRows: 0 };
  return { rows: [], affectedRows: (result as ResultSetHeader).affectedRows ?? 0 };
}

function wrap(conn: PoolConnection): DbClient & { release(): void } {
  return {
    query: async (sql, params = []) => toResult(await conn.query(sql, params)),
    release: () => conn.release(),
  };
}

/** True for MySQL's duplicate-key error (unique index violation). */
export function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: string })?.code === 'ER_DUP_ENTRY';
}

export function createPool(url: string): Db {
  const pool = mysql.createPool({
    uri: url,
    connectionLimit: 10,
    charset: 'utf8mb4',
    // Store and read every timestamp as UTC.
    timezone: 'Z',
    // MySQL has no boolean type: BOOLEAN columns are TINYINT(1). Return them as true/false.
    typeCast(field, next) {
      if (field.type === 'TINY' && field.length === 1) {
        const v = field.string();
        return v === null ? null : v === '1';
      }
      return next();
    },
  });
  // Make NOW()/CURRENT_TIMESTAMP and stored DATETIMEs agree on UTC.
  pool.pool.on('connection', (conn) => {
    conn.query("SET time_zone = '+00:00'");
  });

  return {
    query: async (sql, params = []) => toResult(await pool.query(sql, params)),
    async transaction(work) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const result = await work(wrap(conn));
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback().catch(() => {});
        throw err;
      } finally {
        conn.release();
      }
    },
    connect: async () => wrap(await pool.getConnection()),
    end: () => pool.end(),
  };
}
