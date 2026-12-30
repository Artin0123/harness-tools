// Behavior battery for the chat-trim-context plugin.
//
//   node opencode/tests/chat-trim-context/index.mjs
//
// The test never runs OpenCode: it loads the ACTUAL plugin module (Node
// native TS type-stripping), runs setup() with a plugin environment that
// only records the registered hook callbacks, then calls each of the three
// callbacks directly with handmade events to pin the mutation behavior.
import {readFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const moduleDir = join(here, '..', '..', 'chat-trim-context');

let pass = 0;
const failures = [];
const check = (name, ok, detail) => { if (ok) pass++; else failures.push(`${name} -> ${detail}`); };
const json = (v) => JSON.stringify(v);

const moduleSrc = readFileSync(join(moduleDir, 'index.ts'), 'utf8');

// ---------- source-text pins (structured instruction keys) ----------
check('L[src]: strips core/date, core/environment, core/temp-dir by key',
  moduleSrc.includes('"core/date"')
  && moduleSrc.includes('"core/environment"')
  && moduleSrc.includes('"core/temp-dir"'),
  'STRIP_KEYS');

// ---------- layer 1: drive the real module ----------
let mod = null;
const hooks = new Map();
const ctx = {session: {hook: (name, cb) => hooks.set(name, cb)}};
try {
  mod = await import(pathToFileURL(join(moduleDir, 'index.ts')).href);
  await mod.default.setup(ctx);
  check('L[hook]: registers context/compaction/generate',
    ['context', 'compaction', 'generate'].every((n) => typeof hooks.get(n) === 'function'),
    [...hooks.keys()].join(','));
} catch (error) {
  check('L[hook]: module loads and setup runs', false, String(error));
}

// Inert gate: a missing hook surface must neither throw nor register.
try {
  await mod.default.setup({});
  await mod.default.setup({session: {}});
  check('L[setup]: missing hook surface is inert (no throw)', true, 'no throw');
} catch (error) {
  check('L[setup]: missing hook surface is inert (no throw)', false, String(error));
}

// ---------- behavior scenarios, run against ALL three hooks for parity ----------
const mkPart = (entries) => ({
  type: 'text',
  text: entries.map((e) => e.text).join('\n\n'),
  metadata: {experimental: {instructions: entries}},
});

for (const name of ['context', 'compaction', 'generate']) {
  const cb = hooks.get(name);
  if (typeof cb !== 'function') continue;

  // B1: strips core/date, core/environment, core/temp-dir while keeping mcp-guidance and other instructions.
  {
    const nonText = {type: 'other', data: 1};
    const mixed = [
      {key: 'core/mcp-guidance', text: '<mcp_instructions>\n  <server name="demo">\n    Keep MCP\n  </server>\n</mcp_instructions>'},
      {key: 'core/date', text: "Today's date: Wed Dec 30 2026"},
      {key: 'core/environment', text: 'Here is some useful information about the environment you are running in:\n<env>\n  Platform: win32\n</env>'},
      {key: 'core/temp-dir', text: 'Prefer C:\\tmp\\opencode over generic system temporary directories such as /tmp.'},
      {key: 'core/instructions', text: 'Instructions from: AGENTS.md\nKeep me'},
    ];
    const onlyStripped = [
      {key: 'core/date', text: "Today's date: Wed Dec 30 2026"},
      {key: 'core/environment', text: 'env'},
      {key: 'core/temp-dir', text: 'tmp'},
    ];
    const e1 = {
      agent: 'chat',
      system: [
        {type: 'text', text: 'You are an agent for opencode.'},
        mkPart(mixed),
        mkPart(onlyStripped),
        nonText,
        {type: 'text', text: 'Plain text without instruction metadata'},
      ],
    };
    cb(e1);
    const keptKeys = e1.system[1]?.metadata?.experimental?.instructions?.map((x) => x.key);
    check(`B[${name}]: all-stripped part dropped, system shrinks to 4 parts`,
      e1.system.length === 4, json(e1.system));
    check(`B[${name}]: part 0 exempt, preserved verbatim`,
      e1.system[0]?.text === 'You are an agent for opencode.', json(e1.system[0]));
    check(`B[${name}]: mixed part keeps mcp-guidance and core/instructions verbatim`,
      json(keptKeys) === json(['core/mcp-guidance', 'core/instructions'])
      && e1.system[1]?.text === mixed[0].text + '\n\n' + mixed[4].text,
      json(e1.system[1]));
    check(`B[${name}]: non-text part preserved as-is`,
      e1.system[2] === nonText, json(e1.system[2]));
    check(`B[${name}]: plain text part without metadata untouched`,
      e1.system[3]?.text === 'Plain text without instruction metadata', json(e1.system[3]));
  }
  // B2: non-chat agents (e.g. build) are untouched, byte-for-byte.
  {
    const e2 = {
      agent: 'build',
      system: [
        {type: 'text', text: 'build prompt'},
        mkPart([{key: 'core/environment', text: 'env'}, {key: 'core/date', text: 'date'}]),
      ],
    };
    const before = json(e2.system);
    cb(e2);
    check(`B[${name}]: non-chat agent untouched`, json(e2.system) === before, json(e2.system));
  }
  // B3: part 0 with metadata is still exempt.
  {
    const e3 = {agent: 'chat', system: [mkPart([{key: 'core/environment', text: 'env'}])]};
    const before = json(e3.system);
    cb(e3);
    check(`B[${name}]: part 0 always exempt`, json(e3.system) === before, json(e3.system));
  }
}

for (const f of failures) console.log('  FAIL ' + f);
console.log(`=== oc chat-trim-context battery: ${pass} passed, ${failures.length} failed ===`);
process.exit(failures.length === 0 ? 0 : 1);
