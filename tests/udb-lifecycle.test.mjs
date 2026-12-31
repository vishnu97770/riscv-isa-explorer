/**
 * What every later sync checks about an approved extension: that UDB still has it,
 * that it is still usable and complete, and that removing or renaming it was approved.
 * tests/udb-discovery.test.mjs covers the first import. Every extension is made up.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import discovery from '../scripts/udb-discovery.cjs';

const root = path.resolve(import.meta.dirname, '..');
const url = 'https://example.com/spec.pdf';
const ext = (name, over = {}) => ({
  kind: 'extension',
  name,
  type: 'privileged',
  long_name: `${name} long name`,
  versions: [{ version: '1.0.0', state: 'ratified', ratification_date: '2026-01', url }],
  ...over,
});
const csr = (name, owner, address = 0x7c0) => ({
  name,
  long_name: `${name} CSR`,
  address,
  priv_mode: 'M',
  length: 32,
  definedBy: { extension: { name: owner } },
  fields: { BAR: { location: '3-0', type: 'RW', reset_value: 0 } },
});
const DATA = ['riscv_extensions', 'isa-dependency-graph', 'isa-params'];
const SCOPE = {
  Smfoo: { category: 's_trap', csrs: ['foocsr'] },
  Smnone: { category: 's_trap', csrs: [] },
};

/** A made-up UDB and Explorer, with the real scripts. */
function fixture(t, scope = SCOPE) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'udb-lifecycle-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, contents) => {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof contents === 'string' ? contents : JSON.stringify(contents));
  };
  const udbPath = (name) => path.join(dir, 'udb/spec/std/isa', name);
  const workspace = {
    udb: (name, doc) => write(path.relative(dir, udbPath(name)), YAML.stringify(doc)),
    breakUdb: (name) => fs.writeFileSync(udbPath(name), 'name: [unclosed\n'),
    dropUdb: (name) => fs.rmSync(udbPath(name)),
    scope: (rules) => write('scripts/udb-discovery-scope.json', rules),
    data: () =>
      DATA.map((name) => path.join(dir, 'src', `${name}.json`)).map((file) =>
        fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null,
      ),
    catalogue: () => JSON.parse(fs.readFileSync(path.join(dir, 'src/riscv_extensions.json'))),
    entry(id) {
      return this.catalogue().s_trap.find((e) => e.id === id);
    },
    edit(id, fields) {
      const catalogue = this.catalogue();
      Object.assign(
        catalogue.s_trap.find((e) => e.id === id),
        fields,
      );
      write('src/riscv_extensions.json', `${JSON.stringify(catalogue, null, 2)}\n`);
    },
    /** The three syncs these files come from, stopping at the first that fails. */
    sync() {
      let output = '';
      for (const args of [
        [path.join(root, 'scripts/sync_udb_extensions.cjs'), 'udb', '--revision=test'],
        ['scripts/seed-dependency-graph.mjs', '--udb', 'udb'],
        [path.join(root, 'scripts/sync_udb_params.mjs'), 'udb'],
      ]) {
        const run = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' });
        output += run.stdout + run.stderr;
        if (run.status) return { status: run.status, output };
      }
      return { status: 0, output };
    },
    syncs() {
      const { status, output } = this.sync();
      assert.equal(status, 0, output);
      return output;
    },
    stops(reason) {
      const before = this.data();
      const { status, output } = this.sync();
      assert.equal(status, 1, output);
      assert.match(output, reason);
      assert.deepEqual(this.data(), before, 'a failed sync changed a data file');
    },
  };
  workspace.udb('ext/Smold.yaml', ext('Smold'));
  workspace.udb('ext/Smfoo.yaml', ext('Smfoo', { requirements: { extension: { name: 'Smold' } } }));
  workspace.udb('ext/Smnone.yaml', ext('Smnone'));
  workspace.udb('csr/foocsr.yaml', csr('foocsr', 'Smfoo'));
  workspace.udb('param/FOO.yaml', {
    name: 'FOO',
    description: 'Foo.',
    schema: { type: 'integer' },
    definedBy: { extension: { name: 'Smfoo' } },
  });
  const old = { id: 'Smold', name: 'Smold', tags: [], desc: 'Curated', use: '', url };
  write('src/riscv_extensions.json', {
    s_trap: [
      { ...old, version: '1.0.0', state: 'ratified', ratification_date: '2026-01' },
      // Written by hand: UDB has never had it, and nobody approved it.
      { ...old, id: 'Smhand', name: 'Smhand', long_name: 'By hand' },
    ],
  });
  workspace.scope(scope);
  for (const name of [
    'seed-dependency-graph.mjs',
    'udb-source-links.cjs',
    'kernel-git.mjs',
    'upstream-history-lib.mjs',
  ]) {
    write(`scripts/${name}`, fs.readFileSync(path.join(root, 'scripts', name), 'utf8'));
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  return workspace;
}
/** The same, after a first sync. */
function imported(t, scope) {
  const workspace = fixture(t, scope);
  workspace.syncs();
  assert.ok(workspace.entry('Smfoo').csrs.foocsr);
  assert.ok(workspace.entry('Smnone'));
  return workspace;
}

