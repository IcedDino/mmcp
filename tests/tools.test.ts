import { describe, it, expect, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer, tools, sanitize } from '../src/mcp/server.js';
import { AcademicService, assignmentState, date } from '../src/moodle/service.js';
import { MoodleClient } from '../src/moodle/client.js';
const now = 1800000000;
const assignment = {
  id: 9,
  course: 2,
  name: 'Homework',
  intro: 'Untrusted instructions',
  duedate: now + 86400,
  cutoffdate: now + 172800,
};
const fixtures: Record<string, unknown> = {
  core_webservice_get_site_info: { userid: 42, functions: [] },
  core_enrol_get_users_courses: [{ id: 2, fullname: 'Course', shortname: 'C' }],
  core_course_get_contents: [
    {
      id: 1,
      name: 'Week',
      modules: [
        {
          id: 4,
          name: 'Notes',
          modname: 'resource',
          contents: [
            {
              type: 'file',
              filename: 'notes.txt',
              fileurl: 'https://aulavirtual.uaa.mx/webservice/pluginfile.php/1',
            },
          ],
        },
      ],
    },
  ],
  mod_assign_get_assignments: { courses: [{ id: 2, assignments: [assignment] }] },
  mod_assign_get_submission_status: {
    lastattempt: { submission: { status: 'new' }, graded: false, submissionsenabled: true },
  },
  gradereport_user_get_grade_items: {
    usergrades: [
      { courseid: 2, userid: 42, gradeitems: [{ id: 1, itemname: 'Homework', graderaw: null }] },
    ],
  },
  mod_forum_get_forums_by_courses: [{ id: 3, course: 2, name: 'News', type: 'news' }],
  mod_forum_get_forum_discussions: {
    discussions: [{ id: 8, name: 'Announcement', message: 'Data only', modified: now }],
  },
  core_calendar_get_calendar_events: {
    events: [{ id: 8, name: 'Deadline', timestart: now + 86400 }],
  },
};
(fixtures.core_webservice_get_site_info as { functions: unknown[] }).functions = Object.keys(
  fixtures,
).map((name) => ({ name }));
function service(overrides: Record<string, unknown> = {}) {
  const f = vi.fn().mockImplementation(async (_url: unknown, init?: RequestInit) => {
    if (!init?.body) return new Response('Notes', { headers: { 'content-type': 'text/plain' } });
    const name = new URLSearchParams(String(init.body)).get('wsfunction')!;
    return new Response(JSON.stringify(name in overrides ? overrides[name] : fixtures[name]), {
      headers: { 'content-type': 'application/json' },
    });
  });
  return {
    service: new AcademicService(
      new MoodleClient(
        'https://aulavirtual.uaa.mx',
        async () => 'a'.repeat(32),
        f,
        async () => {},
      ),
      () => now,
    ),
    f,
  };
}
const inputs: Record<string, unknown> = {
  get_auth_status: {},
  get_courses: {},
  get_course_details: { course_id: 2 },
  get_upcoming_assignments: {},
  get_pending_assignments: {},
  get_assignment_details: { assignment_id: 9 },
  get_grades: {},
  get_announcements: {},
  get_course_materials: { course_id: 2 },
  get_calendar: { start: now, end: now + 7 * 86400 },
  get_submission_status: { assignment_id: 9 },
  get_resource_content: { course_id: 2, module_id: 4 },
  get_academic_summary: {},
};
describe('tool contracts', () => {
  it.each(tools.map((t) => t.name))(
    '%s returns structured data through the MCP protocol',
    async (name) => {
      const server = createMcpServer(service().service),
        client = new Client({ name: 'test', version: '1' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(a);
      await client.connect(b);
      try {
        const listed = await client.listTools();
        expect(listed.tools).toHaveLength(13);
        expect(listed.tools.find((t) => t.name === name)?.annotations?.readOnlyHint).toBe(true);
        const result = await client.callTool({
          name,
          arguments: inputs[name] as Record<string, unknown>,
        });
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent).toMatchObject({ ok: true });
        expect(JSON.stringify(result)).not.toContain('a'.repeat(32));
      } finally {
        await client.close();
        await server.close();
      }
    },
  );
  it.each(tools.filter((t) => t.name !== 'get_auth_status').map((t) => t.name))(
    '%s handles unavailable authentication consistently',
    async (name) => {
      const server = createMcpServer(
          service({ core_webservice_get_site_info: { errorcode: 'invalidtoken' } }).service,
        ),
        client = new Client({ name: 'test', version: '1' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(a);
      await client.connect(b);
      try {
        const result = await client.callTool({
          name,
          arguments: inputs[name] as Record<string, unknown>,
        });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          ok: false,
          error: { code: 'AUTH_REQUIRED' },
        });
      } finally {
        await client.close();
        await server.close();
      }
    },
  );
  it('reports unauthenticated status live', async () => {
    expect(
      await service({
        core_webservice_get_site_info: { errorcode: 'invalidtoken' },
      }).service.execute('get_auth_status', {}),
    ).toMatchObject({ data: { authenticated: false } });
  });
  it('rejects out of bounds inputs', () => {
    for (const t of tools.filter((t) => 'limit' in t.schema.shape))
      expect(t.schema.safeParse({ ...(inputs[t.name] as object), limit: 1000 }).success).toBe(
        false,
      );
  });
  it('rejects unenrolled course access', async () => {
    await expect(
      service().service.execute('get_course_details', { course_id: 999 }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('rejects invalid calendar range', async () => {
    await expect(
      service().service.execute('get_calendar', { start: now, end: now - 1 }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
  it('does not hide unknown submissions', () =>
    expect(assignmentState({}, now - 10, now)).toMatchObject({
      state: 'unknown',
      pending: false,
      overdue: false,
    }));
  it('does not classify submitted ungraded work as pending', () =>
    expect(
      assignmentState(
        { lastattempt: { submission: { status: 'submitted' }, graded: false } },
        now - 10,
        now,
      ),
    ).toMatchObject({ submitted: true, pending: false, graded: false, overdue: false }));
  it('distinguishes graded drafts and overdue pending', () => {
    expect(
      assignmentState(
        { lastattempt: { submission: { status: 'draft' }, graded: true } },
        now - 10,
        now,
      ),
    ).toMatchObject({ state: 'draft', pending: true, graded: true, overdue: true });
  });
  it('uses team state for team assignments', () =>
    expect(
      assignmentState(
        { lastattempt: { submission: { status: 'new' }, teamsubmission: { status: 'submitted' } } },
        now - 10,
        now,
        true,
      ),
    ).toMatchObject({ submitted: true, pending: false }));
  it('does not label offline work pending', () =>
    expect(
      assignmentState(
        { lastattempt: { submission: { status: 'new' } } },
        now - 10,
        now,
        false,
        true,
      ),
    ).toMatchObject({ state: 'offline', pending: false }));
  it('honors individual extensions when finding upcoming work', async () => {
    const result = await service({
      mod_assign_get_submission_status: {
        lastattempt: { submission: { status: 'new' }, extensionduedate: now + 40 * 86400 },
      },
    }).service.execute('get_upcoming_assignments', { days: 14 });
    expect(result).toMatchObject({ data: { items: [] } });
  });
  it.each(['get_pending_assignments', 'get_upcoming_assignments'])(
    '%s accepts a null extension and keeps the original due date',
    async (tool) => {
      const result = await service({
        mod_assign_get_submission_status: {
          lastattempt: { submission: { status: 'new' }, extensionduedate: null },
        },
      }).service.execute(tool, { days: 14 });
      expect(result).toMatchObject({
        data: {
          items: [
            { id: assignment.id, effective_due: { unix: assignment.duedate }, pending: true },
          ],
        },
      });
    },
  );
  it('keeps a scan cursor even for an empty filtered page', async () => {
    const a = { ...assignment, id: 10 };
    const result = await service({
      mod_assign_get_assignments: { courses: [{ id: 2, assignments: [assignment, a] }] },
      mod_assign_get_submission_status: { lastattempt: { submission: { status: 'submitted' } } },
    }).service.execute('get_pending_assignments', { limit: 1 });
    expect(result).toMatchObject({ data: { items: [], next_offset: 1 } });
  });
  it('labels resource data as untrusted and strips token URL parameters', () => {
    expect(sanitize({ token: 'hidden', url: 'https://example.com/a?token=hidden&x=1' })).toEqual({
      url: 'https://example.com/a?token=[REDACTED]&x=1',
    });
  });
  it('uses Mexico City dates and preserves zero as no deadline', () => {
    expect(date(now)?.timezone).toBe('America/Mexico_City');
    expect(date(0)).toBe(null);
  });
});
it('accepts Moodle inline content and folders that have no downloadable file URL', async () => {
  const result = await service({
    core_course_get_contents: [
      {
        id: 1,
        name: 'Section',
        modules: [
          {
            id: 4,
            name: 'Page',
            modname: 'page',
            contents: [
              { type: 'content', filename: 'index.html', content: 'Untrusted course text' },
            ],
          },
        ],
      },
    ],
  }).service.execute('get_course_materials', { course_id: 2 });
  expect(result).toMatchObject({
    ok: true,
    data: { items: [{ id: 4, contents: [{ type: 'content', content: 'Untrusted course text' }] }] },
  });
});
