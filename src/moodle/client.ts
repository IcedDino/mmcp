import { z } from 'zod';
import { createHash } from 'node:crypto';
import { Cache } from '../cache/cache.js';
import { AppError } from './errors.js';
import { siteSchema } from './schemas.js';
import { requestSchemas, type MoodleFunction, type MoodleRequest } from './requests.js';
export type Params = Record<string, unknown>;
export function encode(params: Params) {
  const body = new URLSearchParams();
  function add(key: string, value: unknown) {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) value.forEach((v, i) => add(`${key}[${i}]`, v));
    else if (typeof value === 'object')
      Object.entries(value).forEach(([k, v]) => add(`${key}[${k}]`, v));
    else body.append(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
  }
  Object.entries(params).forEach(([k, v]) => add(k, v));
  return body;
}
export class MoodleClient {
  private cache = new Cache();
  private nextRequest = 0;
  private identity: string | undefined;
  constructor(
    readonly site: string,
    private token: () => Promise<string>,
    private fetcher: typeof fetch = fetch,
    private sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    private timeout = 15_000,
  ) {}
  async call<N extends MoodleFunction, T>(
    name: N,
    params: MoodleRequest<N>,
    schema: z.ZodType<T>,
    live = false,
  ): Promise<{ data: T; cached: boolean; fetchedAt: string }> {
    if (!Object.hasOwn(requestSchemas, name))
      throw new AppError(
        'READ_ONLY_VIOLATION',
        'This client permits only explicitly approved read functions.',
      );
    if (!requestSchemas[name].safeParse(params).success)
      throw new AppError('INVALID_INPUT', 'Invalid Moodle read request parameters.');
    const token = await this.token();
    const identity = createHash('sha256').update(token).digest('hex');
    if (identity !== this.identity) {
      this.cache.clear();
      this.identity = identity;
    }
    if (name !== 'core_webservice_get_site_info') {
      const info = await this.call('core_webservice_get_site_info', {}, siteSchema);
      if (!info.data.functions.some((f) => f.name === name))
        throw new AppError(
          'UNSUPPORTED_FUNCTION',
          `Your Moodle service does not advertise ${name}.`,
        );
    }
    const key = name + JSON.stringify(params);
    const cached = !live && this.cache.get(key);
    if (cached)
      return {
        data: schema.parse(cached.value),
        cached: true,
        fetchedAt: new Date(cached.fetchedAt).toISOString(),
      };
    for (let attempt = 0; attempt < 3; attempt++) {
      const slot = Math.max(Date.now(), this.nextRequest);
      this.nextRequest = slot + 250;
      await this.sleep(Math.max(0, slot - Date.now()));
      try {
        const response = await this.fetcher(`${this.site}/webservice/rest/server.php`, {
          method: 'POST',
          body: encode({ ...params, wstoken: token, wsfunction: name, moodlewsrestformat: 'json' }),
          signal: AbortSignal.timeout(this.timeout),
          redirect: 'error',
        });
        if (response.status === 429 || response.status >= 500) {
          await response.body?.cancel();
          throw new AppError('UPSTREAM_TRANSIENT', 'Moodle temporarily unavailable.', true);
        }
        if (!response.ok) {
          await response.body?.cancel();
          throw new AppError('UPSTREAM_HTTP', 'Moodle rejected the request.');
        }
        const text = await readBounded(response, 4 * 1024 * 1024);
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          throw new AppError('INVALID_RESPONSE', 'Moodle returned invalid JSON.');
        }
        const err = z
          .object({ exception: z.string().optional(), errorcode: z.string() })
          .safeParse(raw);
        if (err.success) {
          if (
            ['invalidtoken', 'accessexception', 'invalidatedtoken'].includes(err.data.errorcode)
          ) {
            this.cache.clear();
            throw new AppError(
              err.data.errorcode === 'accessexception' ? 'ACCESS_DENIED' : 'AUTH_REQUIRED',
              'Moodle access rejected. Check service permissions or reauthenticate.',
            );
          }
          throw new AppError('MOODLE_ERROR', 'Moodle could not complete this read request.');
        }
        const parsed = schema.safeParse(raw);
        if (!parsed.success)
          throw new AppError(
            'INVALID_RESPONSE',
            'Moodle response did not match the supported schema.',
          );
        this.cache.set(key, parsed.data);
        return { data: parsed.data, cached: false, fetchedAt: new Date().toISOString() };
      } catch (e) {
        const error =
          e instanceof AppError
            ? e
            : new AppError('UPSTREAM_TRANSIENT', 'Moodle request failed or timed out.', true);
        if (!error.retryable || attempt === 2) throw error;
        await this.sleep(500 * 2 ** attempt + Math.random() * 100);
      }
    }
    throw new AppError('INTERNAL_ERROR', 'Request failed.');
  }
  async resource(url: string) {
    const target = new URL(url);
    if (
      target.origin !== new URL(this.site).origin ||
      !target.pathname.startsWith('/webservice/pluginfile.php/') ||
      target.username ||
      target.password
    )
      throw new AppError(
        'RESOURCE_DENIED',
        'Only authorized Moodle web-service files are supported.',
      );
    target.search = '';
    target.searchParams.set('token', await this.token());
    const response = await this.fetcher(target, {
      signal: AbortSignal.timeout(this.timeout),
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new AppError('RESOURCE_DENIED', 'Resource unavailable or authorization expired.');
    }
    const type = response.headers.get('content-type')?.split(';')[0]?.trim();
    if (!type || !['text/plain', 'text/markdown', 'application/pdf'].includes(type)) {
      await response.body?.cancel();
      throw new AppError(
        'RESOURCE_TYPE',
        'Only plain text, Markdown, and PDF files are supported.',
      );
    }
    const bytes = await readBounded(response, 2 * 1024 * 1024, true);
    return {
      mimeType: type,
      encoding: type === 'application/pdf' ? 'base64' : 'utf8',
      content: Buffer.from(bytes).toString(type === 'application/pdf' ? 'base64' : 'utf8'),
    };
  }
}
export async function readBounded(response: Response, max: number, binary?: false): Promise<string>;
export async function readBounded(response: Response, max: number, binary: true): Promise<Buffer>;
export async function readBounded(
  response: Response,
  max: number,
  binary = false,
): Promise<string | Buffer> {
  if (Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel();
    throw new AppError('RESPONSE_TOO_LARGE', 'Response exceeds the size limit.');
  }
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader)
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) {
          await reader.cancel();
          throw new AppError('RESPONSE_TOO_LARGE', 'Response exceeds the size limit.');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  const data = Buffer.concat(chunks);
  return binary ? data : data.toString('utf8');
}
