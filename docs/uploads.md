# Student assignment files

Set `ENABLE_ASSIGNMENT_UPLOADS=true` to add three tools to the original thirteen:

| Tool                                 | Behavior                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `get_assignment_upload_requirements` | Reads live editability, file limits, accepted types, existing attachments and save/submission behavior. |
| `upload_assignment_files`            | Accepts user-selected ChatGPT attachments using `openai/fileParams`.                                    |
| `upload_assignment_files_base64`     | Accepts exact base64 bytes from local MCP clients.                                                      |

OAuth requires `moodle:read` for MCP access and an additional `moodle:write` scope for uploads. The owner bearer key grants both when uploads are enabled. Writes have conservative MCP annotations: readOnly false, destructive true, idempotent false. Insufficient OAuth scope returns the MCP authentication challenge without contacting Moodle. File-input schemas follow the [OpenAI file parameter contract](https://developers.openai.com/plugins/reference): each file declares download_url/file_id as required and mime_type/file_name as optional. Filename overrides are available when the host omits the name.

The supported Moodle sequence is [multipart draft upload](https://github.com/moodle/moodle/blob/MOODLE_405_STABLE/webservice/upload.php), followed by [mod_assign_save_submission](https://github.com/moodle/moodle/blob/MOODLE_405_STABLE/mod/assign/externallib.php). Its plugin field is `plugindata[files_filemanager]`. The absence of `core_files_upload` in discovery does not disable the separate upload endpoint. The service's uploadfiles flag and Moodle capabilities remain authoritative; they are not inferred from function discovery.

Saving an assignment with draft mode disabled immediately changes its status to submitted. The preflight reports this and the write refuses to proceed unless `confirm_submission=true`, after the user confirms that consequence. Draft-enabled assignments remain drafts; final submission is performed in Moodle. No submit_for_grading call, grade change, teacher action or message post is exposed.

## Initial supported cases

- New individual, file-only submissions with no existing attachments.
- Explicit editable/open status from Moodle, before the effective cutoff.
- At most five files and 8 MiB combined, further limited by the assignment.
- Ordinary document, image, archive and source-code extensions listed in files.ts. No executable file extensions or filesystem paths.
- Plain extension restrictions such as `.pdf,.docx`. Grouped/custom restrictions require Moodle's UI in this release.

Group work, already submitted work, mixed/custom submission plugins, existing attachments, unknown configuration and final submissions requiring a statement are refused. These safeguards avoid overwriting another person's work or erasing existing text. Later support should preserve existing content through Moodle's supported draft-management API rather than silently replacing it.

## Failure and retry behavior

Reads are live during preflight. A credential identity check before each write stops the operation if the linked Moodle token changes mid-upload. After uploading to the draft area, the helper rechecks the assignment/submission before saving; a change stops the save. A successful save is followed by an attachment/status read. `saved_and_verified` means the filenames/count/sizes were confirmed. `saved_verification_required` means Moodle acknowledged saving, but the follow-up read was inconclusive; review Moodle before retrying.

Writes are never automatically retried or cached by the REST read client. Timeouts and transport failures return WRITE_OUTCOME_UNKNOWN. Moodle may already have processed them. Draft files can remain after a partial failure; they are not automatically deleted. A client-side check cannot provide an atomic cross-client transaction with Moodle, so simultaneous manual editing still requires care.

Provide a unique request_id (16–128 letters, digits, underscores or hyphens), and reuse it for a retry of identical bytes. A bounded, fifteen-minute in-process history prevents duplicate writes and rejects changed content under the same ID. It is not durable across server restarts. Existing-file preflight remains in place, but always review Moodle after an uncertain result. Use a single server instance.

ChatGPT files are downloaded only over HTTPS from exact `FILE_DOWNLOAD_HOSTS` entries. The default is files.oaiusercontent.com. DNS answers must be public and are pinned for the connection; the original hostname remains in TLS verification. Alternate ports, credentials, redirects, non-public addresses and oversized streams are rejected. Add a different legitimate attachment host only after checking the actual host; never allow arbitrary URLs or wildcard cloud-storage domains. Signed download URLs are transient credentials and must not be logged or included in tool results. File bytes stay in memory and are not executed or stored on the MCP host.

## Local client example

```json
{
  "name": "upload_assignment_files_base64",
  "arguments": {
    "assignment_id": 123,
    "request_id": "replace-with-a-unique-request-id",
    "files": [{ "filename": "answer.txt", "content_base64": "SGVsbG8=" }],
    "confirm_submission": false
  }
}
```

The ID and bytes above are documentation placeholders. No real assignment upload has been performed by this task. An actual end-to-end write requires the student's chosen assignment and files, and confirmation when saving submits for grading.
