import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleVariantAction } from '../supabase/functions/cv-gateway/variant-actions.ts';

const ID = '0b6c2d1e-8f3a-4c5b-9d7e-1a2b3c4d5e6f';
const json = (_origin, body, status = 200) => new Response(JSON.stringify(body), { status });
const fail = (origin, status, error) => json(origin, { error }, status);
const baseRow = { document: { version: 1, density: 'normal', resume: { summary: 'Base', jobs: ['b'], sectionTitles: {} } }, revision: 4, updated_at: 'then' };

/* Fake Supabase client: every query chain resolves to the result chosen for its table. */
function fakeDb({ tables = {}, rpc = { status: 'replaced', revision: 5 } } = {}) {
  const calls = [];
  const chain = (table) => new Proxy({}, {
    get: (_target, key) => key === 'then'
      ? (resolve) => resolve(tables[table] ?? { data: null, error: null })
      : (...args) => { calls.push({ table, method: key, args }); return chain(table); },
  });
  return {
    calls,
    from: (table) => chain(table),
    rpc: async (name, args) => { calls.push({ rpc: name, args }); return { data: rpc, error: null }; },
  };
}

function helpers(db, base = baseRow) {
  return { db, origin: 'https://cv.example', json, fail, isCvDocument: (v) => v?.version === 1, documentTooLarge: () => false, base: async () => base };
}

const read = async (response) => ({ status: response.status, body: await response.json() });

describe('migrate_variant', () => {
  it('replaces the base with only the chosen sections, checked against the expected base revision', async () => {
    const db = fakeDb({ tables: { cv_variants: { data: { name: 'Lead', document: { version: 1, density: 'compact', resume: { summary: 'Role', jobs: ['r'] } } }, error: null } } });
    const { status } = await read(await handleVariantAction({ action: 'migrate_variant', id: ID, sections: ['summary'], expectedBaseRevision: 4 }, helpers(db)));
    assert.equal(status, 200);
    const call = db.calls.find((c) => c.rpc === 'replace_cv_base');
    assert.equal(call.args.p_document.resume.summary, 'Role');
    assert.deepEqual(call.args.p_document.resume.jobs, ['b']);
    assert.equal(call.args.p_document.density, 'normal');
    assert.equal(call.args.p_expected_revision, 4);
    assert.equal(call.args.p_reason, 'migrate');
  });

  it('reports a stale base as 409 without echoing documents', async () => {
    const db = fakeDb({ rpc: { status: 'stale', currentRevision: 6 }, tables: { cv_variants: { data: { name: 'Lead', document: { version: 1, density: 'normal', resume: {} } }, error: null } } });
    const { status, body } = await read(await handleVariantAction({ action: 'migrate_variant', id: ID, sections: ['skills'], expectedBaseRevision: 4 }, helpers(db)));
    assert.equal(status, 409);
    assert.equal(body.currentRevision, 6);
    assert.equal(body.document, undefined);
  });

  it('rejects unknown sections before touching the database', async () => {
    const db = fakeDb();
    const { status } = await read(await handleVariantAction({ action: 'migrate_variant', id: ID, sections: ['password'], expectedBaseRevision: 4 }, helpers(db)));
    assert.equal(status, 400);
    assert.equal(db.calls.length, 0);
  });
});

describe('role CV input checks', () => {
  it('rejects a malformed id without echoing it', async () => {
    const { status, body } = await read(await handleVariantAction({ action: 'load_variant', id: "1' or 1=1" }, helpers(fakeDb())));
    assert.equal(status, 400);
    assert.doesNotMatch(JSON.stringify(body), /or 1=1/);
  });

  it('rejects a blank role CV name', async () => {
    const { status } = await read(await handleVariantAction({ action: 'create_variant', name: '   ' }, helpers(fakeDb())));
    assert.equal(status, 400);
  });

  it('refuses to create a role CV before a base CV exists', async () => {
    const db = fakeDb({ tables: { cv_variants: { count: 0, error: null } } });
    const { status } = await read(await handleVariantAction({ action: 'create_variant', name: 'Lead' }, helpers(db, null)));
    assert.equal(status, 409);
  });

  it('creates a role CV as a copy of the current base', async () => {
    const db = fakeDb({ tables: { cv_variants: { count: 0, data: { id: ID, name: 'Lead' }, error: null } } });
    const { status } = await read(await handleVariantAction({ action: 'create_variant', name: ' Lead ' }, helpers(db)));
    assert.equal(status, 200);
    const insert = db.calls.find((c) => c.method === 'insert');
    assert.deepEqual(insert.args[0], { name: 'Lead', document: baseRow.document, base_revision: 4 });
  });

  it('rejects saving a role CV with an invalid document or revision', async () => {
    const h = helpers(fakeDb());
    assert.equal((await handleVariantAction({ action: 'save_variant', id: ID, document: {}, expectedRevision: 1 }, h)).status, 400);
    assert.equal((await handleVariantAction({ action: 'save_variant', id: ID, document: { version: 1 }, expectedRevision: 0 }, h)).status, 400);
  });
});
