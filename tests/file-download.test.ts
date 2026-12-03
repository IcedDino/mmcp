import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { describe, it, expect, vi, beforeEach } from 'vitest';
const mocks = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: mocks.lookup }));
vi.mock('node:https', () => ({ request: mocks.request }));
import { downloadHostedFile, MAX_UPLOAD_BYTES } from '../src/uploads/files.js';
const url = 'https://files.oaiusercontent.com/file?signature=private';
function response(
  status = 200,
  headers: Record<string, string> = {},
  chunks: Buffer[] = [Buffer.from('answer')],
) {
  mocks.request.mockImplementation((_url, options, callback) => {
    const req = new EventEmitter() as EventEmitter & { end: () => void };
    req.end = () => {
      const stream = Readable.from(chunks) as Readable & {
        statusCode: number;
        headers: Record<string, string>;
      };
      stream.statusCode = status;
      stream.headers = headers;
      callback(stream);
    };
    return req;
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }]);
  response();
});
describe('hosted-file transport', () => {
  it('pins public DNS while keeping the original TLS hostname and sending no Moodle credential', async () => {
    expect(
      Buffer.from(await downloadHostedFile(url, ['files.oaiusercontent.com'])).toString(),
    ).toBe('answer');
    const [target, options] = mocks.request.mock.calls[0]!;
    expect(target.hostname).toBe('files.oaiusercontent.com');
    expect(options).toMatchObject({ method: 'GET', family: 4 });
    expect(options.headers).toBeUndefined();
    const done = vi.fn();
    options.lookup('files.oaiusercontent.com', {}, done);
    expect(done).toHaveBeenCalledWith(null, '8.8.8.8', 4);
  });
  it('rejects private DNS results and mixed public/private answers before connecting', async () => {
    mocks.lookup.mockResolvedValue([
      { address: '8.8.8.8', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]);
    await expect(downloadHostedFile(url, ['files.oaiusercontent.com'])).rejects.toMatchObject({
      code: 'FILE_SOURCE_DENIED',
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it('never follows a redirect, including to another allowed host', async () => {
    response(302, { location: 'https://files.oaiusercontent.com/other' });
    await expect(downloadHostedFile(url, ['files.oaiusercontent.com'])).rejects.toMatchObject({
      code: 'FILE_DOWNLOAD_FAILED',
    });
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });
  it('enforces advertised and streamed size bounds', async () => {
    response(200, { 'content-length': String(MAX_UPLOAD_BYTES + 1) });
    await expect(downloadHostedFile(url, ['files.oaiusercontent.com'])).rejects.toThrow();
    response(200, {}, [Buffer.alloc(MAX_UPLOAD_BYTES), Buffer.from('x')]);
    await expect(downloadHostedFile(url, ['files.oaiusercontent.com'])).rejects.toMatchObject({
      code: 'FILE_LIMIT',
    });
  });
  it('redacts network errors and rejects unknown hosts before DNS', async () => {
    mocks.lookup.mockRejectedValue(new Error('private signature=secret'));
    await expect(downloadHostedFile(url, ['files.oaiusercontent.com'])).rejects.toMatchObject({
      message: 'File download failed or timed out.',
    });
    mocks.lookup.mockClear();
    await expect(
      downloadHostedFile('https://evil.example/file', ['files.oaiusercontent.com']),
    ).rejects.toMatchObject({ code: 'FILE_SOURCE_DENIED' });
    expect(mocks.lookup).not.toHaveBeenCalled();
  });
});
