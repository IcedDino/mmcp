import { z } from 'zod';
const id = z.number().int().positive();
const ids = z.array(id).max(1000);
export const requestSchemas = {
  core_webservice_get_site_info: z.object({}).strict(),
  core_enrol_get_users_courses: z.object({ userid: id }).strict(),
  core_course_get_contents: z.object({ courseid: id }).strict(),
  mod_assign_get_assignments: z.object({ courseids: ids }).strict(),
  mod_assign_get_submission_status: z.object({ assignid: id }).strict(),
  gradereport_user_get_grade_items: z.object({ courseid: id, userid: id }).strict(),
  mod_forum_get_forums_by_courses: z.object({ courseids: ids }).strict(),
  mod_forum_get_forum_discussions: z
    .object({
      forumid: id,
      page: z.number().int().min(0).max(100),
      perpage: z.number().int().min(1).max(50),
      sortorder: z.literal(-1),
    })
    .strict(),
  core_calendar_get_calendar_events: z
    .object({
      events: z.object({ courseids: ids }).strict(),
      options: z
        .object({
          userevents: z.boolean(),
          siteevents: z.boolean(),
          timestart: z.number().int().nonnegative(),
          timeend: z.number().int().positive(),
        })
        .strict(),
    })
    .strict(),
} as const;
export type MoodleFunction = keyof typeof requestSchemas;
export type MoodleRequest<N extends MoodleFunction> = z.input<(typeof requestSchemas)[N]>;
