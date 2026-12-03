import { z } from 'zod';

/** An error whose status and message are safe to show the client. */
export class HttpError extends Error {
  // Checked by duck typing: route bundles and the custom server load separate copies of this class.
  readonly isHttpError = true;
  constructor(
    public status: number,
    message: string,
    public code = 'error',
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function isHttpError(err: unknown): err is HttpError {
  return typeof err === 'object' && err !== null && (err as HttpError).isHttpError === true;
}

export function validate<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value ?? {});
  if (!result.success) {
    const first = result.error.issues[0];
    const where = first?.path.length ? `${first.path.join('.')}: ` : '';
    throw new HttpError(400, `${where}${first?.message ?? 'Invalid request'}`, 'validation_error');
  }
  return result.data;
}

const MAX_JSON_BYTES = 100_000;

export async function readJson<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  const text = await req.text();
  if (text.length > MAX_JSON_BYTES) throw new HttpError(413, 'Request body too large', 'too_large');
  let body: unknown = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(400, 'Request body must be JSON', 'invalid_json');
    }
  }
  return validate(schema, body);
}

export function errorResponse(err: unknown): Response {
  if (isHttpError(err)) {
    return Response.json({ error: { code: err.code, message: err.message } }, { status: err.status });
  }
  console.error('[api] unhandled error', err);
  return Response.json({ error: { code: 'internal_error', message: 'Something went wrong' } }, { status: 500 });
}

/** Wraps a route handler so thrown HttpErrors become JSON error responses. */
export function route<C = unknown>(handler: (req: Request, ctx: C) => Promise<Response>) {
  return async (req: Request, ctx: C): Promise<Response> => {
    try {
      return await handler(req, ctx);
    } catch (err) {
      return errorResponse(err);
    }
  };
}

export type IdParams = { params: Promise<{ id: string }> };
