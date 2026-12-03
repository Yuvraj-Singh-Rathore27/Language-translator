import type { Server } from 'socket.io';
import { AudioStore } from './audioStore';
import type { Config } from './config';
import { migrate } from './db/migrate';
import { createPool } from './db/pool';
import { LiveEvents } from './events/live';
import { registerRealtime } from './events/realtime';
import { createProviders } from './providers';
import type { Providers } from './providers/types';
import { RateLimiter } from './rateLimit';
import { setServices, type Services } from './registry';

/** Creates the database pool, AI providers and live event engine, and registers them for route handlers. */
export async function createServices(config: Config, io: Server, overrides: { providers?: Providers } = {}) {
  const db = createPool(config.DATABASE_URL);
  if (config.AUTO_MIGRATE) await migrate(db, config.NODE_ENV === 'test' ? () => {} : console.log);

  const providers = overrides.providers ?? createProviders(config);
  const audio = new AudioStore(config.AUDIO_TTL_SECONDS * 1000);
  const live = new LiveEvents(config, db, io, providers, audio);
  registerRealtime(io, config, db, live);
  const limiter = new RateLimiter(config.NODE_ENV !== 'test');

  const services: Services = { config, db, providers, audio, live, limiter };
  setServices(services);

  // Housekeeping: optional transcript retention.
  async function housekeeping() {
    if (config.TRANSCRIPT_RETENTION_DAYS <= 0) return;
    try {
      await db.query('DELETE FROM event_segments WHERE created_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL ? DAY)', [
        config.TRANSCRIPT_RETENTION_DAYS,
      ]);
    } catch (err) {
      console.error('[housekeeping] failed', err);
    }
  }
  const timer = setInterval(() => void housekeeping(), 60 * 60 * 1000);
  timer.unref();
  void housekeeping();

  return {
    services,
    async close() {
      clearInterval(timer);
      live.close();
      audio.close();
      limiter.close();
      await new Promise<void>((resolve) => io.close(() => resolve()));
      await db.end();
      setServices(undefined);
    },
  };
}
