import { z } from 'zod';
import { MoodleClient } from './client.js';
import type { MoodleFunction, MoodleRequest } from './requests.js';
import * as s from './schemas.js';
import { AppError } from './errors.js';
export const TIMEZONE = 'America/Mexico_City';
export function date(value: number) {
  return value > 0
    ? {
        unix: value,
        iso: new Date(value * 1000).toISOString(),
        local: new Intl.DateTimeFormat('es-MX', {
          timeZone: TIMEZONE,
          dateStyle: 'medium',
          timeStyle: 'short',
        }).format(new Date(value * 1000)),
        timezone: TIMEZONE,
      }
    : null;
}
export function assignmentState(
  status: z.infer<typeof s.statusSchema>,
  due: number,
  now: number,
  team = false,
  offline = false,
) {
  const attempt = status.lastattempt;
  const submission = team ? attempt?.teamsubmission : attempt?.submission;
  const submitted = submission?.status === 'submitted';
  const graded =
    attempt?.graded === true ||
    submission?.graded === true ||
    (status.feedback?.grade?.grade !== undefined &&
      status.feedback.grade.grade !== null &&
      Number(status.feedback.grade.grade) >= 0);
  const state = offline
    ? 'offline'
    : submitted
      ? 'submitted'
      : submission?.status === 'draft'
        ? 'draft'
        : submission?.status === 'new'
          ? 'pending'
          : 'unknown';
  const pending = !offline && !submitted && (state === 'draft' || state === 'pending');
  return {
    state,
    graded,
    submitted,
    pending,
    overdue: pending && due > 0 && due < now,
    submissionsEnabled: attempt?.submissionsenabled ?? null,
  };
}
export type Input = {
  course_id?: number;
  assignment_id?: number;
  days?: number;
  offset?: number;
  limit?: number;
  start?: number;
  end?: number;
  module_id?: number;
  file_index?: number;
  page?: number;
  fresh?: boolean;
};
export class AcademicService {
  private readonly deadline = Date.now() + 90_000;
  private sources: { function: string; cached: boolean; fetchedAt: string }[] = [];
  private warnings: string[] = [];
  constructor(
    private client: MoodleClient,
    private now = () => Math.floor(Date.now() / 1000),
    private reauthentication = 'Run npm run auth:browser locally; replace the encrypted token configuration and restart the server.',
  ) {}
  private async call<N extends MoodleFunction, T>(
    name: N,
    args: MoodleRequest<N>,
    schema: z.ZodType<T>,
    fresh = false,
  ) {
    if (Date.now() >= this.deadline)
      throw new AppError(
        'REQUEST_BUDGET',
        'Read scan reached its time budget. Retry with a smaller page or a course filter.',
        true,
      );
    const result = await this.client.call(name, args, schema, fresh);
    this.sources.push({ function: name, cached: result.cached, fetchedAt: result.fetchedAt });
    return result.data;
  }
  private async courses(fresh = false) {
    const info = await this.call('core_webservice_get_site_info', {}, s.siteSchema, fresh);
    return this.call(
      'core_enrol_get_users_courses',
      { userid: info.userid },
      z.array(s.courseSchema),
      fresh,
    );
  }
  private async assertCourse(id: number, fresh = false) {
    const course = (await this.courses(fresh)).find((c) => c.id === id);
    if (!course) throw new AppError('NOT_FOUND', 'Course is not in the enrolled course list.');
    return course;
  }
  private page<T>(items: T[], input: Input) {
    const offset = input.offset ?? 0,
      limit = input.limit ?? 20;
    return {
      items: items.slice(offset, offset + limit),
      total: items.length,
      next_offset: offset + limit < items.length ? offset + limit : null,
    };
  }
  private async assignments(input: Input) {
    if (input.course_id) await this.assertCourse(input.course_id, input.fresh);
    const result = await this.call(
      'mod_assign_get_assignments',
      { courseids: input.course_id ? [input.course_id] : [] },
      s.assignmentsSchema,
      input.fresh,
    );
    if (result.warnings?.length)
      this.warnings.push('Moodle returned assignment warnings; some data may be unavailable.');
    return result.courses.flatMap((c) => c.assignments);
  }
  private async assignment(id: number, fresh = false) {
    const a = (await this.assignments({ fresh })).find((a) => a.id === id);
    if (!a) throw new AppError('NOT_FOUND', 'Assignment unavailable.');
    return a;
  }
  private async status(id: number, fresh = false) {
    return this.call('mod_assign_get_submission_status', { assignid: id }, s.statusSchema, fresh);
  }
  private normalized(a: z.infer<typeof s.assignmentSchema>) {
    return {
      ...a,
      due: date(a.duedate),
      cutoff: date(a.cutoffdate),
      opens: date(a.allowsubmissionsfromdate ?? 0),
    };
  }
  private async contents(id: number, fresh = false) {
    await this.assertCourse(id, fresh);
    return this.call('core_course_get_contents', { courseid: id }, s.contentsSchema, fresh);
  }
  private async announcements(input: Input) {
    const courses = input.course_id
      ? [await this.assertCourse(input.course_id, input.fresh)]
      : await this.courses(input.fresh);
    if (courses.length > 30)
      this.warnings.push(
        'Announcement scan limited to the first 30 courses. Filter by course to inspect others.',
      );
    const forums = await this.call(
      'mod_forum_get_forums_by_courses',
      { courseids: courses.slice(0, 30).map((c) => c.id) },
      s.forumsSchema,
      input.fresh,
    );
    const news = forums.filter((f) => f.type === 'news');
    if (news.length > 30) this.warnings.push('Announcement scan limited to 30 news forums.');
    const items = [];
    for (const forum of news.slice(0, 30)) {
      const result = await this.call(
        'mod_forum_get_forum_discussions',
        { forumid: forum.id, page: input.page ?? 0, perpage: input.limit ?? 20, sortorder: -1 },
        s.discussionsSchema,
        input.fresh,
      );
      items.push(
        ...result.discussions.map((d) => ({
          ...d,
          course_id: forum.course,
          forum_id: forum.id,
          modified_date: date(d.timemodified ?? d.modified),
        })),
      );
    }
    return {
      items: items.sort((a, b) => (b.timemodified ?? b.modified) - (a.timemodified ?? a.modified)),
      page: input.page ?? 0,
      pagination:
        'Each news forum is paginated independently; request the next page until every forum is empty.',
    };
  }
  async execute(
    name: string,
    input: Input,
  ): Promise<{ ok: boolean; data: unknown; meta: Record<string, unknown> }> {
    this.sources = [];
    this.warnings = [];
    let data: unknown;
    switch (name) {
      case 'get_auth_status': {
        try {
          const info = await this.call('core_webservice_get_site_info', {}, s.siteSchema, true);
          data = {
            authenticated: true,
            validated_at: new Date().toISOString(),
            token_expiration: 'unknown',
            available_functions: info.functions.map((f) => f.name),
          };
        } catch (e) {
          if (e instanceof AppError && e.code === 'AUTH_REQUIRED') {
            data = {
              authenticated: false,
              reauthentication: this.reauthentication,
            };
          } else throw e;
        }
        break;
      }
      case 'get_courses':
        data = this.page(await this.courses(input.fresh), input);
        break;
      case 'get_course_details':
        data = {
          course: await this.assertCourse(input.course_id!, input.fresh),
          sections: this.page(await this.contents(input.course_id!, input.fresh), input),
        };
        break;
      case 'get_course_materials':
        data = this.page(
          (await this.contents(input.course_id!, input.fresh)).flatMap((section) =>
            section.modules.map((module) => ({ section_id: section.id, ...module })),
          ),
          input,
        );
        break;
      case 'get_upcoming_assignments': {
        const now = this.now();
        const all = await this.assignments(input);
        const offset = input.offset ?? 0;
        const scanned = all.slice(offset, offset + (input.limit ?? 20));
        const items = [];
        for (const a of scanned) {
          const status = await this.status(a.id, input.fresh);
          const due = Math.max(a.duedate, status.lastattempt?.extensionduedate ?? 0);
          if (due > 0 && due >= now && due <= now + (input.days ?? 14) * 86400)
            items.push({
              ...this.normalized(a),
              effective_due: date(due),
              ...assignmentState(status, due, now, a.teamsubmission === 1, a.nosubmissions === 1),
            });
        }
        data = {
          items: items.sort((a, b) => a.effective_due!.unix - b.effective_due!.unix),
          scanned: scanned.length,
          total_assignments: all.length,
          next_offset: offset + scanned.length < all.length ? offset + scanned.length : null,
          pagination:
            'Scan cursor applies before date filtering; follow every cursor, including empty pages.',
        };
        break;
      }
      case 'get_pending_assignments': {
        const all = await this.assignments(input);
        const offset = input.offset ?? 0;
        const scanned = all.slice(offset, offset + (input.limit ?? 20));
        const items = [];
        for (const a of scanned) {
          const status = await this.status(a.id, input.fresh);
          const state = assignmentState(
            status,
            Math.max(a.duedate, status.lastattempt?.extensionduedate ?? 0),
            this.now(),
            a.teamsubmission === 1,
            a.nosubmissions === 1,
          );
          if (state.pending || state.state === 'unknown')
            items.push({
              ...this.normalized(a),
              effective_due: date(Math.max(a.duedate, status.lastattempt?.extensionduedate ?? 0)),
              ...state,
            });
        }
        data = {
          items,
          scanned: scanned.length,
          total_assignments: all.length,
          next_offset: offset + scanned.length < all.length ? offset + scanned.length : null,
          pagination:
            'Cursor scans assignments before filtering; unknown status is included for review.',
        };
        break;
      }
      case 'get_assignment_details':
      case 'get_submission_status': {
        const a = await this.assignment(input.assignment_id!, input.fresh);
        const status = await this.status(a.id, input.fresh);
        data = {
          ...(name === 'get_assignment_details'
            ? this.normalized(a)
            : { assignment_id: a.id, due: date(a.duedate), cutoff: date(a.cutoffdate) }),
          status,
          effective_due: date(Math.max(a.duedate, status.lastattempt?.extensionduedate ?? 0)),
          ...assignmentState(
            status,
            Math.max(a.duedate, status.lastattempt?.extensionduedate ?? 0),
            this.now(),
            a.teamsubmission === 1,
            a.nosubmissions === 1,
          ),
        };
        break;
      }
      case 'get_grades': {
        const info = await this.call(
          'core_webservice_get_site_info',
          {},
          s.siteSchema,
          input.fresh,
        );
        const courses = input.course_id
          ? [await this.assertCourse(input.course_id, input.fresh)]
          : await this.courses(input.fresh);
        const page = this.page(courses, input);
        const grades = [];
        for (const course of page.items)
          grades.push(
            await this.call(
              'gradereport_user_get_grade_items',
              { courseid: course.id, userid: info.userid },
              s.gradesSchema,
              input.fresh,
            ),
          );
        data = { ...page, items: grades };
        break;
      }
      case 'get_announcements':
        data = await this.announcements(input);
        break;
      case 'get_calendar': {
        this.warnings.push(
          'Calendar includes course, personal and site events; group and category event discovery is not implemented.',
        );
        if (input.end! <= input.start! || input.end! - input.start! > 90 * 86400)
          throw new AppError(
            'INVALID_INPUT',
            'Calendar range must be increasing and at most 90 days.',
          );
        const result = await this.call(
          'core_calendar_get_calendar_events',
          {
            events: {
              courseids: input.course_id
                ? [(await this.assertCourse(input.course_id, input.fresh)).id]
                : (await this.courses(input.fresh)).map((c) => c.id),
            },
            options: {
              userevents: true,
              siteevents: true,
              timestart: input.start!,
              timeend: input.end!,
            },
          },
          s.calendarSchema,
          input.fresh,
        );
        data = this.page(
          result.events
            .filter((e) => e.timestart >= input.start! && e.timestart <= input.end!)
            .sort((a, b) => a.timestart - b.timestart)
            .map((e) => ({ ...e, start: date(e.timestart) })),
          input,
        );
        break;
      }
      case 'get_resource_content': {
        const module = (await this.contents(input.course_id!, true))
          .flatMap((s) => s.modules)
          .find((m) => m.id === input.module_id);
        const file = module?.contents?.[input.file_index ?? 0];
        if (!file || file.type !== 'file' || !file.fileurl)
          throw new AppError('NOT_FOUND', 'Choose a file from get_course_materials.');
        data = { filename: file.filename, ...(await this.client.resource(file.fileurl)) };
        this.sources.push({
          function: 'authorized_resource_download',
          cached: false,
          fetchedAt: new Date().toISOString(),
        });
        break;
      }
      case 'get_academic_summary': {
        const upcoming = await this.execute('get_upcoming_assignments', input);
        const pending = await this.execute('get_pending_assignments', input);
        let announcements: unknown;
        try {
          announcements = await this.execute('get_announcements', input);
        } catch (e) {
          if (!(e instanceof AppError)) throw e;
          announcements = { unavailable: true, code: e.code };
        }
        return {
          ok: true,
          data: { upcoming, pending, announcements },
          meta: {
            timezone: TIMEZONE,
            untrusted_content: true,
            completeness:
              'Each section has independent pagination and provenance. Follow every cursor for a complete summary.',
          },
        };
      }
      default:
        throw new AppError('UNKNOWN_TOOL', 'Unknown read tool.');
    }
    return {
      ok: true,
      data,
      meta: {
        timezone: TIMEZONE,
        untrusted_content: true,
        sources: this.sources,
        warnings: this.warnings,
        generated_at: new Date().toISOString(),
      },
    };
  }
}
