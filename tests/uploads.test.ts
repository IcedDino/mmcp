import { describe, it, expect, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MoodleClient } from '../src/moodle/client.js';
import { AcademicService } from '../src/moodle/service.js';
import { UploadService } from '../src/uploads/service.js';
import { createMcpServer } from '../src/mcp/server.js';
import {
  validateFiles,
  decodeFiles,
  isPublicAddress,
  validateDownloadUrl,
  MAX_UPLOAD_BYTES,
} from '../src/uploads/files.js';
const now = 1800000000;
const token = 'a'.repeat(32);
const filename = 'homework.txt';
const files = [{ filename, bytes: Buffer.from('my answer') }];
const requestId = 'upload-request-0001';
function fixture(
  options: {
    assignment?: Record<string, unknown>;
    status?: Record<string, unknown>;
    uploadFailure?: boolean;
    saveFailure?: boolean;
    warnings?: boolean;
    partialUpload?: boolean;
    changeAfterUpload?: boolean;
    verifyFailure?: boolean;
    credentialsAfterUpload?: boolean;
  } = {},
) {
  const assignment = {
    id: 9,
    course: 2,
    name: 'Homework',
    intro: 'Data',
    duedate: now + 100,
    cutoffdate: now + 200,
    allowsubmissionsfromdate: now - 100,
    nosubmissions: 0,
    teamsubmission: 0,
    submissiondrafts: 1,
    requiresubmissionstatement: 0,
    configs: [
      { plugin: 'file', subtype: 'assignsubmission', name: 'enabled', value: '1' },
      { plugin: 'file', subtype: 'assignsubmission', name: 'maxfilesubmissions', value: '3' },
      {
        plugin: 'file',
        subtype: 'assignsubmission',
        name: 'maxsubmissionsizebytes',
        value: '1048576',
      },
      { plugin: 'file', subtype: 'assignsubmission', name: 'filetypeslist', value: '.txt,.pdf' },
    ],
    ...options.assignment,
  };
  let saved = false,
    uploaded = false;
  let currentToken = token;
  const calls: { url: string; body: BodyInit | null | undefined }[] = [];
  const f = vi.fn(async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body });
    if (init?.body instanceof FormData) {
      if (options.uploadFailure) throw new Error('sensitive token=' + token);
      uploaded = true;
      if (options.credentialsAfterUpload) currentToken = 'b'.repeat(32);
      const entries = [...init.body.entries()].filter(([key]) => key.startsWith('file_'));
      const result = entries.map(([, file]) => ({
        itemid: 33,
        filename: (file as File).name,
        filesize: (file as File).size,
        filepath: '/',
      }));
      return Response.json(options.partialUpload ? result.slice(1) : result);
    }
    const params = new URLSearchParams(String(init?.body));
    const name = params.get('wsfunction');
    if (name === 'core_webservice_get_site_info')
      return Response.json({
        userid: 42,
        functions: [
          'core_enrol_get_users_courses',
          'mod_assign_get_assignments',
          'mod_assign_get_submission_status',
          'mod_assign_save_submission',
        ].map((name) => ({ name })),
      });
    if (name === 'core_enrol_get_users_courses')
      return Response.json([{ id: 2, fullname: 'Course', shortname: 'C' }]);
    if (name === 'mod_assign_get_assignments')
      return Response.json({ courses: [{ id: 2, assignments: [assignment] }] });
    if (name === 'mod_assign_get_submission_status') {
      if (saved && options.verifyFailure) throw new Error('sensitive ' + token);
      return Response.json({
        lastattempt: {
          submissionsenabled: true,
          caneditowner: true,
          locked: false,
          submission: {
            status: saved ? (assignment.submissiondrafts === 1 ? 'draft' : 'submitted') : 'new',
            timemodified: uploaded && options.changeAfterUpload ? 2 : 1,
            plugins: [
              {
                type: 'file',
                fileareas: [
                  {
                    area: 'submission_files',
                    files: saved
                      ? files.map((f) => ({
                          filename: f.filename,
                          filesize: f.bytes.length,
                          fileurl: 'https://aulavirtual.uaa.mx/webservice/pluginfile.php/1',
                        }))
                      : [],
                  },
                ],
              },
            ],
          },
          ...options.status,
        },
      });
    }
    if (name === 'mod_assign_save_submission') {
      if (options.saveFailure) throw new Error('sensitive ' + token);
      saved = true;
      return Response.json(
        options.warnings ? [{ warningcode: 'failure', message: 'sensitive ' + token }] : [],
      );
    }
    throw new Error('Unexpected test request');
  });
  const client = new MoodleClient(
    'https://aulavirtual.uaa.mx',
    async () => currentToken,
    f,
    async () => {},
  );
  return {
    client,
    uploads: new UploadService(client, () => now),
    calls,
    f,
    writes: () =>
      calls.filter(
        (c) =>
          c.body instanceof FormData ||
          new URLSearchParams(String(c.body)).get('wsfunction') === 'mod_assign_save_submission',
      ),
  };
}
describe('assignment uploads', () => {
  it('reads requirements without modifying Moodle', async () => {
    const f = fixture();
    expect((await f.uploads.requirements(9)).requirements).toMatchObject({
      upload_supported: true,
      saving_submits_for_grading: false,
      max_files: 3,
      max_file_bytes: 1048576,
    });
    expect(f.writes()).toHaveLength(0);
  });
  it('uploads multipart bytes and verifies the saved draft, without finalizing', async () => {
    const f = fixture();
    const result = await f.uploads.upload(9, files, requestId);
    expect(result).toMatchObject({
      ok: true,
      data: { outcome: 'saved_and_verified', submission_state: 'draft' },
    });
    expect(f.writes()).toHaveLength(2);
    const body = f.writes()[0]!.body as FormData;
    expect(body.get('token')).toBe(token);
    expect(body.get('itemid')).toBe('0');
    const save = new URLSearchParams(String(f.writes()[1]!.body));
    expect(save.get('plugindata[files_filemanager]')).toBe('33');
    expect(save.get('assignmentid')).toBe('9');
    expect(f.calls.every((c) => !c.url.includes(token))).toBe(true);
    expect(JSON.stringify(result)).not.toContain(token);
    expect(f.calls.some((c) => String(c.body).includes('submit_for_grading'))).toBe(false);
  });
  it('requires explicit confirmation when saving submits for grading', async () => {
    const f = fixture({ assignment: { submissiondrafts: 0 } });
    await expect(f.uploads.upload(9, files, requestId)).rejects.toMatchObject({
      code: 'SUBMISSION_CONFIRMATION_REQUIRED',
    });
    expect(f.writes()).toHaveLength(0);
    expect(await f.uploads.upload(9, files, requestId, true)).toMatchObject({
      data: { submission_state: 'submitted' },
    });
  });
  it.each([
    { assignment: { teamsubmission: 1 } },
    { assignment: { submissiondrafts: undefined } },
    { assignment: { configs: undefined } },
    { assignment: { nosubmissions: 1 } },
    { assignment: { cutoffdate: now - 1 } },
    { assignment: { allowsubmissionsfromdate: now + 1 } },
    { status: { caneditowner: false } },
    { status: { submissionsenabled: false } },
    { status: { locked: true } },
    { status: { submission: { status: 'draft' } } },
    {
      assignment: {
        configs: [
          { plugin: 'onlinetext', subtype: 'assignsubmission', name: 'enabled', value: '1' },
        ],
      },
    },
  ])('rejects unavailable or unsafe targets before writing: %j', async (options) => {
    const f = fixture(options);
    await expect(f.uploads.upload(9, files, requestId)).rejects.toMatchObject({
      code: 'UPLOAD_NOT_AVAILABLE',
    });
    expect(f.writes()).toHaveLength(0);
  });
  it('refuses to replace existing work', async () => {
    const f = fixture({
      status: {
        submission: {
          status: 'draft',
          plugins: [
            {
              type: 'file',
              fileareas: [
                {
                  area: 'submission_files',
                  files: [{ filename: 'existing.txt', fileurl: 'https://aulavirtual.uaa.mx/file' }],
                },
              ],
            },
          ],
        },
      },
    });
    await expect(f.uploads.upload(9, files, requestId)).rejects.toMatchObject({
      code: 'UPLOAD_NOT_AVAILABLE',
    });
    expect(f.writes()).toHaveLength(0);
  });
  it('does not repeat a completed request and rejects reuse with different content', async () => {
    const f = fixture();
    const first = await f.uploads.upload(9, files, requestId);
    expect(await f.uploads.upload(9, files, requestId)).toEqual(first);
    expect(f.writes()).toHaveLength(2);
    await expect(
      f.uploads.upload(9, [{ filename, bytes: Buffer.from('different') }], requestId),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
  it.each([{ uploadFailure: true }, { saveFailure: true }])(
    'never retries an ambiguous write: %j',
    async (options) => {
      const f = fixture(options);
      await expect(f.uploads.upload(9, files, requestId)).rejects.toMatchObject({
        code: 'WRITE_OUTCOME_UNKNOWN',
        retryable: false,
      });
      const count = f.writes().length;
      await expect(f.uploads.upload(9, files, requestId)).rejects.toMatchObject({
        code: 'WRITE_OUTCOME_UNKNOWN',
      });
      expect(f.writes()).toHaveLength(count);
    },
  );
  it('stops after an incomplete draft upload', async () => {
    const f = fixture({ partialUpload: true });
    await expect(f.uploads.upload(9, files, requestId)).rejects.toThrow();
    expect(f.writes()).toHaveLength(1);
  });
  it('does not save if another editor changes the submission while uploading', async () => {
    const f = fixture({ changeAfterUpload: true });
    await expect(f.uploads.upload(9, files, requestId)).rejects.toMatchObject({
      code: 'SUBMISSION_CHANGED',
    });
    expect(f.writes()).toHaveLength(1);
  });
  it('stops before saving when the linked Moodle credential changes during upload', async () => {
    const f = fixture({ credentialsAfterUpload: true });
    await expect(f.uploads.upload(9, files, requestId)).rejects.toMatchObject({
      code: 'AUTH_CHANGED',
    });
    expect(f.writes()).toHaveLength(1);
  });
  it('reports partial warnings generically and does not repeat saves', async () => {
    const f = fixture({ warnings: true });
    await expect(f.uploads.upload(9, files, requestId)).rejects.toMatchObject({
      code: 'WRITE_REJECTED',
    });
    expect(f.writes()).toHaveLength(2);
  });
  it('reports a saved but unverified result when the follow-up read fails', async () => {
    const f = fixture({ verifyFailure: true });
    expect(await f.uploads.upload(9, files, requestId)).toMatchObject({
      ok: true,
      data: { outcome: 'saved_verification_required' },
    });
    expect(f.writes()).toHaveLength(2);
  });
});
describe('attachment bounds', () => {
  it.each([
    '../x.txt',
    '/x.txt',
    'a\\x.txt',
    'x\n.txt',
    '.secret.txt',
    'a.exe',
    ' a.txt',
    'a.txt ',
  ])('rejects an unsafe filename %s', (filename) =>
    expect(() => validateFiles([{ filename, bytes: Buffer.from('a') }])).toThrow(),
  );
  it('rejects duplicates, empty files and aggregate oversize', () => {
    expect(() => validateFiles([...files, ...files])).toThrow();
    expect(() => validateFiles([{ filename, bytes: new Uint8Array() }])).toThrow();
    expect(() =>
      validateFiles([{ filename, bytes: new Uint8Array(MAX_UPLOAD_BYTES + 1) }]),
    ).toThrow();
  });
  it('decodes canonical base64 and rejects malformed encodings', () => {
    expect(
      Buffer.from(decodeFiles([{ filename, content_base64: 'YWJj' }])[0]!.bytes).toString(),
    ).toBe('abc');
    for (const content_base64 of ['YW Jj', 'YQ', 'YR==', 'not base64'])
      expect(() => decodeFiles([{ filename, content_base64 }])).toThrow();
  });
  it('decodes an attachment at the maximum supported boundary', () => {
    const encoded = Buffer.alloc(MAX_UPLOAD_BYTES, 65).toString('base64');
    expect(
      decodeFiles([{ filename: 'large.txt', content_base64: encoded }])[0]!.bytes.byteLength,
    ).toBe(MAX_UPLOAD_BYTES);
  });
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '169.254.169.254',
    '172.16.0.1',
    '192.168.1.1',
    '100.64.0.1',
    '0.0.0.0',
    '224.1.1.1',
    '::1',
    '::ffff:127.0.0.1',
    'fe80::1',
    'fc00::1',
    '2001:db8::1',
    '2002:7f00:1::',
  ])('blocks non-public addresses %s', (address) => expect(isPublicAddress(address)).toBe(false));
  it('permits public addresses and exact HTTPS hostnames only', () => {
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicAddress('2606:4700::1111')).toBe(true);
    expect(
      validateDownloadUrl('https://files.oaiusercontent.com/file?signature=private', [
        'files.oaiusercontent.com',
      ]).hostname,
    ).toBe('files.oaiusercontent.com');
    for (const url of [
      'http://files.oaiusercontent.com/file',
      'https://files.oaiusercontent.com.evil.example/file',
      'https://user:password@files.oaiusercontent.com/file',
      'https://files.oaiusercontent.com:8443/file',
      'https://127.0.0.1/file',
      'https://files.oaiusercontent.com/file#secret',
    ])
      expect(() => validateDownloadUrl(url, ['files.oaiusercontent.com'])).toThrow();
  });
});
describe('MCP upload contracts', () => {
  async function connect(canWrite: boolean) {
    const f = fixture();
    const server = createMcpServer(new AcademicService(f.client), f.uploads, { canWrite });
    const client = new Client({ name: 'upload-test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    return {
      ...f,
      server,
      client,
      close: async () => {
        await client.close();
        await server.close();
      },
    };
  }
  it('advertises file parameters, conservative write annotations and all sixteen tools', async () => {
    const f = await connect(true);
    try {
      const tools = (await f.client.listTools()).tools;
      expect(tools).toHaveLength(16);
      const tool = tools.find((t) => t.name === 'upload_assignment_files')!;
      expect(tool.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      });
      expect(tool._meta).toMatchObject({ 'openai/fileParams': ['files'] });
      const item = (
        tool.inputSchema.properties!.files as {
          items: { properties: Record<string, unknown>; required: string[] };
        }
      ).items;
      expect(Object.keys(item.properties).sort()).toEqual([
        'download_url',
        'file_id',
        'file_name',
        'mime_type',
      ]);
      expect(item.required.sort()).toEqual(['download_url', 'file_id']);
      const result = await f.client.callTool({
        name: 'upload_assignment_files_base64',
        arguments: {
          assignment_id: 9,
          request_id: requestId,
          files: [{ filename, content_base64: Buffer.from('my answer').toString('base64') }],
        },
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        ok: true,
        data: { outcome: 'saved_and_verified' },
      });
    } finally {
      await f.close();
    }
  });
  it('requires write authorization before any Moodle call', async () => {
    const f = await connect(false);
    try {
      const result = await f.client.callTool({
        name: 'upload_assignment_files_base64',
        arguments: {
          assignment_id: 9,
          request_id: requestId,
          files: [{ filename, content_base64: 'YWJj' }],
        },
      });
      expect(result.structuredContent).toMatchObject({
        ok: false,
        error: { code: 'INSUFFICIENT_SCOPE' },
      });
      expect(result._meta).toHaveProperty('mcp/www_authenticate');
      expect(f.calls).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
});
