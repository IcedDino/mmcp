import { z } from 'zod';
const httpsUrl = z
  .string()
  .url()
  .refine((v) => new URL(v).protocol === 'https:', 'HTTPS required');
const schema = z.object({
  MOODLE_URL: httpsUrl.default('https://aulavirtual.uaa.mx'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  PUBLIC_URL: z.string().url().default('http://localhost:3000'),
  TOKEN_FILE: z.string().default('.secrets/moodle.enc'),
  TOKEN_ENCRYPTED_B64: z
    .string()
    .max(8192)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/)
    .optional(),
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, '32-byte base64 key required'),
  AUTH_MODE: z.enum(['bearer', 'oauth']).default('bearer'),
  MCP_API_KEY: z.string().min(32).optional(),
  OAUTH_ISSUER: httpsUrl.optional(),
  OAUTH_JWKS_URL: httpsUrl.optional(),
  OAUTH_AUDIENCE: z.string().optional(),
  OAUTH_SUBJECT: z.string().optional(),
  MULTI_USER: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  TOKEN_DIRECTORY: z.string().min(1).optional(),
  ALLOWED_ORIGINS: z.string().default(''),
  ENABLE_ASSIGNMENT_UPLOADS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  FILE_DOWNLOAD_HOSTS: z
    .string()
    .default('files.oaiusercontent.com')
    .refine(
      (value) =>
        value
          .split(',')
          .every((host) => /^[a-z0-9]+(?:[.-][a-z0-9]+)*\.[a-z]{2,}$/.test(host.trim())),
      'Exact file hostnames required',
    ),
  NODE_ENV: z.string().default('development'),
});
export type Config = z.infer<typeof schema>;
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse({
    ...env,
    PUBLIC_URL: env.PUBLIC_URL ?? (env.RENDER === 'true' ? env.RENDER_EXTERNAL_URL : undefined),
  });
  if (!parsed.success)
    throw new Error(
      `Invalid configuration fields: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`,
    );
  const c = parsed.data;
  c.MOODLE_URL = c.MOODLE_URL.replace(/\/$/, '');
  c.PUBLIC_URL = c.PUBLIC_URL.replace(/\/$/, '');
  if (
    new URL(c.MOODLE_URL).pathname !== '/' ||
    new URL(c.MOODLE_URL).search ||
    new URL(c.MOODLE_URL).hash ||
    new URL(c.MOODLE_URL).username ||
    new URL(c.MOODLE_URL).password
  )
    throw new Error('MOODLE_URL must be a bare HTTPS origin');
  if (
    new URL(c.PUBLIC_URL).pathname !== '/' ||
    new URL(c.PUBLIC_URL).search ||
    new URL(c.PUBLIC_URL).hash ||
    new URL(c.PUBLIC_URL).username ||
    new URL(c.PUBLIC_URL).password
  )
    throw new Error('PUBLIC_URL must be a bare origin');
  if (c.AUTH_MODE === 'bearer' && !c.MCP_API_KEY) throw new Error('MCP_API_KEY required');
  if (
    c.AUTH_MODE === 'oauth' &&
    (!c.OAUTH_ISSUER ||
      !c.OAUTH_JWKS_URL ||
      !c.OAUTH_AUDIENCE ||
      (!c.MULTI_USER && !c.OAUTH_SUBJECT))
  )
    throw new Error('OAuth issuer, JWKS URL, audience, and single-user subject required');
  if (c.MULTI_USER && (c.AUTH_MODE !== 'oauth' || !c.TOKEN_DIRECTORY))
    throw new Error('Multi-user mode requires OAuth and an explicit persistent TOKEN_DIRECTORY.');
  if (c.NODE_ENV === 'production' && !c.PUBLIC_URL.startsWith('https://'))
    throw new Error('Production PUBLIC_URL requires HTTPS');
  return c;
}
