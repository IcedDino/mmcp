import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, access, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export const CALLBACK_APP_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.uaamoodlemcp.authcallback</string>
<key>CFBundleName</key><string>UAA Moodle Auth Callback</string>
<key>CFBundleExecutable</key><string>callback</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>LSUIElement</key><true/>
<key>NSPrincipalClass</key><string>NSApplication</string>
<key>CFBundleURLTypes</key><array><dict>
<key>CFBundleURLName</key><string>Personal Moodle authentication callback</string>
<key>CFBundleTypeRole</key><string>Viewer</string>
<key>CFBundleURLSchemes</key><array><string>uaamcp</string></array>
</dict></array>
</dict></plist>`;

export type CommandRunner = (file: string, args: string[]) => Promise<void>;
const runFile = promisify(execFile);
const run: CommandRunner = async (file, args) => {
  await runFile(file, args, { timeout: 60_000, maxBuffer: 1024 * 1024 });
};

export function validateLoopbackEndpoint(endpoint: string) {
  const url = new URL(endpoint);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/[a-f0-9]{64}$/.test(url.pathname)
  ) {
    throw new Error('Callback forwarding requires the private loopback helper URL.');
  }
}

export async function prepareMacCallback(options: {
  endpoint: string;
  expiresAt: number;
  launchUrl?: string;
  root?: string;
  platform?: string;
  runner?: CommandRunner;
}): Promise<{ available: boolean; reason?: string; cleanup: () => Promise<void> }> {
  validateLoopbackEndpoint(options.endpoint);
  if (options.launchUrl) {
    const launch = new URL(options.launchUrl);
    if (
      launch.origin !== 'https://aulavirtual.uaa.mx' ||
      launch.pathname !== '/admin/tool/mobile/launch.php' ||
      launch.username ||
      launch.password ||
      launch.hash ||
      launch.searchParams.get('service') !== 'moodle_mobile_app' ||
      launch.searchParams.get('urlscheme') !== 'uaamcp' ||
      [...launch.searchParams].length !== 3 ||
      !/^[a-f0-9]{64}$/.test(launch.searchParams.get('passport') ?? '') ||
      [...launch.searchParams.keys()].some(
        (key) => !['service', 'passport', 'urlscheme'].includes(key),
      )
    )
      throw new Error('System sign-in requires the official UAA mobile launch URL.');
  }
  if (
    !Number.isFinite(options.expiresAt) ||
    options.expiresAt <= Date.now() / 1000 ||
    options.expiresAt > Date.now() / 1000 + 901
  ) {
    throw new Error('Callback configuration must expire within fifteen minutes.');
  }
  if ((options.platform ?? process.platform) !== 'darwin')
    return { available: false, cleanup: async () => {} };
  const runner = options.runner ?? run;
  const root = resolve(options.root ?? process.cwd());
  const app = join(root, '.secrets', 'UAA Moodle Auth Callback.app');
  const contents = join(app, 'Contents');
  const executable = join(contents, 'MacOS', 'callback');
  const resources = join(contents, 'Resources');
  const configPath = join(resources, 'loopback.json');
  const marker = join(resources, 'source.sha256');
  const cleanup = async () => {
    try {
      const current = JSON.parse(await readFile(configPath, 'utf8')) as { endpoint?: string };
      if (current.endpoint === options.endpoint) await rm(configPath, { force: true });
    } catch {
      /* No credential payload is logged during cleanup. */
    }
  };
  let stage = 'Xcode Command Line Tools check';
  try {
    await runner('/usr/bin/xcode-select', ['--print-path']);
    await mkdir(join(contents, 'MacOS'), { recursive: true, mode: 0o700 });
    await mkdir(resources, { recursive: true, mode: 0o700 });
    await writeFile(join(contents, 'Info.plist'), CALLBACK_APP_PLIST, { mode: 0o600 });
    const source = new URL('./mac-callback.swift', import.meta.url);
    const digest = createHash('sha256')
      .update(await readFile(source))
      .digest('hex');
    let rebuild = true;
    try {
      await access(executable);
      rebuild = (await readFile(marker, 'utf8')) !== digest;
    } catch {
      /* First build. */
    }
    if (rebuild) {
      stage = 'Swift callback compilation';
      const cache = join(root, '.secrets', 'swift-module-cache');
      await mkdir(cache, { recursive: true, mode: 0o700 });
      const { fileURLToPath } = await import('node:url');
      await runner('/usr/bin/swiftc', [
        '-module-cache-path',
        cache,
        fileURLToPath(source),
        '-o',
        executable,
      ]);
      await writeFile(marker, digest, { mode: 0o600 });
    }
    await writeFile(
      configPath,
      JSON.stringify({
        endpoint: options.endpoint,
        expiresAt: options.expiresAt,
        launchUrl: options.launchUrl,
      }),
      { mode: 0o600 },
    );
    stage = 'macOS URL scheme registration';
    await runner(
      '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
      ['-f', app],
    );
    // The native command explicitly selects this bundle for our own scheme and
    // verifies Launch Services resolves it before we advertise readiness.
    await runner(executable, ['--register-handler']);
    stage = 'local callback app launch';
    await runner('/usr/bin/open', ['-a', app]);
    return { available: true, cleanup };
  } catch {
    await cleanup();
    return { available: false, reason: stage, cleanup };
  }
}
