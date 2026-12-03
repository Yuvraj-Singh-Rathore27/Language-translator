import { HttpError } from './http';

/** Reads a multipart body after checking its declared size, and returns the "audio" file as a Buffer. */
export async function readAudioForm(req: Request, maxBytes: number): Promise<{ form: FormData; audio: Buffer; mimeType: string }> {
  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > maxBytes + 64 * 1024) throw new HttpError(413, 'Audio segment too large', 'segment_too_large');
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new HttpError(400, 'Expected multipart form data', 'validation_error');
  }
  const file = form.get('audio');
  if (!(file instanceof Blob)) throw new HttpError(400, 'audio file is required', 'validation_error');
  if (file.size === 0) throw new HttpError(400, 'Empty audio segment', 'empty_audio');
  if (file.size > maxBytes) throw new HttpError(413, 'Audio segment too large', 'segment_too_large');
  return { form, audio: Buffer.from(await file.arrayBuffer()), mimeType: file.type || 'audio/webm' };
}
