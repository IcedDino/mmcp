import pino from 'pino';
import { loadConfig } from './config/index.js';
import { TokenStore } from './auth/store.js';
import { MoodleClient } from './moodle/client.js';
import { createApp } from './app.js';
import { AccountCredentials, accountClientFactory } from './auth/accounts.js';
const log = pino({
  redact: {
    paths: [
      'token',
      'wstoken',
      'privatetoken',
      'password',
      'authorization',
      'req.headers.authorization',
      'req.body',
      'res.body',
    ],
    censor: '[REDACTED]',
  },
});
try {
  const config = loadConfig();
  const store = new TokenStore(
    config.TOKEN_FILE,
    Buffer.from(config.TOKEN_ENCRYPTION_KEY, 'base64'),
    config.TOKEN_ENCRYPTED_B64,
  );
  const client = new MoodleClient(config.MOODLE_URL, async () => (await store.read()).token);
  const accounts = config.MULTI_USER
    ? new AccountCredentials(
        config.TOKEN_DIRECTORY!,
        Buffer.from(config.TOKEN_ENCRYPTION_KEY, 'base64'),
      )
    : undefined;
  const server = createApp(
    config,
    accounts ? accountClientFactory(accounts, config.MOODLE_URL) : client,
    undefined,
    accounts,
  ).listen(config.PORT, '0.0.0.0', () => log.info({ port: config.PORT, event: 'listening' }));
  server.requestTimeout = 120_000;
  server.headersTimeout = 10_000;
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    log.info({ event: 'shutdown' });
    server.close(() => process.exit(0));
    setTimeout(() => {
      server.closeAllConnections();
      process.exit(1);
    }, 15_000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
} catch {
  log.fatal({
    event: 'startup_failed',
    message: 'Check required environment configuration. Values omitted for security.',
  });
  process.exitCode = 1;
}