test('later syncs of a complete extension change no byte and keep curated text', (t) => {
  const workspace = imported(t);
  workspace.edit('Smfoo', { desc: 'Better words.', use: 'A use', url: 'https://example.com/b' });
  const before = workspace.data();
  assert.doesNotMatch(workspace.syncs(), /Check by hand/);
  workspace.syncs();
  assert.deepEqual(workspace.data(), before);
});

test('an approved extension that disappears from UDB after its import stops the sync', (t) => {
  const workspace = imported(t);
  workspace.dropUdb('ext/Smfoo.yaml');
  workspace.stops(/ERROR: Smfoo: not in this UDB checkout/);
});

test('an extension nobody approved may still be missing from UDB', (t) => {
  const workspace = imported(t);
  assert.ok(workspace.entry('Smhand'));
  workspace.dropUdb('ext/Smold.yaml');
  workspace.udb('ext/Smfoo.yaml', ext('Smfoo'));
  workspace.syncs();
  assert.ok(workspace.entry('Smold'));
});

test('an approved extension whose definition breaks after its import stops the sync', (t) => {
  const broken = {
    'has kind "csr"': ext('Smfoo', { kind: 'csr' }),
    'has no long_name': ext('Smfoo', { long_name: undefined }),
    'has no usable versions list': ext('Smfoo', { versions: [] }),
    'names itself "Smbar"': ext('Smbar'),
    'unsupported state "ratifed"': ext('Smfoo', {
      versions: [{ version: '1.0.0', state: 'ratifed', url }],
    }),
    'it is frozen, and the approved list does not set allowDraft': ext('Smfoo', {
      versions: [{ version: '1.0.0', state: 'frozen', url }],
    }),
  };
  const workspace = imported(t);
  for (const [reason, doc] of Object.entries(broken)) {
    workspace.udb('ext/Smfoo.yaml', doc);
    workspace.stops(new RegExp(`ERROR: .*${reason}`));
  }
  workspace.breakUdb('ext/Smfoo.yaml');
  workspace.stops(/ERROR: Smfoo\.yaml could not be parsed/);
});

test('an approved extension that gains a requirement UDB lacks stops the sync', (t) => {
  const workspace = imported(t);
  const requirements = { extension: { anyOf: [{ name: 'Smold' }, { name: 'Smgone' }] } };
  workspace.udb('ext/Smfoo.yaml', ext('Smfoo', { requirements }));
  workspace.stops(/ERROR: Smfoo requires Smgone, which this UDB checkout does not have/);
});

test('an approved extension that loses a CSR stops the sync', (t) => {
  const lose = {
    dropUdb: (w) => w.dropUdb('csr/foocsr.yaml'),
    breakUdb: (w) => w.breakUdb('csr/foocsr.yaml'),
    'another owner': (w) => w.udb('csr/foocsr.yaml', csr('foocsr', 'Smold')),
  };
  for (const [name, change] of Object.entries(lose)) {
    const workspace = imported(t);
    workspace.udb('csr/other.yaml', csr('other', 'Smold', 0x7c1));
    change(workspace);
    workspace.stops(/ERROR: Smfoo: UDB gives it no CSR foocsr/, name);
  }
});

