import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { MoodleClient, encode } from '../src/moodle/client.js';
const site = 'https://aulavirtual.uaa.mx';
const info = { userid: 42, functions: [{ name: 'core_enrol_get_users_courses' }] };
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const noSleep = async () => {};
describe('REST client', () => {
  it('encodes nested Moodle parameters', () =>
    expect(encode({ courseids: [1, 2], options: { active: true } }).toString()).toContain(
      'courseids%5B0%5D=1',
    ));
  it('discovers permissions and labels cached data', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json(info))
      .mockResolvedValueOnce(json({ value: 3 }));
    const c = new MoodleClient(site, async () => 'secret', fetcher, noSleep);
    const schema = z.object({ value: z.number() });
    expect((await c.call('core_enrol_get_users_courses', { userid: 42 }, schema)).cached).toBe(
      false,
    );
    expect((await c.call('core_enrol_get_users_courses', { userid: 42 }, schema)).cached).toBe(
      true,
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('does not call an unavailable function', async () => {
    const f = vi.fn().mockResolvedValue(json(info));
    const c = new MoodleClient(site, async () => 'secret', f, noSleep);
    await expect(
      c.call('core_course_get_contents', { courseid: 1 }, z.unknown()),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED_FUNCTION',
    });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('recognizes invalid tokens without exposing Moodle diagnostics', async () => {
    const f = vi
      .fn()
      .mockResolvedValue(
        json({ errorcode: 'invalidtoken', exception: 'moodle_exception', message: 'secret' }),
      );
    const c = new MoodleClient(site, async () => 'secret', f, noSleep);
    await expect(c.call('core_webservice_get_site_info', {}, z.unknown())).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
    });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('retries transient failures at most three times', async () => {
    const f = vi.fn().mockResolvedValue(json({}, 503));
    const c = new MoodleClient(site, async () => 'secret', f, noSleep);
    await expect(c.call('core_webservice_get_site_info', {}, z.unknown())).rejects.toMatchObject({
      retryable: true,
    });
    expect(f).toHaveBeenCalledTimes(3);
  });
  it('rejects malformed responses', async () => {
    const c = new MoodleClient(
      site,
      async () => 'secret',
      vi.fn().mockResolvedValue(json({ userid: 'bad' })),
      noSleep,
    );
    await expect(
      c.call('core_webservice_get_site_info', {}, z.object({ userid: z.number() })),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
  it('clears cache when credentials change', async () => {
    let token = 'a';
    const f = vi.fn().mockImplementation(async () => json(info));
    const c = new MoodleClient(site, async () => token, f, noSleep);
    await c.call('core_webservice_get_site_info', {}, z.unknown());
    token = 'b';
    expect((await c.call('core_webservice_get_site_info', {}, z.unknown())).cached).toBe(false);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it('retries timeout errors without leaking request URLs', async () => {
    const f = vi.fn().mockRejectedValue(new Error('token=secret'));
    const c = new MoodleClient(site, async () => 'secret', f, noSleep);
    await expect(c.call('core_webservice_get_site_info', {}, z.unknown())).rejects.toMatchObject({
      message: 'Moodle request failed or timed out.',
    });
    expect(f).toHaveBeenCalledTimes(3);
  });
});
describe('resource security', () => {
  it.each([
    'https://evil.example/webservice/pluginfile.php/1',
    'https://aulavirtual.uaa.mx/admin/x',
    'http://127.0.0.1/a',
    'https://user:pass@aulavirtual.uaa.mx/webservice/pluginfile.php/1',
  ])('rejects untrusted URL %s', async (url) => {
    const f = vi.fn();
    await expect(
      new MoodleClient(site, async () => 'secret', f).resource(url),
    ).rejects.toMatchObject({ code: 'RESOURCE_DENIED' });
    expect(f).not.toHaveBeenCalled();
  });
  it('denies executable types', async () => {
    const f = vi
      .fn()
      .mockResolvedValue(new Response('<script/>', { headers: { 'content-type': 'text/html' } }));
    await expect(
      new MoodleClient(site, async () => 'secret', f).resource(
        site + '/webservice/pluginfile.php/1',
      ),
    ).rejects.toMatchObject({ code: 'RESOURCE_TYPE' });
  });
  it('enforces actual streamed size without content-length', async () => {
    const f = vi.fn().mockResolvedValue(
      new Response('x'.repeat(2 * 1024 * 1024 + 1), {
        headers: { 'content-type': 'text/plain' },
      }),
    );
    await expect(
      new MoodleClient(site, async () => 'secret', f).resource(
        site + '/webservice/pluginfile.php/1',
      ),
    ).rejects.toMatchObject({ code: 'RESPONSE_TOO_LARGE' });
  });
  it('returns bounded text and forbids redirects', async () => {
    const f = vi
      .fn()
      .mockResolvedValue(
        new Response('course text', { headers: { 'content-type': 'text/plain' } }),
      );
    const result = await new MoodleClient(site, async () => 'secret', f).resource(
      site + '/webservice/pluginfile.php/1?token=old',
    );
    expect(result.content).toBe('course text');
    expect(f.mock.calls[0]?.[1].redirect).toBe('error');
  });
});
it('rejects malformed JSON without retrying a successful HTTP response', async () => {
  const f = vi.fn().mockResolvedValue(new Response('not json'));
  const c = new MoodleClient(site, async () => 'secret', f, noSleep);
  await expect(c.call('core_webservice_get_site_info', {}, z.unknown())).rejects.toMatchObject({
    code: 'INVALID_RESPONSE',
  });
  expect(f).toHaveBeenCalledTimes(1);
});
it('returns PDFs as base64 without executing or extracting them', async () => {
  const f = vi
    .fn()
    .mockResolvedValue(
      new Response('%PDF-test', { headers: { 'content-type': 'application/pdf' } }),
    );
  expect(
    await new MoodleClient(site, async () => 'secret', f).resource(
      site + '/webservice/pluginfile.php/1',
    ),
  ).toMatchObject({ encoding: 'base64', content: Buffer.from('%PDF-test').toString('base64') });
});
it('rejects non-read functions before fetching credentials or contacting Moodle', async () => {
  const token = vi.fn().mockResolvedValue('secret');
  const f = vi.fn();
  const client = new MoodleClient(site, token, f, noSleep);
  await expect(
    client.call('mod_assign_save_submission' as never, {} as never, z.unknown()),
  ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  expect(token).not.toHaveBeenCalled();
  expect(f).not.toHaveBeenCalled();
});
it('validates outgoing Moodle parameters before contacting Moodle', async () => {
  const f = vi.fn();
  const c = new MoodleClient(site, async () => 'secret', f, noSleep);
  await expect(
    c.call('core_course_get_contents', { courseid: -1 }, z.unknown()),
  ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  expect(f).not.toHaveBeenCalled();
});
