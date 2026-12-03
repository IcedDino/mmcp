import { request } from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { z } from 'zod';
import { AppError } from '../moodle/errors.js';

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 5;
export const hostedFileSchema = z
  .object({
    download_url: z.string().url().max(8192),
    file_id: z.string().min(1).max(256),
    mime_type: z.string().max(128).optional(),
    file_name: z.string().max(256).optional(),
  })
  .strict();
export const base64FileSchema = z
  .object({
    filename: z.string().min(1).max(256),
    content_base64: z
      .string()
      .min(4)
      .max(Math.ceil(MAX_UPLOAD_BYTES / 3) * 4),
  })
  .strict();
export type UploadFile = { filename: string; bytes: Uint8Array };
export function validateFiles(files: UploadFile[]): void {
  if (
    !files.length ||
    files.length > MAX_UPLOAD_FILES ||
    files.reduce((n, f) => n + f.bytes.byteLength, 0) > MAX_UPLOAD_BYTES
  )
    throw new AppError('FILE_LIMIT', 'Upload one to five files, at most 8 MiB total.');
  const names = new Set<string>();
  for (const file of files) {
    if (
      !file.filename ||
      file.filename.startsWith('.') ||
      /[\x00-\x1f\x7f/\\<>:"|?*]/.test(file.filename) ||
      file.filename !== file.filename.trim() ||
      Buffer.byteLength(file.filename) > 180 ||
      !file.bytes.byteLength
    )
      throw new AppError(
        'INVALID_FILE',
        'Files need a plain filename (no paths or control characters) and nonempty content.',
      );
    if (
      !/\.(pdf|docx?|pptx?|xlsx?|csv|txt|md|png|jpe?g|zip|py|js|ts|java|c|cpp|h|json|ipynb)$/i.test(
        file.filename,
      )
    )
      throw new AppError(
        'FILE_TYPE',
        'Unsupported assignment attachment extension. Use a supported document, image, archive or source file.',
      );
    const name = file.filename.normalize('NFC').toLowerCase();
    if (names.has(name))
      throw new AppError('INVALID_FILE', 'Duplicate filenames are not supported.');
    names.add(name);
  }
}
export function decodeFiles(input: z.infer<typeof base64FileSchema>[]): UploadFile[] {
  const files = input.map((file) => {
    if (file.content_base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.content_base64))
      throw new AppError('INVALID_FILE', 'File content must be canonical base64.');
    const bytes = Buffer.from(file.content_base64, 'base64');
    if (bytes.toString('base64') !== file.content_base64)
      throw new AppError('INVALID_FILE', 'File content must be canonical base64.');
    return { filename: file.filename, bytes };
  });
  validateFiles(files);
  return files;
}
const blocked = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(address, prefix, 'ipv4');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
blocked.addSubnet('2001::', 23, 'ipv6');
blocked.addSubnet('2001:db8::', 32, 'ipv6');
blocked.addSubnet('2002::', 16, 'ipv6');
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  return family === 4
    ? !blocked.check(address, 'ipv4')
    : family === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}
export function validateDownloadUrl(raw: string, allowedHosts: string[]): URL {
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    url.port ||
    isIP(url.hostname) ||
    !allowedHosts.includes(url.hostname)
  )
    throw new AppError(
      'FILE_SOURCE_DENIED',
      'File download requires an explicitly allowed HTTPS file host with no alternate port, credentials or fragment.',
    );
  return url;
}
/** TLS uses the original hostname; DNS is checked and pinned to a public address. */
export async function downloadHostedFile(raw: string, allowedHosts: string[]): Promise<Uint8Array> {
  const url = validateDownloadUrl(raw, allowedHosts);
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const addresses = await Promise.race([
      lookup(url.hostname, { all: true }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new AppError('FILE_DOWNLOAD_FAILED', 'File hostname lookup timed out.')),
          5_000,
        );
        timer.unref();
      }),
    ]).finally(() => clearTimeout(timer));
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address)))
      throw new AppError('FILE_SOURCE_DENIED', 'File host resolved to a restricted address.');
    const address = addresses[0]!;
    return await new Promise<Uint8Array>((resolve, reject) => {
      const req = request(
        url,
        {
          method: 'GET',
          family: address.family,
          signal: AbortSignal.timeout(20_000),
          lookup: (_name, _opts, cb) => cb(null, address.address, address.family),
        },
        (response) => {
          if (
            response.statusCode !== 200 ||
            Number(response.headers['content-length']) > MAX_UPLOAD_BYTES
          ) {
            response.resume();
            reject(
              new AppError(
                'FILE_DOWNLOAD_FAILED',
                'File download was rejected. Redirects are not followed; use a fresh authorized file URL.',
              ),
            );
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_UPLOAD_BYTES) {
              response.destroy();
              reject(new AppError('FILE_LIMIT', 'File exceeds the 8 MiB limit.'));
              return;
            }
            chunks.push(chunk);
          });
          response.on('end', () => resolve(Buffer.concat(chunks)));
          response.on('error', () =>
            reject(new AppError('FILE_DOWNLOAD_FAILED', 'File download failed or timed out.')),
          );
        },
      );
      req.on('error', () =>
        reject(new AppError('FILE_DOWNLOAD_FAILED', 'File download failed or timed out.')),
      );
      req.end();
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('FILE_DOWNLOAD_FAILED', 'File download failed or timed out.');
  }
}