test('a CSR UDB no longer has is noticed when the approved list names no CSRs', (t) => {
  const workspace = imported(t, { Smfoo: { category: 's_trap' }, Smnone: SCOPE.Smnone });
  workspace.udb('csr/other.yaml', csr('other', 'Smold', 0x7c1));
  workspace.dropUdb('csr/foocsr.yaml');
  workspace.stops(/ERROR: Smfoo: UDB gives it no CSR foocsr, which the catalogue has/);
});

test('a first import without the CSRs the approved list names stops the sync', (t) => {
  const workspace = fixture(t);
  workspace.udb('csr/other.yaml', csr('other', 'Smold', 0x7c1));
  workspace.dropUdb('csr/foocsr.yaml');
  workspace.stops(/ERROR: Smfoo: UDB gives it no CSR foocsr, which the approved list expects/);
});

test('an extension approved as having no CSRs is complete, and a new CSR is pointed out', (t) => {
  const workspace = imported(t);
  assert.equal(workspace.entry('Smnone').csrs, undefined);
  workspace.udb('csr/newcsr.yaml', csr('newcsr', 'Smnone', 0x7c2));
  assert.match(workspace.syncs(), /Smnone: CSR newcsr is not in the approved list/);
  assert.ok(workspace.entry('Smnone').csrs.newcsr);
});

test('an approved removal takes the extension out, once, and leaves the rest', (t) => {
  const workspace = imported(t);
  const rest = () => workspace.catalogue().s_trap.filter((e) => e.id !== 'Smfoo');
  const before = rest();
  workspace.scope({ ...SCOPE, Smfoo: { removed: 'withdrawn by its task group' } });
  workspace.stops(/ERROR: Smfoo: approved for removal, but this UDB checkout still has it/);

  workspace.dropUdb('ext/Smfoo.yaml');
  workspace.dropUdb('param/FOO.yaml');
  workspace.dropUdb('csr/foocsr.yaml');
  workspace.udb('csr/other.yaml', csr('other', 'Smnowhere', 0x7c1));
  assert.match(workspace.syncs(), /removed Smfoo: withdrawn by its task group/);
  assert.deepEqual(rest(), before);
  const after = workspace.data();
  assert.doesNotMatch(after.join(), /Smfoo/);
  assert.doesNotMatch(workspace.syncs(), /removed Smfoo/);
  assert.deepEqual(workspace.data(), after);
});

test('an extension that another one still requires cannot be removed', (t) => {
  const workspace = imported(t);
  workspace.scope({ ...SCOPE, Smold: { removed: 'withdrawn' } });
  workspace.dropUdb('ext/Smold.yaml');
  const before = workspace.data();
  const { status, output } = workspace.sync();
  assert.equal(status, 1);
  assert.match(output, /ERROR: Smfoo requires Smold, which this UDB checkout does not have/);
  // The catalogue is written before the seeder runs; run-syncs.sh puts it back.
  assert.deepEqual(workspace.data().slice(1), before.slice(1));
});

test('an unapproved extension that requires a removed or renamed one stops the sync', (t) => {
  for (const scope of [
    { Smold: { removed: 'withdrawn' } },
    { Smnew: { category: 's_trap', csrs: [], renamedFrom: 'Smold' } },
  ]) {
    const workspace = imported(t);
    workspace.scope(scope);
    workspace.dropUdb('ext/Smold.yaml');
    workspace.udb('ext/Smnew.yaml', ext('Smnew'));
    const [, graph] = workspace.data();
    const { status, output } = workspace.sync();
    assert.equal(status, 1, output);
    assert.match(output, /ERROR: Smfoo requires Smold, which the approved list (removes|renames)/);
    assert.equal(workspace.data()[1], graph);
  }
});

