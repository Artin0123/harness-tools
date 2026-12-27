import assert from 'node:assert/strict';
import trimContext from '../../trim-context/index.ts';

let hook;
trimContext({
  on(name, handler) {
    assert.equal(name, 'context_with_system');
    hook = handler;
  },
});

const messages = [
  { role: 'system', content: '', sections: { preamble: '<cwd>自訂文字</cwd>', model: 'A', cwd: '/a', skills: 'keep' }, toolsAdded: [{ name: 'read' }] },
  { role: 'user', content: '<model>example</model>' },
  { role: 'system', content: '', sections: { model: 'B', cwd: '/b', project_context: 'keep' } },
  { role: 'system', content: 'plain text' },
];
const expected = structuredClone(messages);
expected[0].sections = { preamble: '<cwd>自訂文字</cwd>', skills: 'keep' };
expected[2].sections = { project_context: 'keep' };
const result = await hook({ messages });
assert.deepEqual(result.messages, expected);
assert.deepEqual((await hook(result)).messages, expected);
console.log('trim-context: hook checks passed');
