import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CV_SECTIONS,
  MAX_VARIANT_NAME_LENGTH,
  variantName,
  isRecordId,
  migrationSections,
  mergeSections,
} from '../supabase/functions/cv-gateway/variants.mjs';

const doc = (resume, density = 'normal') => ({ version: 1, density, resume });

const base = doc({
  name: 'Base Name', title: 'Flutter Developer', phone: '1', email: 'a@example.com', location: 'Here', links: ['x'],
  summary: 'Base summary', jobs: [{ title: 'Base job' }], edu: [], projects: [{ name: 'P1' }], skills: ['Dart'],
  certs: [], refs: [{ name: 'Ref' }], sectionTitles: { projects: 'Projects', certs: 'Certifications' },
});
const role = doc({
  name: 'Role Name', title: 'Flutter Lead', phone: '2', email: 'b@example.com', location: 'There', links: ['y'],
  summary: 'Role summary', jobs: [{ title: 'Role job' }], edu: [{ school: 'S' }], projects: [{ name: 'P2' }], skills: ['Dart', 'Kotlin'],
  certs: [{ name: 'C' }], refs: [], sectionTitles: { projects: 'Selected work', certs: 'Courses' },
}, 'compact');

describe('variantName()', () => {
  it('trims a valid name', () => assert.equal(variantName('  Flutter Lead  '), 'Flutter Lead'));
  it('rejects empty, too long and non-string names', () => {
    assert.equal(variantName('   '), null);
    assert.equal(variantName('x'.repeat(MAX_VARIANT_NAME_LENGTH + 1)), null);
    assert.equal(variantName(42), null);
  });
});

describe('isRecordId()', () => {
  it('accepts a UUID and rejects anything else', () => {
    assert.equal(isRecordId('0b6c2d1e-8f3a-4c5b-9d7e-1a2b3c4d5e6f'), true);
    assert.equal(isRecordId('1; drop table'), false);
    assert.equal(isRecordId(undefined), false);
  });
});

describe('migrationSections()', () => {
  it('keeps known sections once, in a stable order', () => {
    assert.deepEqual(migrationSections(['skills', 'summary', 'skills']), ['summary', 'skills']);
  });
  it('rejects an empty list, unknown sections and non-arrays', () => {
    assert.equal(migrationSections([]), null);
    assert.equal(migrationSections(['summary', 'password']), null);
    assert.equal(migrationSections('summary'), null);
  });
});

describe('mergeSections()', () => {
  it('copies only the chosen sections from the role CV into the base', () => {
    const merged = mergeSections(base, role, ['summary', 'skills']);
    assert.equal(merged.resume.summary, 'Role summary');
    assert.deepEqual(merged.resume.skills, ['Dart', 'Kotlin']);
    assert.deepEqual(merged.resume.jobs, [{ title: 'Base job' }]);
    assert.equal(merged.resume.name, 'Base Name');
    assert.equal(merged.density, 'normal', 'the base keeps its own density');
  });

  it('moves a section title together with its section', () => {
    const merged = mergeSections(base, role, ['projects']);
    assert.deepEqual(merged.resume.projects, [{ name: 'P2' }]);
    assert.equal(merged.resume.sectionTitles.projects, 'Selected work');
    assert.equal(merged.resume.sectionTitles.certs, 'Certifications');
  });

  it('copies every header field for the header section', () => {
    const merged = mergeSections(base, role, ['header']);
    for (const field of CV_SECTIONS.header) assert.deepEqual(merged.resume[field], role.resume[field]);
    assert.equal(merged.resume.summary, 'Base summary');
  });

  it('never changes either input document', () => {
    const before = JSON.stringify([base, role]);
    const merged = mergeSections(base, role, ['jobs']);
    merged.resume.jobs.push({ title: 'later' });
    assert.equal(JSON.stringify([base, role]), before);
  });
});
