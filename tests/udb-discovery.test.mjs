/**
 * Importing UDB extensions the catalogue lacks: scripts/udb-discovery.cjs
 * decides, scripts/sync_udb_extensions.cjs applies. Every extension here is
 * made up, so no test depends on what UDB or the catalogue holds today.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import discovery from '../scripts/udb-discovery.cjs';
import { gitEnv } from '../scripts/kernel-git.mjs';

const { planDiscovery, uncataloguedFiles } = discovery;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ext = (name, over = {}) => ({
  kind: 'extension',
  name,
  type: 'unprivileged',
  long_name: `${name} long name`,
  description: 'Longer prose.',
  versions: [
    {
      version: '1.0.0',
      state: 'ratified',
      ratification_date: '2026-01',
      url: 'https://example.com/spec.pdf',
    },
  ],
  ...over,
});
const inState = (state) =>
  ext('Zfoo', { versions: [{ version: '0.5.0', state, url: 'https://example.com/spec.pdf' }] });
const file = (doc, name = `${doc.name}.yaml`) => ({ file: name, doc });
const plan = (over = {}) =>
  planDiscovery({
    files: [file(ext('Zfoo'))],
    scope: { Zfoo: { category: 'z_integer' } },
    catalogue: { z_integer: [{ id: 'Zold' }], z_vector: [] },
    ...over,
  });
const nothingAdded = (result) => assert.deepEqual(result.additions, []);

test('a listed, ratified extension is added to its category with UDB metadata', () => {
  const result = plan();
  assert.deepEqual(result.additions, [
    {
      category: 'z_integer',
      entry: {
        id: 'Zfoo',
        name: 'Zfoo',
        short: 'Zfoo long name',
        tags: [],
        desc: 'Zfoo long name',
        use: '',
        url: 'https://example.com/spec.pdf',
        instructions: {},
        long_name: 'Zfoo long name',
        type: 'unprivileged',
      },
    },
  ]);
  assert.deepEqual([result.refused, result.unlisted, result.errors], [[], [], []]);
});

test('an extension that is not listed is reported with its state, not added', () => {
  const result = plan({ scope: {} });
  nothingAdded(result);
  assert.deepEqual(result.unlisted, [{ id: 'Zfoo', state: 'ratified', version: '1.0.0' }]);
});

test('every draft state needs allowDraft: true', () => {
  for (const state of ['development', 'frozen', 'public-review', 'ratification-ready']) {
    const files = [file(inState(state))];
    for (const allowDraft of [undefined, false, 'true']) {
      const result = plan({ files, scope: { Zfoo: { category: 'z_integer', allowDraft } } });
      nothingAdded(result);
      assert.match(result.refused[0].reason, new RegExp(`${state}.*allowDraft`));
    }
    const allowed = plan({ files, scope: { Zfoo: { category: 'z_integer', allowDraft: true } } });
    assert.equal(allowed.additions.length, 1, state);
  }
});

test('a state the explorer does not support is refused even with allowDraft', () => {
  for (const state of ['nonstandard-released', 'surprise']) {
    const result = plan({
      files: [file(inState(state))],
      scope: { Zfoo: { category: 'z_integer', allowDraft: true } },
    });
    nothingAdded(result);
    assert.match(result.refused[0].reason, new RegExp(`unsupported state "${state}"`));
  }
});

test('an older ratified version makes an extension ratified while a newer draft exists', () => {
  const doc = ext('Zfoo');
  doc.versions.push({ version: '2.0.0', state: 'development' });
  assert.equal(plan({ files: [file(doc)] }).additions.length, 1);
});

test('an extension the ISA manual lists at another status is refused', () => {
  const manualStatus = { volumes: { u: { ratified: [{ id: 'Zfoo', version: '1.0' }] } } };
  assert.equal(plan({ manualStatus }).additions.length, 1, 'agreeing is fine');
  const result = plan({
    manualStatus,
    files: [file(inState('frozen'))],
    scope: { Zfoo: { category: 'z_integer', allowDraft: true } },
  });
  nothingAdded(result);
  assert.match(result.refused[0].reason, /the manual lists it ratified at 1\.0/);
});

test('an id already in the catalogue is left alone, in any letter case', () => {
  const catalogue = { z_integer: [{ id: 'ZFOO', desc: 'curated' }] };
  const before = structuredClone(catalogue);
  const result = plan({ catalogue });
  nothingAdded(result);
  assert.deepEqual([result.refused, result.errors], [[], []]);
  assert.deepEqual(catalogue, before);
});

test('aliases and names with no specification are refused, and not reported when unlisted', () => {
  const excluded = { Zfoo: 'no specification defines it' };
  const result = plan({ excluded });
  nothingAdded(result);
  assert.match(result.refused[0].reason, /no specification defines it/);
  assert.deepEqual(plan({ excluded, scope: {} }).unlisted, []);
});

test('a name that differs from its filename is refused', () => {
  const result = plan({ files: [file(ext('Zbar'), 'Zfoo.yaml')] });
  nothingAdded(result);
  assert.match(result.refused[0].reason, /Zfoo\.yaml.*names itself "Zbar"/);
});

test('two files claiming one name, in any letter case, are both refused', () => {
  const second = [file(ext('Zfoo'), 'Zother.yaml'), file(ext('ZFOO'))];
  for (const extra of second) {
    const result = plan({ files: [file(ext('Zfoo')), extra] });
    nothingAdded(result);
    assert.match(result.refused[0].reason, /more than one file/);
  }
});

test('a broken file that is not listed is a warning, and the others still import', () => {
  const broken = { file: 'Zbad.yaml', error: 'bad indentation' };
  const result = plan({ files: [broken, { file: 'Znull.yaml', doc: null }, file(ext('Zfoo'))] });
  assert.equal(result.additions.length, 1);
  assert.deepEqual(result.errors, []);
  assert.match(result.warnings.join('\n'), /Zbad\.yaml.*bad indentation/);
  assert.match(result.warnings.join('\n'), /Znull\.yaml/);
});

test('a broken file that is listed is an error', () => {
  const cases = [
    [{ file: 'Zfoo.yaml', error: 'bad indentation' }, /bad indentation/],
    [{ file: 'Zfoo.yaml', doc: null }, /not a mapping/],
    [file(ext('Zfoo', { kind: 'csr' })), /kind/],
    [file(ext('Zfoo', { long_name: ' ' })), /long_name/],
    [file(ext('Zfoo', { type: 'other' })), /type/],
    [file(ext('Zfoo', { versions: [] })), /versions/],
    [file(ext('Zfoo', { versions: [null] })), /versions/],
    [file(ext('Zfoo', { versions: [{ version: 'one', state: 'ratified' }] })), /version "one"/],
  ];
  for (const [bad, reason] of cases) {
    const result = plan({ files: [bad] });
    nothingAdded(result);
    assert.equal(result.errors.length, 1, String(reason));
    assert.match(result.errors[0], reason);
  }
});

test('a bad approved list is an error', () => {
  const cases = [
    [[], /must be an object/],
    [{ Zfoo: 'z_integer' }, /Zfoo.*must be an object/],
    [{ Zfoo: {} }, /Zfoo.*category/],
    [{ Zfoo: { category: 'nope' } }, /Zfoo.*"nope"/],
    [{ Zfoo: { category: 'constructor' } }, /Zfoo.*"constructor"/],
    [{ Zfoo: { category: 'z_integer' }, ZFOO: { category: 'z_vector' } }, /listed twice/],
  ];
  for (const [scope, reason] of cases) {
    const result = plan({ scope });
    nothingAdded(result);
    assert.match(result.errors.join('\n'), reason);
  }
});

test('a listed extension UDB does not carry is refused, not an error', () => {
  const result = plan({ files: [] });
  assert.deepEqual(result.errors, []);
  assert.match(result.refused[0].reason, /not in this UDB checkout/);
});

test('the link comes from UDB unless the approved list gives one, and must be https', () => {
  const url = 'https://example.org/curated';
  const listed = plan({ scope: { Zfoo: { category: 'z_integer', url } } });
  assert.equal(listed.additions[0].entry.url, url);
  for (const bad of [undefined, 'http://example.com/']) {
    const doc = ext('Zfoo');
    doc.versions[0].url = bad;
    const result = plan({ files: [file(doc)] });
    nothingAdded(result);
    assert.match(result.refused[0].reason, /https/);
  }
});

test('the plan does not depend on the order files or the list come in', () => {
  const files = ['Zc', 'Za', 'Zb'].map((n) => file(ext(n)));
  const at = { category: 'z_integer' };
  const forward = plan({ files, scope: { Zc: at, Za: at, Zb: at } });
  const reverse = plan({ files: files.toReversed(), scope: { Zb: at, Za: at, Zc: at } });
  assert.deepEqual(forward, reverse);
  assert.deepEqual(
    forward.additions.map((a) => a.entry.id),
    ['Za', 'Zb', 'Zc'],
  );
});

test('only YAML files whose name is not a catalogue id need reading', () => {
  const catalogue = { z_integer: [{ id: 'Zold' }] };
  assert.deepEqual(uncataloguedFiles(['zold.yaml', 'Zb.yaml', 'README.md', 'Za.yaml'], catalogue), [
    'Za.yaml',
    'Zb.yaml',
  ]);
});

/*
 * End to end: a made-up UDB and catalogue in a temporary directory, and the
 * real scripts. The graph seeder writes beside itself, so it runs from a copy.
 */
