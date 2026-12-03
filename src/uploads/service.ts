import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MoodleClient } from '../moodle/client.js';
import { assignmentsSchema, statusSchema, courseSchema, siteSchema } from '../moodle/schemas.js';
import { AppError } from '../moodle/errors.js';
import { type UploadFile, validateFiles, MAX_UPLOAD_BYTES } from './files.js';
type Status = z.infer<typeof statusSchema>;
const locks = new WeakMap<MoodleClient, Set<number>>();
const history = new WeakMap<
  MoodleClient,
  Map<string, { hash: string; expires: number; result?: Record<string, unknown> }>
>();
function fileList(status: Status) {
  return (
    status.lastattempt?.submission?.plugins
      ?.filter((p) => p.type === 'file')
      .flatMap((p) => p.fileareas?.flatMap((a) => a.files) ?? []) ?? []
  );
}
export class UploadService {
  constructor(
    private client: MoodleClient,
    private now = () => Math.floor(Date.now() / 1000),
  ) {}
  async requirements(assignmentId: number) {
    const info = await this.client.call('core_webservice_get_site_info', {}, siteSchema, true);
    if (!info.data.functions.some((f) => f.name === 'mod_assign_save_submission'))
      throw new AppError(
        'UNSUPPORTED_FUNCTION',
        'Your token does not advertise assignment file saving.',
      );
    const courses = await this.client.call(
      'core_enrol_get_users_courses',
      { userid: info.data.userid },
      z.array(courseSchema),
      true,
    );
    const assignments = await this.client.call(
      'mod_assign_get_assignments',
      { courseids: courses.data.map((c) => c.id) },
      assignmentsSchema,
      true,
    );
    const assignment = assignments.data.courses
      .flatMap((c) => c.assignments)
      .find((a) => a.id === assignmentId && courses.data.some((c) => c.id === a.course));
    if (!assignment) throw new AppError('NOT_FOUND', 'Assignment is not in your enrolled courses.');
    const status = (
      await this.client.call(
        'mod_assign_get_submission_status',
        { assignid: assignmentId },
        statusSchema,
        true,
      )
    ).data;
    const configs = assignment.configs?.filter((c) => c.subtype === 'assignsubmission');
    const fileConfigs = configs?.filter((c) => c.plugin === 'file');
    const config = Object.fromEntries((fileConfigs ?? []).map((c) => [c.name, c.value]));
    const reasons: string[] = [];
    if (assignment.teamsubmission !== 0)
      reasons.push('Group assignments or unknown group configuration require the Moodle UI.');
    if (!configs || !fileConfigs?.length || config.enabled !== '1')
      reasons.push('File submissions are not confirmed enabled.');
    if (configs?.some((c) => c.plugin !== 'file'))
      reasons.push(
        'Mixed or custom submission plugins require the Moodle UI to preserve their data.',
      );
    if (assignment.submissiondrafts !== 0 && assignment.submissiondrafts !== 1)
      reasons.push('Draft/final submission behavior is unknown.');
    if (
      status.lastattempt?.caneditowner !== true ||
      status.lastattempt?.submissionsenabled !== true ||
      status.lastattempt.locked === true
    )
      reasons.push('Moodle has not confirmed that your submission is editable and open.');
    if (assignment.nosubmissions === 1) reasons.push('This is an offline assignment.');
    if (assignment.allowsubmissionsfromdate && assignment.allowsubmissionsfromdate > this.now())
      reasons.push('Assignment has not opened.');
    const cutoff = Math.max(assignment.cutoffdate, status.lastattempt?.extensionduedate ?? 0);
    if (cutoff > 0 && cutoff < this.now()) reasons.push('The effective cutoff has passed.');
    const existing = fileList(status);
    if (existing.length)
      reasons.push('Existing attachments will not be replaced; use Moodle to edit them.');
    if (status.lastattempt?.submission && !status.lastattempt.submission.plugins)
      reasons.push('Existing submission contents are unknown.');
    if (status.lastattempt?.submission?.status === 'submitted')
      reasons.push('Already submitted work must be edited in Moodle.');
    if (assignment.submissiondrafts === 0 && assignment.requiresubmissionstatement !== 0)
      reasons.push(
        'Submission-statement requirements are enabled or unknown; use Moodle to submit.',
      );
    const maxFiles = Number(config.maxfilesubmissions);
    const maxBytes = Number(config.maxsubmissionsizebytes);
    if (
      !Number.isSafeInteger(maxFiles) ||
      maxFiles <= 0 ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 0
    )
      reasons.push('Assignment file limits are unknown.');
    return {
      assignment,
      status,
      requirements: {
        assignment_id: assignmentId,
        upload_supported: reasons.length === 0,
        reasons,
        saving_submits_for_grading: assignment.submissiondrafts === 0,
        max_files: Number.isSafeInteger(maxFiles) ? Math.min(5, maxFiles) : 0,
        max_file_bytes: maxBytes > 0 ? Math.min(MAX_UPLOAD_BYTES, maxBytes) : MAX_UPLOAD_BYTES,
        max_total_bytes: MAX_UPLOAD_BYTES,
        accepted_types: config.filetypeslist ?? '',
        existing_files: existing.map((f) => ({ filename: f.filename, filesize: f.filesize })),
        note: 'Moodle enforces additional site, service, quota and file-type limits. This tool does not finalize draft submissions.',
      },
    };
  }
  async upload(
    assignmentId: number,
    files: UploadFile[],
    requestId: string,
    confirmSubmission = false,
  ): Promise<Record<string, unknown>> {
    validateFiles(files);
    if (!/^[a-zA-Z0-9_-]{16,128}$/.test(requestId))
      throw new AppError(
        'INVALID_INPUT',
        'Use a unique request_id of 16–128 letters, digits, underscores or hyphens.',
      );
    let records = history.get(this.client);
    if (!records) {
      records = new Map();
      history.set(this.client, records);
    }
    for (const [key, value] of records) if (value.expires < Date.now()) records.delete(key);
    const hash = createHash('sha256')
      .update(
        JSON.stringify({
          assignmentId,
          confirmSubmission,
          files: files.map((f) => ({
            name: f.filename,
            hash: createHash('sha256').update(f.bytes).digest('hex'),
          })),
        }),
      )
      .digest('hex');
    const credential = await this.client.credentialIdentity();
    const historyKey = `${credential}:${requestId}`;
    const previous = records.get(historyKey);
    if (previous) {
      if (previous.hash !== hash)
        throw new AppError(
          'IDEMPOTENCY_CONFLICT',
          'This request_id was already used with different content.',
        );
      if (previous.result) return previous.result;
      throw new AppError(
        'WRITE_OUTCOME_UNKNOWN',
        'This request is in progress or previously failed. Inspect Moodle before starting a new upload.',
      );
    }
    if (records.size >= 64)
      throw new AppError('BUSY', 'Upload request history is full. Try again later.');
    let active = locks.get(this.client);
    if (!active) {
      active = new Set();
      locks.set(this.client, active);
    }
    if (active.has(assignmentId))
      throw new AppError('BUSY', 'Another upload for this assignment is in progress.');
    active.add(assignmentId);
    try {
      const before = await this.requirements(assignmentId);
      if (!before.requirements.upload_supported)
        throw new AppError('UPLOAD_NOT_AVAILABLE', before.requirements.reasons.join(' '));
      if (before.requirements.saving_submits_for_grading && !confirmSubmission)
        throw new AppError(
          'SUBMISSION_CONFIRMATION_REQUIRED',
          'Saving files immediately submits this assignment. Ask the user to confirm before setting confirm_submission=true.',
        );
      if (
        files.length > before.requirements.max_files ||
        files.some((f) => f.bytes.byteLength > before.requirements.max_file_bytes)
      )
        throw new AppError('FILE_LIMIT', 'Files exceed the assignment limits.');
      const accepted = before.requirements.accepted_types.trim();
      if (accepted && accepted !== '*') {
        const types = accepted.split(/[\s,;]+/).filter(Boolean);
        if (types.some((t) => !/^\.[a-z0-9]+$/i.test(t)))
          throw new AppError(
            'FILE_RESTRICTION_UNSUPPORTED',
            'This assignment uses grouped or custom file-type restrictions; use Moodle.',
          );
        if (files.some((f) => !types.includes('.' + f.filename.split('.').at(-1)!.toLowerCase())))
          throw new AppError('FILE_TYPE', 'A file does not match the assignment accepted types.');
      }
      const entry = { hash, expires: Date.now() + 15 * 60_000 };
      records.set(historyKey, entry);
      const draftId = await this.client.uploadDraftFiles(files, credential);
      const after = await this.requirements(assignmentId);
      if (
        !after.requirements.upload_supported ||
        JSON.stringify(after.status.lastattempt) !== JSON.stringify(before.status.lastattempt) ||
        JSON.stringify(after.assignment) !== JSON.stringify(before.assignment)
      )
        throw new AppError(
          'SUBMISSION_CHANGED',
          'Assignment or submission changed during file upload. Draft files may exist; no save was attempted. Review Moodle.',
        );
      await this.client.saveAssignmentFiles(assignmentId, draftId, credential);
      let verified = false;
      let state: string | undefined;
      try {
        const current = (
          await this.client.call(
            'mod_assign_get_submission_status',
            { assignid: assignmentId },
            statusSchema,
            true,
          )
        ).data;
        state = current.lastattempt?.submission?.status;
        const attached = fileList(current);
        verified =
          attached.length === files.length &&
          files.every((f) =>
            attached.some(
              (a) =>
                a.filename === f.filename &&
                (a.filesize === undefined || a.filesize === f.bytes.byteLength),
            ),
          );
      } catch {
        /* A read failure never retries a write. */
      }
      const result = {
        ok: true,
        data: {
          assignment_id: assignmentId,
          outcome: verified ? 'saved_and_verified' : 'saved_verification_required',
          submission_state: state ?? 'unknown',
          files: files.map((f) => ({ filename: f.filename, bytes: f.bytes.byteLength })),
          request_id: requestId,
        },
        meta: {
          live: true,
          untrusted_content: true,
          warning: verified
            ? null
            : 'Moodle acknowledged the save, but attachment verification was incomplete. Review Moodle before retrying.',
        },
      };
      records.set(historyKey, { ...entry, result });
      return result;
    } finally {
      active.delete(assignmentId);
    }
  }
}
