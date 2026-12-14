import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const panel = html.slice(html.indexOf('id="agent-overlay"'), html.indexOf('</section>\n</div>', html.indexOf('id="agent-overlay"')) + 1 || undefined);
const at = (marker) => {
  const index = panel.indexOf(marker);
  assert.notEqual(index, -1, `${marker} is in the AI connections panel`);
  return index;
};

describe('AI connections panel puts proposals first', () => {
  it('shows status messages and the proposal list before the key form and key list', () => {
    const messageAt = at('id="agent-panel-message"');
    const proposalsAt = at('id="agent-proposal-list"');
    assert.ok(messageAt < proposalsAt, 'load errors appear above the proposals');
    assert.ok(proposalsAt < at('class="agent-create"'), 'proposals come before the key form');
    assert.ok(proposalsAt < at('id="agent-key-list"'), 'proposals come before the key list');
  });

  it('opens on the panel title, not the connection-name field further down', () => {
    const agents = readFileSync(new URL('../scripts/agents.js', import.meta.url), 'utf8');
    assert.doesNotMatch(agents, /getElementById\("agent-label"\)\.focus\(\)/);
    assert.match(agents, /getElementById\("agent-title"\)\.focus\(\)/);
    assert.match(panel, /id="agent-title"[^>]*tabindex="-1"/);
  });
});
