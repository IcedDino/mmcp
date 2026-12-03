import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { AppError } from '../moodle/errors.js';
const record = z.object({
  token: z.string().regex(/^[a-fA-F0-9]{32}$/),
  createdAt: z.string(),
  expiresAt: z.number().optional(),
});
export type TokenRecord = z.infer<typeof record>;
export class TokenStore {
  constructor(
    private path: string,
    private key: Buffer,
    private encryptedBlob?: string,
  ) {
    if (key.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must decode to 32 bytes');
  }
  async read(): Promise<TokenRecord> {
    try {
      const blob = this.encryptedBlob
        ? Buffer.from(this.encryptedBlob, 'base64')
        : await readFile(this.path);
      const decipher = createDecipheriv('aes-256-gcm', this.key, blob.subarray(0, 12));
      decipher.setAuthTag(blob.subarray(12, 28));
      const value = record.parse(
        JSON.parse(
          Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]).toString(),
        ),
      );
      if (value.expiresAt && value.expiresAt <= Date.now() / 1000)
        throw new AppError('AUTH_REQUIRED', 'Token expired. Run npm run auth locally.');
      return value;
    } catch {
      throw new AppError(
        'AUTH_REQUIRED',
        'Moodle token unavailable or expired. Run npm run auth locally and replace the encrypted token configuration.',
      );
    }
  }
  async write(value: TokenRecord) {
    const parsed = record.parse(value);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(parsed)), cipher.final()]);
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const temp = `${this.path}.${randomBytes(8).toString('hex')}`;
    await writeFile(temp, Buffer.concat([iv, cipher.getAuthTag(), body]), { mode: 0o600 });
    await rename(temp, this.path);
  }
  async remove() {
    await rm(this.path, { force: true });
  }
}
