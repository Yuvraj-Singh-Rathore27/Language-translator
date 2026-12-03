import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import mysql from 'mysql2/promise';
import { Server } from 'socket.io';
import { io as connect, type Socket } from 'socket.io-client';
import { createServices } from '@/server/bootstrap';
import { loadConfig, type Config } from '@/server/config';
import type { Providers } from '@/server/providers/types';
import { CLIENT_IP_HEADER } from '@/server/rateLimit';
import * as register from '@/app/api/auth/register/route';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'mysql://translator:translator@localhost:3306/translator_test';

export function testConfig(extra: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DB,
    JWT_SECRET: 'test-secret-test-secret-test-secret',
    SPEECH_PROVIDER: 'mock',
    TRANSLATION_PROVIDER: 'mock',
    ...extra,
  });
}

/** Drops and recreates the test database. The test user needs ALL privileges on it. */
export async function resetDatabase() {
  const url = new URL(TEST_DB);
  const name = url.pathname.slice(1);
  if (!/^[A-Za-z0-9_]*test[A-Za-z0-9_]*$/.test(name)) throw new Error(`Refusing to reset "${name}": test database names must contain "test"`);
  url.pathname = '/';
  const conn = await mysql.createConnection({ uri: url.toString() });
  await conn.query(`DROP DATABASE IF EXISTS \`${name}\``);
  await conn.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4`);
  await conn.end();
}

/** Real MySQL + real Socket.IO server; route handlers are called directly. */
export async function startServer(config = testConfig(), overrides: { providers?: Providers } = {}) {
  const httpServer = createServer();
  const io = new Server(httpServer);
  const { services, close } = await createServices(config, io, overrides);
  await new Promise<void>((resolve) => httpServer.listen(0, resolve));
  const { port } = httpServer.address() as AddressInfo;
  return { services, close, url: `http://localhost:${port}` };
}

type Handler = (req: Request, ctx: any) => Response | Promise<Response>;

interface CallOptions {
  method?: string;
  path?: string;
  body?: unknown;
  form?: FormData;
  token?: string;
  cookie?: string;
  origin?: string;
  params?: Record<string, string>;
}

export async function call(handler: Handler, opts: CallOptions = {}) {
  const headers = new Headers({ host: 'localhost:3000', [CLIENT_IP_HEADER]: '127.0.0.1' });
  if (opts.token) headers.set('authorization', `Bearer ${opts.token}`);
  if (opts.cookie) headers.set('cookie', opts.cookie);
  if (opts.origin) headers.set('origin', opts.origin);
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers.set('content-type', 'application/json');
  }
  const req = new Request(`http://localhost:3000${opts.path ?? '/api/test'}`, { method: opts.method ?? 'GET', headers, body });
  const res = await handler(req, { params: Promise.resolve(opts.params ?? {}) });
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await res.json() : type.startsWith('audio/') ? Buffer.from(await res.arrayBuffer()) : await res.text();
  return { status: res.status, body: data as any, headers: res.headers };
}

let counter = 0;
export async function registerUser(overrides: Partial<{ name: string; preferredLanguage: string }> = {}) {
  counter++;
  const res = await call(register.POST, {
    method: 'POST',
    body: {
      name: overrides.name ?? `User ${counter}`,
      email: `user${counter}-${Date.now()}@example.com`,
      password: 'correct horse battery',
      preferredLanguage: overrides.preferredLanguage ?? 'en',
    },
  });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { token: string; user: { id: string; name: string; email: string } };
}

export function socketFor(url: string, auth: { token?: string; cookie?: string }): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = connect(url, {
      auth: auth.token ? { token: auth.token } : undefined,
      extraHeaders: auth.cookie ? { cookie: auth.cookie } : undefined,
      transports: auth.cookie ? ['polling', 'websocket'] : ['websocket'],
      reconnection: false,
    });
    s.once('connect', () => resolve(s));
    s.once('connect_error', reject);
  });
}

export function emitAck<T = any>(socket: Socket, event: string, payload: unknown): Promise<T> {
  return new Promise((resolve) => socket.emit(event, payload, (res: T) => resolve(res)));
}

export function nextEvent<T = any>(socket: Socket, event: string, timeoutMs = 5000, filter: (p: T) => boolean = () => true): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timed out waiting for ${event}`));
    }, timeoutMs);
    function handler(payload: T) {
      if (!filter(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    }
    socket.on(event, handler);
  });
}

export const baseEvent = {
  title: 'Motivational Summit 2026',
  speakerName: 'Asha Rai',
  venue: 'Main Stage',
  sourceLanguage: 'en',
  languages: ['hi', 'ne'],
};

export function audioForm(fields: Record<string, string>, text: string, type = 'text/plain') {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  form.set('audio', new Blob([text], { type }), 'segment');
  return form;
}
