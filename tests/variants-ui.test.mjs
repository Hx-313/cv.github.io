import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { workspaceLabel, baseChangedSince, snapshotTitle, SECTION_LABELS } = require('../scripts/variants.js');

describe('role CV editor wording', () => {
  it('says which CV is open', () => {
    assert.equal(workspaceLabel(null), 'Editing: Base CV');
    assert.equal(workspaceLabel({ id: 'x', name: 'Flutter Lead' }), 'Editing: Flutter Lead');
  });

  it('flags a role CV whose base has been saved since it was copied', () => {
    assert.equal(baseChangedSince({ base_revision: 3 }, 5), true);
    assert.equal(baseChangedSince({ base_revision: 5 }, 5), false);
  });

  it('names base history entries by what replaced them', () => {
    assert.equal(snapshotTitle({ reason: 'migrate', source_name: 'Flutter Lead' }), 'Before moving sections from Flutter Lead');
    assert.equal(snapshotTitle({ reason: 'restore', source_name: null }), 'Before a restore');
  });

  it('offers exactly the sections the server accepts', async () => {
    const { CV_SECTIONS } = await import('../supabase/functions/cv-gateway/variants.mjs');
    assert.deepEqual(Object.keys(SECTION_LABELS), Object.keys(CV_SECTIONS));
  });
});

describe('AI proposal approval with a role CV open', () => {
  it('only loads the approved base into the editor when the base CV is the one open', async () => {
    const { readFileSync } = await import('node:fs');
    const agents = readFileSync(new URL('../scripts/agents.js', import.meta.url), 'utf8');
    assert.match(agents, /if \(!CVRemote\.activeVariant\(\)\) storeRemoteDocument\(/);
  });
});
