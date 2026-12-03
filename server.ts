/**
 * Custom server: one HTTP server for the Next.js app and the Socket.IO realtime channel.
 * Run with `npm run dev` (development) or `npm run build && npm start` (production).
 */
import { createServer } from 'node:http';
import next from 'next';
import { Server } from 'socket.io';
import { createServices } from './src/server/bootstrap';
import { loadConfig } from './src/server/config';
import { CLIENT_IP_HEADER } from './src/server/rateLimit';

const config = loadConfig();
const dev = config.NODE_ENV !== 'production';
for (const w of config.warnings) console.warn(`⚠ ${w}`);

const httpServer = createServer();
const app = next({ dev, hostname: 'localhost', port: config.PORT, httpServer });
const handle = app.getRequestHandler();

const io = new Server(httpServer, {
  maxHttpBufferSize: config.MAX_SEGMENT_BYTES + 64 * 1024,
  pingInterval: 20_000,
  pingTimeout: 20_000,
  // Leave other WebSocket upgrades (Next.js hot reload) alone instead of closing them.
  destroyUpgrade: false,
});

const { services, close } = await createServices(config, io).catch((err) => {
  console.error(databaseHelp(err) ?? err);
  process.exit(1);
});
await app.prepare();

httpServer.on('request', (req, res) => {
  if (req.url?.startsWith('/socket.io/')) return; // handled by Socket.IO
  // Record the real client address for rate limiting; never trust a client-sent value.
  const forwarded = config.TRUST_PROXY ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim() : '';
  req.headers[CLIENT_IP_HEADER] = forwarded || req.socket.remoteAddress || 'unknown';
  void handle(req, res);
});

httpServer.listen(config.PORT, config.HOSTNAME, () => {
  const p = services.providers;
  console.log(`AI Live Translator ready on http://localhost:${config.PORT} (${dev ? 'development' : 'production'})`);
  console.log(`  speech-to-text: ${p.stt.name} | translation: ${p.translator.name} | voice: ${p.tts.name}`);
});

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`${signal} received, shutting down`);
  setTimeout(() => process.exit(1), 10_000).unref();
  await close();
  await app.close?.();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

/** A readable explanation for the usual "database isn't there yet" failures. */
function databaseHelp(err: unknown): string | null {
  const e = err as { code?: string; errors?: { code?: string }[] };
  const code = e?.code ?? e?.errors?.[0]?.code;
  let url = config.DATABASE_URL;
  try {
    const u = new URL(url);
    if (u.password) u.password = '***';
    url = u.toString();
  } catch {
    /* keep as is */
  }
  const fix = `
  Start MySQL, then run npm run dev again. Either:
    • Homebrew: brew services start mysql@8.4
                mysql -u root -e "CREATE DATABASE translator; CREATE USER 'translator'@'localhost' IDENTIFIED BY 'translator'; GRANT ALL ON translator.* TO 'translator'@'localhost';"
    • Docker:   open Docker Desktop, then run: docker compose up -d
  Or point DATABASE_URL in .env at an existing MySQL database.`;
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND') return `\n✖ Can't reach MySQL at ${url}\n${fix}\n`;
  if (code === 'ER_BAD_DB_ERROR') return `\n✖ The database in DATABASE_URL (${url}) doesn't exist.\n${fix}\n`;
  if (code === 'ER_ACCESS_DENIED_ERROR' || code === 'ER_DBACCESS_DENIED_ERROR') {
    return `\n✖ MySQL refused the username/password in DATABASE_URL (${url}).\n${fix}\n`;
  }
  return null;
}