const CURATED = {
  id: 'Zold',
  name: 'Zold',
  tags: [],
  desc: 'Curated words UDB does not have.',
  use: 'Curated use',
  url: 'https://example.com/zold',
  instructions: {},
  version: '1.0.0',
  state: 'ratified',
  ratification_date: '2020-01',
};
const SCOPE = {
  Zfoo: { category: 'z_integer' },
  Smfoo: { category: 's_trap', allowDraft: true },
};

function fixture(t, { scope = SCOPE, udbFiles = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'udb-discovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, contents) => {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  };
  const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');

  const udb = {
    'ext/Zold.yaml': ext('Zold', {
      versions: [{ version: '1.0.0', state: 'ratified', ratification_date: '2020-01' }],
    }),
    'ext/Zfoo.yaml': ext('Zfoo', { requirements: { extension: { name: 'Zold' } } }),
    'ext/Smfoo.yaml': { ...inState('frozen'), name: 'Smfoo', type: 'privileged' },
    'ext/Zsecret.yaml': { ...inState('development'), name: 'Zsecret' },
    'csr/foocsr.yaml': {
      name: 'foocsr',
      long_name: 'Foo CSR',
      address: 0x800,
      priv_mode: 'U',
      length: 32,
      definedBy: { extension: { name: 'Zfoo' } },
      fields: { BAR: { location: '3-0', type: 'RW', reset_value: 0 } },
    },
    'param/FOO_WIDTH.yaml': {
      name: 'FOO_WIDTH',
      description: 'Width.',
      schema: { type: 'integer' },
      definedBy: { extension: { name: 'Zfoo' } },
    },
    ...udbFiles,
  };
  for (const [name, doc] of Object.entries(udb)) {
    write(`udb/spec/std/isa/${name}`, typeof doc === 'string' ? doc : YAML.stringify(doc));
  }
  write(
    'src/riscv_extensions.json',
    `${JSON.stringify({ z_integer: [CURATED], s_trap: [] }, null, 2)}\n`,
  );
  write('scripts/udb-discovery-scope.json', JSON.stringify(scope));
  for (const name of [
    'seed-dependency-graph.mjs',
    'udb-source-links.cjs',
    'kernel-git.mjs',
    'upstream-history-lib.mjs',
  ]) {
    write(`scripts/${name}`, fs.readFileSync(path.join(root, 'scripts', name)));
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction');

  const node = (...args) => spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' });
  const inRepo = (script) => path.join(root, 'scripts', script);
  return {
    dir,
    read,
    sync: (...flags) => node(inRepo('sync_udb_extensions.cjs'), 'udb', '--revision=test', ...flags),
    seed: () => node('scripts/seed-dependency-graph.mjs', '--udb', 'udb'),
    syncAll() {
      const runs = [this.sync(), this.seed(), node(inRepo('sync_udb_params.mjs'), 'udb')];
      for (const run of runs) assert.equal(run.status, 0, run.stdout + run.stderr);
      return ['riscv_extensions', 'isa-dependency-graph', 'isa-params'].map((f) =>
        read(`src/${f}.json`),
      );
    },
  };
}

test('a new UDB extension reaches the catalogue, graph and parameters without a hand edit', (t) => {
  const [catalogue, graph, params] = fixture(t).syncAll().map(JSON.parse);

  assert.deepEqual(
    catalogue.z_integer.map((e) => e.id),
    ['Zold', 'Zfoo'],
  );
  const zfoo = catalogue.z_integer[1];
  assert.equal(zfoo.desc, 'Zfoo long name');
  assert.deepEqual(
    [zfoo.version, zfoo.state, zfoo.ratification_date],
    ['1.0.0', 'ratified', '2026-01'],
  );
  assert.equal(zfoo.csrs.foocsr.address, '0x800');
  assert.deepEqual(zfoo.csrs.foocsr.fields.BAR, { bits: '3-0', type: 'RW', reset: '0' });

  const [smfoo] = catalogue.s_trap;
  assert.deepEqual([smfoo.id, smfoo.version, smfoo.state], ['Smfoo', '0.5.0', 'frozen']);

  assert.deepEqual(
    graph.nodes.Zfoo.requires.map((e) => [e.ext, e.src]),
    [['Zold', 'udb']],
  );
  assert.ok(graph.nodes.Smfoo);
  assert.equal(params.params.FOO_WIDTH.definedBy.extension.name, 'Zfoo');
});

test('a second sync changes no byte, and curated entries are kept', (t) => {
  const workspace = fixture(t);
  const first = workspace.syncAll();
  assert.match(first[0], /"id": "Zfoo"/);
  assert.deepEqual(workspace.syncAll(), first);
  assert.deepEqual(JSON.parse(first[0]).z_integer[0], CURATED);
});

test('a description edited after the import survives the next sync', (t) => {
  const workspace = fixture(t);
  workspace.syncAll();
  const edited = JSON.parse(workspace.read('src/riscv_extensions.json'));
  edited.z_integer[1].desc = 'Better words.';
  const entry = path.join(workspace.dir, 'src', 'riscv_extensions.json');
  fs.writeFileSync(entry, `${JSON.stringify(edited, null, 2)}\n`);
  assert.equal(JSON.parse(workspace.syncAll()[0]).z_integer[1].desc, 'Better words.');
});

test('an extension that is not approved is named in the output and stays out', (t) => {
  const workspace = fixture(t);
  const { stdout } = workspace.sync();
  assert.match(stdout, /Zsecret \(development 0\.5\.0\)/);
  assert.doesNotMatch(workspace.read('src/riscv_extensions.json'), /Zsecret/);
});

test('--dry-run reports a new extension and writes nothing', (t) => {
  const workspace = fixture(t);
  const before = workspace.read('src/riscv_extensions.json');
  const { status, stdout } = workspace.sync('--dry-run');
  assert.equal(status, 0);
  assert.match(stdout, /added Zfoo to z_integer/);
  assert.equal(workspace.read('src/riscv_extensions.json'), before);
});

test('an approved extension with a broken file stops the sync before it writes', (t) => {
  const workspace = fixture(t, { udbFiles: { 'ext/Zfoo.yaml': 'name: [unclosed\n' } });
  const before = workspace.read('src/riscv_extensions.json');
  const { status, stderr } = workspace.sync();
  assert.equal(status, 1);
  assert.match(stderr, /Zfoo\.yaml could not be parsed/);
  assert.equal(workspace.read('src/riscv_extensions.json'), before);
});

/** Runs the extension sync, which must fail, say why, and leave the catalogue alone. */
function assertStops(workspace, reason) {
  const before = workspace.read('src/riscv_extensions.json');
  const { status, stderr } = workspace.sync();
  assert.equal(status, 1);
  assert.match(stderr, reason);
  assert.equal(workspace.read('src/riscv_extensions.json'), before);
}

test('an approved extension UDB does not have stops the sync before it writes', (t) => {
  const scope = { ...SCOPE, Zgone: { category: 'z_integer' } };
  assertStops(fixture(t, { scope }), /ERROR: Zgone: not in this UDB checkout/);
});

test('an approved extension in a misspelled state stops the sync before it writes', (t) => {
  const udbFiles = { 'ext/Zfoo.yaml': inState('ratifed') };
  assertStops(fixture(t, { udbFiles }), /ERROR: Zfoo: unsupported state "ratifed"/);
});

test('an approved extension without a link stops the sync before it writes', (t) => {
  const versions = [{ version: '1.0.0', state: 'ratified', ratification_date: '2026-01' }];
  const udbFiles = { 'ext/Zfoo.yaml': ext('Zfoo', { versions }) };
  assertStops(fixture(t, { udbFiles }), /ERROR: Zfoo: UDB gives no https link/);
});

test('an unreadable CSR file stops an import, since the CSR could be the new one', (t) => {
  for (const broken of ['name: [unclosed\n', 'long_name: No name\n']) {
    const udbFiles = { 'csr/foocsr.yaml': broken, 'csr/other.yaml': 'name: other\n' };
    assertStops(fixture(t, { udbFiles }), /ERROR: .*foocsr\.yaml/);
  }
});

test('an unreadable CSR file is still only a warning when nothing is imported', (t) => {
  const udbFiles = { 'csr/foocsr.yaml': 'name: [unclosed\n', 'csr/other.yaml': 'name: other\n' };
  const { status, stderr } = fixture(t, { scope: {}, udbFiles }).sync();
  assert.equal(status, 0);
  assert.match(stderr, /warning: could not parse .*foocsr\.yaml/);
});

test('a new extension that requires one UDB does not have stops the seeder', (t) => {
  const requirements = [
    { extension: { name: 'Zgone' } },
    { extension: { anyOf: [{ name: 'Zold' }, { name: 'Zgone' }] } },
  ];
  for (const requirement of requirements) {
    const udbFiles = { 'ext/Zfoo.yaml': ext('Zfoo', { requirements: requirement }) };
    const workspace = fixture(t, { udbFiles });
    assert.equal(workspace.sync().status, 0);
    const { status, stderr } = workspace.seed();
    assert.equal(status, 1);
    assert.match(stderr, /ERROR: Zfoo requires Zgone, which this UDB checkout does not have/);
    assert.equal(fs.existsSync(path.join(workspace.dir, 'src/isa-dependency-graph.json')), false);
  }
});

test('an extension in the graph that nobody approved does not stop the seeder', (t) => {
  // An approved one does: tests/udb-lifecycle.test.mjs.
  const workspace = fixture(t);
  workspace.syncAll();
  fs.writeFileSync(path.join(workspace.dir, 'scripts/udb-discovery-scope.json'), '{}');
  const zfoo = ext('Zfoo', { requirements: { extension: { name: 'Zgone' } } });
  const target = path.join(workspace.dir, 'udb/spec/std/isa/ext/Zfoo.yaml');
  fs.writeFileSync(target, YAML.stringify(zfoo));
  assert.equal(workspace.seed().status, 0);
});

test('what only a person can judge is listed, and does not stop the import', (t) => {
  const versions = [{ version: '1.0.0', state: 'ratified', url: 'https://example.com/spec.pdf' }];
  const udbFiles = { 'ext/Zfoo.yaml': ext('Zfoo', { versions }) };
  const { status, stdout } = fixture(t, { udbFiles }).sync();
  assert.equal(status, 0);
  assert.match(stdout, /Zfoo: ratified, but UDB gives no ratification date/);
  assert.match(stdout, /Smfoo: no CSRs found/);
  assert.doesNotMatch(stdout, /Zfoo: no CSRs|Smfoo: ratified/);
});

test('a complete import lists nothing to check', (t) => {
  const { stdout } = fixture(t, { scope: { Zfoo: SCOPE.Zfoo } }).sync();
  assert.match(stdout, /added Zfoo/);
  assert.doesNotMatch(stdout, /Check by hand/);
});

test('when one of the five syncs fails, run-syncs.sh puts every data file back', (t) => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'run-syncs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const sub of ['integration', 'scripts', 'src', 'udb']) fs.mkdirSync(path.join(dir, sub));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: path.join(dir, 'udb'),
      encoding: 'utf8',
      env: gitEnv(),
    }).trim();
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'udb');
  fs.writeFileSync(
    path.join(dir, 'integration/versions.env'),
    `UDB_COMMIT=${git('rev-parse', 'HEAD')}\nUDB_FORK_COMMIT=none\nEXPLORER_OFFICIAL_UDB_COMMIT=none\n`,
  );
  const script = path.join(dir, 'integration/run-syncs.sh');
  fs.copyFileSync(path.join(root, 'integration/run-syncs.sh'), script);
  const validator = 'integration/validate-staged.mjs';
  fs.copyFileSync(path.join(root, validator), path.join(dir, validator));

  const syncs = [
    ['sync_udb_extensions.cjs', 'riscv_extensions'],
    ['seed-dependency-graph.mjs', 'isa-dependency-graph'],
    ['sync_udb_params.mjs', 'isa-params'],
    ['sync_instruction_metadata.mjs', 'instruction-metadata'],
    ['sync-profile-optional.mjs', 'profile-optional'],
  ];
  const data = () => syncs.map(([, f]) => fs.readFileSync(path.join(dir, `src/${f}.json`), 'utf8'));
  const run = (failing) => {
    for (const [name, output] of syncs) {
      fs.writeFileSync(path.join(dir, `src/${output}.json`), '"old"');
      const write = `import('node:fs').then((fs) => {
        fs.writeFileSync('src/${output}.json', '"new"');
        process.exitCode = ${name === failing ? 1 : 0};
      });`;
      fs.writeFileSync(path.join(dir, 'scripts', name), write);
    }
    return spawnSync('bash', [script, dir, path.join(dir, 'udb')], { encoding: 'utf8' });
  };

  assert.equal(run(null).status, 0);
  assert.deepEqual(data(), Array(5).fill('"new"'));
  for (const [name] of syncs) {
    const { status, stderr } = run(name);
    assert.equal(status, 1, name);
    assert.match(stderr, /data files are as they were/, name);
    assert.deepEqual(data(), Array(5).fill('"old"'), name);
  }
});

test('an unapproved broken file does not stop the approved ones', (t) => {
  const workspace = fixture(t, { udbFiles: { 'ext/Zbad.yaml': 'name: [unclosed\n' } });
  const { status, stderr } = workspace.sync();
  assert.equal(status, 0);
  assert.match(stderr, /Zbad\.yaml could not be parsed/);
  assert.match(workspace.read('src/riscv_extensions.json'), /"id": "Zfoo"/);
});

test('the names the completeness check leaves out cannot be imported', (t) => {
  const workspace = fixture(t, {
    scope: { I: { category: 'z_integer' } },
    udbFiles: { 'ext/I.yaml': ext('I') },
  });
  const { stdout } = workspace.sync();
  assert.match(stdout, /I: .*RV32I/);
  assert.doesNotMatch(workspace.read('src/riscv_extensions.json'), /"id": "I"/);
});

test('the approved list in this repository is valid', () => {
  const json = (name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
  const { errors } = planDiscovery({
    files: [],
    scope: json('scripts/udb-discovery-scope.json'),
    catalogue: json('src/riscv_extensions.json'),
  });
  assert.deepEqual(errors, []);
});
