import { createHash, hkdfSync } from 'node:crypto';
import { join } from 'node:path';
import { TokenStore, type TokenRecord } from './store.js';
import type { AccessIdentity } from './access.js';
import { MoodleClient } from '../moodle/client.js';

/** Each identity gets an independently addressed encrypted file and client/cache. */
export class AccountCredentials {
  constructor(
    private directory: string,
    private encryptionKey: Buffer,
  ) {}
  identityKey(identity: AccessIdentity): string {
    return createHash('sha256')
      .update(JSON.stringify([identity.issuer, identity.subject]))
      .digest('hex');
  }
  private store(identity: AccessIdentity) {
    const identityKey = this.identityKey(identity);
    const key = Buffer.from(
      hkdfSync(
        'sha256',
        this.encryptionKey,
        Buffer.from(identityKey, 'hex'),
        'uaa-moodle-account-token-v1',
        32,
      ),
    );
    return new TokenStore(join(this.directory, identityKey + '.enc'), key);
  }
  async read(identity: AccessIdentity) {
    return this.store(identity).read();
  }
  async write(identity: AccessIdentity, record: TokenRecord) {
    return this.store(identity).write(record);
  }
  async remove(identity: AccessIdentity) {
    return this.store(identity).remove();
  }
}
export function accountClientFactory(
  accounts: AccountCredentials,
  site: string,
  fetcher: typeof fetch = fetch,
) {
  const clients = new Map<string, MoodleClient>();
  return (identity: AccessIdentity) => {
    const key = accounts.identityKey(identity);
    const existing = clients.get(key);
    if (existing) {
      clients.delete(key);
      clients.set(key, existing);
      return existing;
    }
    if (clients.size >= 128) clients.delete(clients.keys().next().value!);
    const client = new MoodleClient(
      site,
      async () => (await accounts.read(identity)).token,
      fetcher,
    );
    clients.set(key, client);
    return client;
  };
}
