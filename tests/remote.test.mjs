import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const remoteSource = await readFile(new URL('../scripts/remote.js', import.meta.url), 'utf8');

function createRemote(fetchImpl) {
  const values = new Map();
  const timers = new Map();
  let nextTimer = 0;
  const localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key)
  };
  const window = {
    CV_SUPABASE_CONFIG: {
      url: 'https://example.supabase.co',
      publishableKey: 'sb_publishable_test'
    },
    addEventListener() {}
  };
  runInNewContext(remoteSource, {
    window,
    localStorage,
    fetch: fetchImpl,
    setTimeout: (callback, delay) => {
      const id = ++nextTimer;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    Date,
    JSON,
    Number,
    Promise,
    Error
  });
  return {
    client: window.CVRemote,
    values,
    async runTimer(delay) {
      const match = [...timers].find(([, timer]) => timer.delay === delay);
      assert.ok(match, `expected a ${delay}ms timer`);
      timers.delete(match[0]);
      return match[1].callback();
    }
  };
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

describe('private remote client', () => {
  it('stores only the session token and sends the public key on login', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({
        token: 'b'.repeat(43),
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      });
    };
    const { client, values } = createRemote(fetchImpl);
    await client.login('owner phrase');

    assert.equal(calls[0].url, 'https://example.supabase.co/functions/v1/cv-gateway');
    assert.equal(calls[0].options.headers.apikey, 'sb_publishable_test');
    assert.equal(calls[0].options.headers.Authorization, undefined);
    assert.equal(JSON.parse(calls[0].options.body).passphrase, 'owner phrase');
    const storedSession = JSON.parse(values.get('cv_remote_session'));
    assert.equal(storedSession.token, 'b'.repeat(43));
    assert.equal(typeof storedSession.expiresAt, 'string');
    assert.equal(values.get('cv_remote_session').includes('owner phrase'), false);
  });

  it('loads the remote document with the stored bearer session', async () => {
    const calls = [];
    const token = 'c'.repeat(43);
    const remoteDocument = { version: 1, resume: { name: 'Example CV' }, density: 'normal' };
    const fetchImpl = async (_url, options) => {
      const payload = JSON.parse(options.body);
      calls.push({ options, payload });
      return payload.action === 'login'
        ? jsonResponse({ token, expiresAt: new Date(Date.now() + 60_000).toISOString() })
        : jsonResponse({ document: remoteDocument, revision: 4, updatedAt: '2026-12-04T00:00:00.000Z' });
    };
    const { client } = createRemote(fetchImpl);
    await client.login('owner phrase');
    const result = await client.load();

    assert.equal(calls[1].payload.action, 'load');
    assert.equal(calls[1].options.headers.Authorization, `Bearer ${token}`);
    assert.equal(result.revision, 4);
    assert.equal(result.document.resume.name, 'Example CV');
  });

  it('explains when the CV gateway has not been deployed', async () => {
    const fetchImpl = async () => new Response('Not Found', { status: 404 });
    const { client } = createRemote(fetchImpl);

    await assert.rejects(client.login('owner phrase'), (error) => {
      assert.equal(error.status, 404);
      assert.match(error.message, /gateway.*not deployed/i);
      return true;
    });
  });

  it('locks the local session before waiting for server revocation', async () => {
    let finishLogout;
    const fetchImpl = async (_url, options) => {
      const { action } = JSON.parse(options.body);
      if (action === 'login') {
        return jsonResponse({
          token: 'a'.repeat(43),
          expiresAt: new Date(Date.now() + 60_000).toISOString()
        });
      }
      return new Promise((resolve) => { finishLogout = resolve; });
    };
    const { client, values } = createRemote(fetchImpl);
    await client.login('private phrase');

    const signOut = client.logout();
    assert.equal(values.has('cv_remote_session'), false);
    finishLogout(jsonResponse({ ok: true }));
    await signOut;
  });

  it('stops autosaving after a revision conflict until the remote is reloaded', async () => {
    let saveCount = 0;
    const calls = [];
    const token = 'd'.repeat(43);
    const fetchImpl = async (_url, options) => {
      const payload = JSON.parse(options.body);
      calls.push(payload);
      if (payload.action === 'login') {
        return jsonResponse({ token, expiresAt: new Date(Date.now() + 60_000).toISOString() });
      }
      if (payload.action === 'load') {
        return jsonResponse({ document: null, revision: 5, updatedAt: '2026-12-04T00:00:00.000Z' });
      }
      saveCount += 1;
      return saveCount === 1
        ? jsonResponse({ error: 'CV changed on another device', currentRevision: 5 }, 409)
        : jsonResponse({ revision: 6, updatedAt: '2026-12-04T00:01:00.000Z' });
    };
    const { client, runTimer } = createRemote(fetchImpl);
    const statuses = [];
    client.onStatus((state) => statuses.push(state));
    await client.login('owner phrase');
    await client.load();
    const document = { version: 1, resume: { name: 'Draft' }, density: 'normal' };

    client.queueSave(document);
    await runTimer(900);
    client.queueSave({ ...document, resume: { name: 'Newer local draft' } });
    assert.equal(statuses.at(-1), 'conflict');
    assert.equal(calls.filter((call) => call.action === 'save').length, 1);

    await client.load();
    client.queueSave(document);
    await runTimer(900);
    assert.equal(calls.filter((call) => call.action === 'save').length, 2);
    assert.equal(calls.at(-1).expectedRevision, 5);
  });
});