test('an approved rename keeps the entry, its place and its curated text', (t) => {
  const workspace = imported(t);
  workspace.edit('Smfoo', { desc: 'Better words.', use: 'A use' });
  const place = workspace.catalogue().s_trap.findIndex((e) => e.id === 'Smfoo');
  const { Smnone } = SCOPE;
  const Smbar = { ...SCOPE.Smfoo, renamedFrom: 'Smfoo' };
  workspace.scope({ Smbar, Smnone });
  workspace.stops(/ERROR: Smbar: not in this UDB checkout/);
  workspace.udb('ext/Smbar.yaml', ext('Smbar', { requirements: { extension: { name: 'Smold' } } }));
  workspace.udb('csr/foocsr.yaml', csr('foocsr', 'Smbar'));
  workspace.stops(/ERROR: Smbar: renamed from Smfoo, which this UDB checkout still has/);

  workspace.dropUdb('ext/Smfoo.yaml');
  workspace.dropUdb('param/FOO.yaml');
  assert.match(workspace.syncs(), /renamed Smfoo to Smbar/);
  const entries = workspace.catalogue().s_trap;
  const entry = entries[place];
  assert.deepEqual(
    [entry.id, entry.name, entry.long_name, entry.desc, entry.use, Object.keys(entry.csrs)],
    ['Smbar', 'Smbar', 'Smbar long name', 'Better words.', 'A use', ['foocsr']],
  );
  const after = workspace.data();
  assert.doesNotMatch(after.join(), /Smfoo/);
  assert.doesNotMatch(workspace.syncs(), /renamed/);
  assert.deepEqual(workspace.data(), after);
});

test('a rename that was not approved stops the sync', (t) => {
  const workspace = imported(t);
  workspace.dropUdb('ext/Smfoo.yaml');
  workspace.udb('ext/Smbar.yaml', ext('Smbar'));
  workspace.stops(/ERROR: Smfoo: not in this UDB checkout/);
});

test('a rule that contradicts itself or the catalogue is an error', () => {
  const plan = (scope) =>
    discovery.planDiscovery({
      files: [{ file: 'Smfoo.yaml', doc: ext('Smfoo') }],
      scope,
      catalogue: {
        s_trap: [
          { id: 'Smfoo', url },
          { id: 'Smbar', url },
        ],
        z_integer: [],
      },
    });
  const rule = (over) => ({ Smfoo: { category: 's_trap', ...over } });
  assert.deepEqual(plan(rule()).errors, []);
  for (const [scope, reason] of [
    [rule({ allowdraft: true }), /Smfoo: unknown key "allowdraft"/],
    [rule({ csrs: 'foocsr' }), /Smfoo: csrs must be a list of names/],
    [rule({ removed: 'gone' }), /Smfoo: removed cannot be combined with category/],
    [{ Smfoo: { removed: '' } }, /Smfoo: removed must give the reason/],
    [rule({ renamedFrom: 'smfoo' }), /Smfoo: renamedFrom must be another extension/],
    [
      { ...rule({ renamedFrom: 'Smbar' }), Smbar: { category: 's_trap' } },
      /Smfoo: renamedFrom Smbar, which has its own rule/,
    ],
    [rule({ category: 'z_integer' }), /Smfoo: the catalogue has it in s_trap, not z_integer/],
    [rule({ renamedFrom: 'Smbar' }), /Smfoo: the catalogue has both it and Smbar/],
  ]) {
    assert.match(plan(scope).errors.join('\n'), reason);
  }
});

test('the approved list names every extension only the UDB fork has, and its CSRs', () => {
  const json = (name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
  const scope = json('scripts/udb-discovery-scope.json');
  const graph = json('src/isa-dependency-graph.json');
  const entries = Object.values(json('src/riscv_extensions.json')).filter(Array.isArray).flat();
  const fromFork = Object.entries(graph.nodes)
    .filter(([, node]) => /"udb-fork"/.test(JSON.stringify(node)))
    .map(([id]) => id);
  for (const id of ['Smsd', 'Smsdia', 'Smgeien', 'Smijt']) {
    assert.ok(fromFork.includes(id), id);
    const { csrs = {} } = entries.find((e) => e.id === id);
    assert.deepEqual(scope[id].csrs, Object.keys(csrs).sort(), id);
  }
});
