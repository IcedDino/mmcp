import { describe, expect, it } from 'vitest';
import { tokenFromForm } from '../src/auth/manual-token.js';

describe('permitted security-key import', () => {
  it('accepts a single Moodle token from a local form', () => {
    const token = 'a'.repeat(32);
    expect(
      tokenFromForm(
        new URLSearchParams({ token: ` ${token} ` }).toString(),
        'application/x-www-form-urlencoded; charset=UTF-8',
      ),
    ).toBe(token);
  });
  it.each([
    '',
    'a'.repeat(31),
    'a'.repeat(33),
    'g'.repeat(32),
    'uaamcp://token=YWJj',
    'https://example.com/?token=secret',
  ])('rejects malformed values without reflecting them', (token) => {
    expect(() =>
      tokenFromForm(new URLSearchParams({ token }).toString(), 'application/x-www-form-urlencoded'),
    ).toThrow('Enter a Moodle web-service security key.');
  });
  it('rejects ambiguous duplicate tokens', () => {
    expect(() =>
      tokenFromForm(
        `token=${'a'.repeat(32)}&token=${'b'.repeat(32)}`,
        'application/x-www-form-urlencoded',
      ),
    ).toThrow();
  });
  it('rejects missing fields and unexpected content types', () => {
    expect(() => tokenFromForm('callback=other', 'application/x-www-form-urlencoded')).toThrow();
    expect(() =>
      tokenFromForm(JSON.stringify({ token: 'a'.repeat(32) }), 'application/json'),
    ).toThrow();
  });
});
