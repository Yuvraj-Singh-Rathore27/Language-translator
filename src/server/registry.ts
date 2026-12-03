import type { AudioStore } from './audioStore';
import type { Config } from './config';
import type { Db } from './db/pool';
import type { LiveEvents } from './events/live';
import type { Providers } from './providers/types';
import type { RateLimiter } from './rateLimit';

export interface Services {
  config: Config;
  db: Db;
  providers: Providers;
  audio: AudioStore;
  live: LiveEvents;
  limiter: RateLimiter;
}

// Next.js bundles route handlers separately from server.ts, so module-level singletons
// would not be shared. The custom server puts the live instances here instead.
const KEY = Symbol.for('ai-live-translator.services');

type WithServices = typeof globalThis & { [KEY]?: Services };

export function setServices(s: Services | undefined): void {
  (globalThis as WithServices)[KEY] = s;
}

export function services(): Services {
  const s = (globalThis as WithServices)[KEY];
  if (!s) {
    throw new Error('Server services are not initialised. Start the app with `npm run dev` / `npm start` (server.ts), not `next dev`.');
  }
  return s;
}
