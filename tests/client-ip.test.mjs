import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clientIp } from '../supabase/functions/cv-gateway/client-ip.mjs';

describe('Supabase client IP extraction', () => {
  it('uses the original client address from the forwarded chain', () => {
    const request = new Request('https://example.test', {
      headers: { 'x-forwarded-for': '203.0.113.9, 198.51.100.3' }
    });
    assert.equal(clientIp(request), '203.0.113.9');
  });
});
