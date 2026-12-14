import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const remoteSource = await readFile(new URL('../scripts/remote.js', import.meta.url), 'utf8');
const ID = '0b6c2d1e-8f3a-4c5b-9d7e-1a2b3c4d5e6f';
const doc = { version: 1, density: 'normal', resume: { name: 'Example' } };

/* Signed-in CVRemote with a fake gateway that records every action. */
function signedIn(reply = () => ({})) {
  const values = new Map([['cv_remote_session', JSON.stringify({ token: 'a'.repeat(43), expiresAt: new Date(Date.now() + 60_000).toISOString() })]]);
  const calls = [];
  const timers = [];
  const fetchImpl = async (_url, options) => {
    const payload = JSON.parse(options.body);
    calls.push(payload);
    const [body, status = 200] = [].concat(reply(payload));
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  const window = { CV_SUPABASE_CONFIG: { url: 'https://example.supabase.co', publishableKey: 'k' }, addEventListener() {} };
  runInNewContext(remoteSource, {
    window, fetch: fetchImpl, Date, JSON, Number, Promise, Error,
    localStorage: { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: (k) => values.delete(k) },
    setTimeout: (callback, delay) => timers.push({ callback, delay }), clearTimeout() {},
  });
  return { client: window.CVRemote, calls, values, timers };
}

describe('role CVs in the remote client', () => {
  it('loads and saves the base CV until a role CV is opened', async () => {
    const { client, calls } = signedIn((p) => ({ document: doc, revision: 3, updatedAt: 't' }));
    assert.equal(client.activeVariant(), null);
    await client.load();
    await client.save(doc);
    assert.deepEqual(calls.map((c) => c.action), ['load', 'save']);
    assert.equal(calls[1].expectedRevision, 3);
  });

  it('routes load and save to the open role CV and remembers it across reloads', async () => {
    const { client, calls, values } = signedIn((p) => p.action === 'load_variant'
      ? { document: doc, revision: 7, updatedAt: 't', variant: { id: ID, name: 'Lead', base_revision: 3 } }
      : { revision: 8, updatedAt: 't' });
    const opened = await client.openVariant({ id: ID, name: 'Lead' });
    assert.equal(opened.revision, 7);
    await client.save(doc);
    assert.deepEqual(calls.map((c) => [c.action, c.id]), [['load_variant', ID], ['save_variant', ID]]);
    assert.equal(calls[1].expectedRevision, 7);
    assert.deepEqual(JSON.parse(values.get('cv_active_variant')), { id: ID, name: 'Lead' });
    assert.equal(client.activeVariant().name, 'Lead');
  });

  it('returns to the base CV when the open role CV was deleted elsewhere', async () => {
    const { client, calls, values } = signedIn((p) => p.action === 'load_variant'
      ? [{ error: 'This role CV no longer exists.' }, 404]
      : { document: doc, revision: 3, updatedAt: 't' });
    values.set('cv_local_updated_at', '2099-01-01T00:00:00.000Z');
    await assert.rejects(client.openVariant({ id: ID, name: 'Lead' }));
    assert.equal(client.activeVariant(), null);
    assert.equal(values.has('cv_local_updated_at'), false, 'the deleted CV draft is not treated as unsaved base edits');
    const result = await client.load();
    assert.equal(result.revision, 3);
    assert.equal(calls.at(-1).action, 'load');
  });

  it('refuses to switch CVs while an edit is still waiting to be saved', async () => {
    const { client } = signedIn(() => ({ document: doc, revision: 1, updatedAt: 't' }));
    await client.load();
    client.queueSave(doc);
    await assert.rejects(client.openVariant(null), (error) => error.status === 409);
  });

  it('keeps the role CV revision when an AI proposal is approved into the base', async () => {
    const { client, calls } = signedIn((p) => p.action === 'load_variant'
      ? { document: doc, revision: 7, updatedAt: 't', variant: { id: ID, name: 'Lead', base_revision: 3 } }
      : p.action === 'review_proposal' ? { status: 'approved', revision: 99 } : { revision: 8, updatedAt: 't' });
    await client.openVariant({ id: ID, name: 'Lead' });
    await client.reviewProposal(ID, 'approve');
    await client.save(doc);
    assert.equal(calls.at(-1).expectedRevision, 7);
  });

  it('sends migrations with the chosen sections and the base revision they were based on', async () => {
    const { client, calls } = signedIn(() => ({ status: 'replaced', revision: 5 }));
    await client.migrateVariant(ID, ['summary', 'skills'], 4);
    assert.deepEqual(calls[0], { action: 'migrate_variant', id: ID, sections: ['summary', 'skills'], expectedBaseRevision: 4 });
  });
});
