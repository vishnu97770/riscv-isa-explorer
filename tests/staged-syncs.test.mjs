/**
 * integration/run-syncs.sh builds the data files in a staging folder, validates them
 * together, and only then replaces the ones in src/. Stand-ins for the five syncs, so
 * these tests need no UDB checkout.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gitEnv } from '../scripts/kernel-git.mjs';

const root = path.resolve(import.meta.dirname, '..');
const SYNCS = {
  'sync_udb_extensions.cjs': 'riscv_extensions',
  'seed-dependency-graph.mjs': 'isa-dependency-graph',
  'sync_udb_params.mjs': 'isa-params',
  'sync_instruction_metadata.mjs': 'instruction-metadata',
  'sync-profile-optional.mjs': 'profile-optional',
};
const OUTPUTS = Object.values(SYNCS);
/** What the stand-ins write: valid together. */
const good = () => ({
  riscv_extensions: { s_trap: [{ id: 'Smfoo', csrs: { foocsr: {} } }] },
  'isa-dependency-graph': { nodes: { Smfoo: { requires: [{ ext: 'Sm' }] }, Sm: { requires: [] } } },
  'isa-params': { params: {} },
  'instruction-metadata': {},
  'profile-optional': {},
});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'staged-syncs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = (...parts) => path.join(dir, ...parts);
  for (const sub of ['integration', 'scripts', 'src', 'udb']) fs.mkdirSync(at(sub));
  for (const name of ['run-syncs.sh', 'validate-staged.mjs']) {
    fs.copyFileSync(path.join(root, 'integration', name), at('integration', name));
  }
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: at('udb'),
      encoding: 'utf8',
      env: gitEnv(),
    }).trim();
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'udb');
  fs.writeFileSync(
    at('integration/versions.env'),
    `UDB_COMMIT=${git('rev-parse', 'HEAD')}\nUDB_FORK_COMMIT=none\nEXPLORER_OFFICIAL_UDB_COMMIT=none\n`,
  );
  fs.writeFileSync(at('src/other.json'), '"not synced"');
  for (const name of OUTPUTS) fs.writeFileSync(at(`src/${name}.json`), '"old"');
  return {
    at,
    data: () =>
      Object.fromEntries(
        fs
          .readdirSync(at('src'))
          .sort()
          .map((name) => [name, fs.readFileSync(at('src', name), 'utf8')]),
      ),
    /** Runs the five stand-ins. `before` is JavaScript that a sync runs before it writes. */
    sync({ write = good(), before = {} } = {}) {
      for (const [script, output] of Object.entries(SYNCS)) {
        const text =
          typeof write[output] === 'string' ? write[output] : JSON.stringify(write[output]);
        fs.writeFileSync(
          at('scripts', script),
          `import('node:fs').then((fs) => {
            ${before[script] ?? ''}
            fs.writeFileSync('src/${output}.json', ${JSON.stringify(text)});
          });`,
        );
      }
      return spawnSync('bash', [at('integration/run-syncs.sh'), dir, at('udb')], {
        encoding: 'utf8',
      });
    },
  };
}
const refuses = (workspace, options, reason) => {
  const before = workspace.data();
  const { status, stderr } = workspace.sync(options);
  assert.notEqual(status, 0);
  assert.match(stderr, reason);
  assert.match(stderr, /data files are as they were/);
  assert.deepEqual(workspace.data(), before);
};

test('a good run publishes all five files, and leaves nothing behind', (t) => {
  const workspace = fixture(t);
  const { status, stderr } = workspace.sync();
  assert.equal(status, 0, stderr);
  const data = workspace.data();
  for (const name of OUTPUTS) assert.deepEqual(JSON.parse(data[`${name}.json`]), good()[name]);
  assert.equal(data['other.json'], '"not synced"');
  assert.equal(Object.keys(data).length, OUTPUTS.length + 1);
  assert.equal(fs.existsSync(workspace.at('.cache/udb-sync')), false);
});

test('while the syncs run, src/ still has every old file', (t) => {
  const workspace = fixture(t);
  const seen = workspace.at('seen.json');
  const look = `fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify(
    ${JSON.stringify(OUTPUTS)}.map((n) => fs.readFileSync(
      ${JSON.stringify(workspace.at('src'))} + '/' + n + '.json', 'utf8'))));`;
  assert.equal(workspace.sync({ before: { 'sync-profile-optional.mjs': look } }).status, 0);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(seen, 'utf8')),
    OUTPUTS.map(() => '"old"'),
  );
});

