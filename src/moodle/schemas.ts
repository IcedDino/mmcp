import { z } from 'zod';
const id = z.number().int();
export const siteSchema = z.object({
  userid: id,
  functions: z.array(z.object({ name: z.string(), version: z.string().optional() })),
});
export const courseSchema = z.object({
  id,
  fullname: z.string(),
  shortname: z.string(),
  summary: z.string().optional(),
});
export const fileSchema = z.object({
  filename: z.string(),
  fileurl: z.string(),
  filesize: z.number().optional(),
  mimetype: z.string().optional(),
});
export const contentsSchema = z.array(
  z.object({
    id,
    name: z.string(),
    summary: z.string().optional(),
    modules: z.array(
      z.object({
        id,
        name: z.string(),
        modname: z.string(),
        instance: id.optional(),
        description: z.string().optional(),
        contents: z
          .array(
            fileSchema.extend({
              type: z.string().optional(),
              fileurl: z.string().optional(),
              content: z.string().optional(),
            }),
          )
          .optional(),
      }),
    ),
  }),
);
export const assignmentSchema = z.object({
  id,
  course: id,
  name: z.string(),
  intro: z.string(),
  duedate: z.number(),
  cutoffdate: z.number(),
  allowsubmissionsfromdate: z.number().optional(),
  nosubmissions: z.number().optional(),
  teamsubmission: z.number().optional(),
  submissiondrafts: z.number().optional(),
  requiresubmissionstatement: z.number().optional(),
  configs: z
    .array(
      z.object({ plugin: z.string(), subtype: z.string(), name: z.string(), value: z.string() }),
    )
    .optional(),
  introattachments: z.array(fileSchema).optional(),
  introfiles: z.array(fileSchema).optional(),
});
export const assignmentsSchema = z.object({
  courses: z.array(z.object({ id, assignments: z.array(assignmentSchema) })),
  warnings: z.array(z.unknown()).optional(),
});
const submission = z.object({
  status: z.string(),
  timemodified: z.number().optional(),
  graded: z.boolean().optional(),
  plugins: z
    .array(
      z.object({
        type: z.string(),
        fileareas: z.array(z.object({ area: z.string(), files: z.array(fileSchema) })).optional(),
      }),
    )
    .optional(),
});
export const statusSchema = z.object({
  lastattempt: z
    .object({
      submission: submission.optional(),
      teamsubmission: submission.optional(),
      submissionsenabled: z.boolean().optional(),
      extensionduedate: z.number().nullable().optional(),
      locked: z.boolean().optional(),
      cansubmit: z.boolean().optional(),
      caneditowner: z.boolean().optional(),
      gradingstatus: z.string().optional(),
      graded: z.boolean().optional(),
    })
    .optional(),
  feedback: z
    .object({
      grade: z
        .object({
          grade: z.union([z.number(), z.string()]).optional(),
          timemodified: z.number().optional(),
        })
        .optional(),
      gradefordisplay: z.string().optional(),
    })
    .optional(),
  assignmentdata: z
    .object({
      activity: z.string().optional(),
      attachments: z
        .object({ intro: z.array(fileSchema).optional(), activity: z.array(fileSchema).optional() })
        .optional(),
    })
    .optional(),
});
export const gradesSchema = z.object({
  usergrades: z.array(
    z.object({
      courseid: id,
      userid: id,
      gradeitems: z.array(
        z.object({
          id,
          itemname: z.string().nullable().optional(),
          graderaw: z.number().nullable().optional(),
          gradeformatted: z.string().optional(),
          grademin: z.number().optional(),
          grademax: z.number().optional(),
        }),
      ),
    }),
  ),
});
export const forumsSchema = z.array(
  z.object({ id, course: id, name: z.string(), type: z.string() }),
);
export const discussionsSchema = z.object({
  discussions: z.array(
    z.object({
      id,
      name: z.string(),
      message: z.string(),
      modified: z.number(),
      timemodified: z.number().optional(),
    }),
  ),
});
export const calendarSchema = z.object({
  events: z.array(
    z.object({
      id,
      name: z.string(),
      description: z.string().optional(),
      timestart: z.number(),
      timeduration: z.number().optional(),
    }),
  ),
});
