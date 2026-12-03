import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/index.js';

const secrets = {
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  MCP_API_KEY: 'x'.repeat(48),
};

describe('Render configuration', () => {
  it('uses the Render HTTPS URL in production when PUBLIC_URL is unset', () => {
    expect(
      loadConfig({
        ...secrets,
        NODE_ENV: 'production',
        RENDER: 'true',
        RENDER_EXTERNAL_URL: 'https://uaa-moodle-mcp-test.onrender.com',
      }).PUBLIC_URL,
    ).toBe('https://uaa-moodle-mcp-test.onrender.com');
  });

  it('prefers an explicit canonical URL for a custom domain', () => {
    expect(
      loadConfig({
        ...secrets,
        NODE_ENV: 'production',
        RENDER: 'true',
        RENDER_EXTERNAL_URL: 'https://uaa-moodle-mcp-test.onrender.com',
        PUBLIC_URL: 'https://moodle-assistant.example.com',
      }).PUBLIC_URL,
    ).toBe('https://moodle-assistant.example.com');
  });

  it('rejects an insecure Render production URL', () => {
    expect(() =>
      loadConfig({
        ...secrets,
        NODE_ENV: 'production',
        RENDER: 'true',
        RENDER_EXTERNAL_URL: 'http://uaa-moodle-mcp-test.onrender.com',
      }),
    ).toThrow('Production PUBLIC_URL requires HTTPS');
  });

  it('retains the local default outside Render', () => {
    expect(
      loadConfig({
        ...secrets,
        RENDER_EXTERNAL_URL: 'https://unused.onrender.com',
      }).PUBLIC_URL,
    ).toBe('http://localhost:3000');
  });
});