test('a file that a failed run created is not left in src/', (t) => {
  const workspace = fixture(t);
  fs.rmSync(workspace.at('src/profile-optional.json'));
  const before = {
    'sync-profile-optional.mjs': "fs.writeFileSync('src/new.json', '1'); process.exit(3);",
  };
  refuses(workspace, { before }, /sync-profile-optional\.mjs failed/);
});

test('files that do not fit together are not published', (t) => {
  const workspace = fixture(t);
  const scope = (rules) =>
    fs.writeFileSync(workspace.at('scripts/udb-discovery-scope.json'), JSON.stringify(rules));
  const change = (name, value) => ({ write: { ...good(), [name]: value } });
  const entry = { id: 'Smfoo', csrs: { foocsr: {} } };
  scope({});
  for (const [options, reason] of [
    [change('isa-params', '{"params": '), /isa-params\.json/],
    [change('isa-params', ''), /isa-params\.json/],
    [change('riscv_extensions', { s_trap: [entry, entry] }), /Smfoo is in the catalogue twice/],
    [change('isa-dependency-graph', { nodes: {} }), /Smfoo is not in the dependency graph/],
    [
      change('isa-dependency-graph', { nodes: { Smfoo: { requires: [{ ext: 'Sm' }] } } }),
      /Smfoo requires Sm, which is not in the dependency graph/,
    ],
  ]) {
    refuses(workspace, options, reason);
  }
  scope({ Smbar: { category: 's_trap' } });
  refuses(workspace, {}, /Smbar is approved, but not in the catalogue/);
  scope({ Smfoo: { category: 's_trap', csrs: ['foocsr', 'barcsr'] } });
  refuses(workspace, {}, /Smfoo has no CSR barcsr/);
  scope({ Smfoo: { removed: 'withdrawn' } });
  refuses(workspace, {}, /Smfoo was removed or renamed, but is still in the catalogue/);
});

test('an edit made in src/ during the run is not overwritten', (t) => {
  const workspace = fixture(t);
  const file = workspace.at('src/isa-params.json');
  const edit = `fs.writeFileSync(${JSON.stringify(file)}, '"edited"');`;
  const { status, stderr } = workspace.sync({ before: { 'sync-profile-optional.mjs': edit } });
  assert.notEqual(status, 0);
  assert.match(stderr, /isa-params\.json changed while the syncs ran/);
  const data = workspace.data();
  assert.equal(data['isa-params.json'], '"edited"');
  assert.equal(data['riscv_extensions.json'], '"old"');
});

test('a run killed while it published is undone by the next run', (t) => {
  const workspace = fixture(t);
  const old = workspace.data();
  // What such a run leaves: one file replaced, one created, and the old ones aside.
  const state = workspace.at('.cache/udb-sync');
  fs.mkdirSync(path.join(state, 'old'), { recursive: true });
  for (const [name, text] of Object.entries(old)) {
    fs.writeFileSync(path.join(state, 'old', name), text);
  }
  fs.writeFileSync(path.join(state, 'pid'), '999999999');
  fs.writeFileSync(path.join(state, 'publishing'), 'riscv_extensions.json\ncreated.json\n');
  fs.writeFileSync(workspace.at('src/riscv_extensions.json'), '"half"');
  fs.writeFileSync(workspace.at('src/created.json'), '"half"');

  const { status, stderr } = workspace.sync({
    before: { 'sync_udb_extensions.cjs': 'process.exit(1);' },
  });
  assert.equal(status, 1);
  assert.match(stderr, /undid a sync that was interrupted/);
  assert.deepEqual(workspace.data(), old);
});

test('two syncs do not run at once', (t) => {
  const workspace = fixture(t);
  const state = workspace.at('.cache/udb-sync');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'pid'), String(process.pid));
  const before = workspace.data();
  const { status, stderr } = workspace.sync();
  assert.equal(status, 1);
  assert.match(stderr, /another sync is running/);
  assert.deepEqual(workspace.data(), before);
  assert.ok(fs.existsSync(path.join(state, 'pid')), "the other sync's files are its own");
});
