import { AppError } from '../moodle/errors.js';

/** A token explicitly obtained through the user's permitted Moodle security-keys page. */
export function tokenFromForm(body: string, contentType?: string): string {
  if (contentType?.split(';')[0]?.trim() !== 'application/x-www-form-urlencoded')
    throw new AppError('INVALID_INPUT', 'Use the local security-key import form.');
  const fields = new URLSearchParams(body);
  const values = fields.getAll('token');
  const token = values[0]?.trim();
  if (values.length !== 1 || !token || !/^[a-f0-9]{32}$/i.test(token))
    throw new AppError('INVALID_INPUT', 'Enter a Moodle web-service security key.');
  return token;
}
