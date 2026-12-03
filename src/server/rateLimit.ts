import { HttpError } from './http';

/** Fixed-window, in-memory rate limiter. Per process; use Redis when running several instances. */
export class RateLimiter {
  private windows = new Map<string, { count: number; resetAt: number }>();
  private timer: NodeJS.Timeout;

  constructor(private enabled = true) {
    this.timer = setInterval(() => {
      const now = Date.now();
      for (const [k, w] of this.windows) if (w.resetAt < now) this.windows.delete(k);
    }, 60_000);
    this.timer.unref();
  }

  check(key: string, limit: number, windowMs = 60_000): void {
    if (!this.enabled) return;
    const now = Date.now();
    const w = this.windows.get(key);
    if (!w || w.resetAt < now) {
      this.windows.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }
    if (++w.count > limit) {
      throw new HttpError(429, 'Too many requests. Please wait a moment.', 'rate_limited');
    }
  }

  close(): void {
    clearInterval(this.timer);
  }
}

/** Set by server.ts from the socket address (or the trusted proxy's X-Forwarded-For), overwriting any client value. */
export const CLIENT_IP_HEADER = 'x-lt-client-ip';

export function clientIp(req: Request): string {
  return req.headers.get(CLIENT_IP_HEADER) || 'unknown';
}
