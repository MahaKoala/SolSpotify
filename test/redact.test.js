import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { redactSecrets } from '../src/redact.js';

describe('redactSecrets', () => {
  it('strips OAuth tokens and bearer headers from log lines', () => {
    const line = redactSecrets(
      'refresh_token=abc123 access_token=xyz Authorization: Bearer tok_live SPOTIFY_REFRESH_TOKEN=secret'
    );
    assert.equal(line.includes('abc123'), false);
    assert.equal(line.includes('xyz'), false);
    assert.equal(line.includes('tok_live'), false);
    assert.equal(line.includes('secret'), false);
    assert.match(line, /\[redacted\]/);
  });

  it('leaves ordinary playback logs unchanged', () => {
    assert.equal(redactSecrets('[voice] connection ready'), '[voice] connection ready');
  });
});
