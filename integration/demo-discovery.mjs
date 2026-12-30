/**
 * Show the UDB discovery pipeline on a real extension: Ssqosid, which is ratified
 * and in official UDB. See docs/udb-discovery-demo.md.
 *
 *   node integration/demo-discovery.mjs <riscv-unified-db>
 *
 * <riscv-unified-db> is a checkout that has UDB_FORK_COMMIT (versions.env). Everything
 * runs on copies in a temporary directory. Exits 1 if a result is not the expected one.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitEnv } from '../scripts/kernel-git.mjs';

const ID = 'Ssqosid';
const DATA = [
  'riscv_extensions',
  'isa-dependency-graph',
  'isa-params',
  'instruction-metadata',
  'profile-optional',
];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const udbSource = process.argv[2] && path.resolve(process.argv[2]);
if (!udbSource) {
  console.error('usage: node integration/demo-discovery.mjs <riscv-unified-db>');
  process.exit(2);
}
const work = fs.mkdtempSync(path.join(tmpdir(), 'demo-discovery-'));
process.on('exit', () => fs.rmSync(work, { recursive: true, force: true }));

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: gitEnv() });
  if (result.error) throw result.error;
  return result;
}
function git(udb, ...args) {
  const { status, stdout, stderr } = run('git', ['-C', udb, ...args]);
  assert.equal(status, 0, stderr);
  return stdout.trim();
}
const readData = (dir, name) =>
  JSON.parse(fs.readFileSync(path.join(dir, 'src', `${name}.json`), 'utf8'));
const writeData = (dir, name, data) =>
  fs.writeFileSync(path.join(dir, 'src', `${name}.json`), `${JSON.stringify(data, null, 2)}\n`);
const hashes = (dir) =>
  DATA.map((name) =>
    createHash('sha256')
      .update(fs.readFileSync(path.join(dir, 'src', `${name}.json`)))
      .digest('hex')
      .slice(0, 12),
  );
const mentions = (param) => JSON.stringify(param.definedBy ?? '').includes(`"${ID}"`);

/** What the data files say about the extension. */
function state(dir) {
  const entry = Object.values(readData(dir, 'riscv_extensions'))
    .filter(Array.isArray)
    .flat()
    .find((e) => e.id === ID);
  const params = readData(dir, 'isa-params').params;
  return {
    entry,
    node: readData(dir, 'isa-dependency-graph').nodes[ID],
    params: Object.fromEntries(Object.entries(params).filter(([, param]) => mentions(param))),
  };
}
function show(label, { entry, node, params }) {
  const csrs = Object.entries(entry?.csrs ?? {}).map(
    ([name, csr]) => `${name} ${csr.address} (${Object.keys(csr.fields).join(', ')})`,
  );
  console.log(`${label}:`);
  console.log(
    `  catalogue   ${entry ? `${entry.version} ${entry.state} ${entry.ratification_date}` : 'absent'}`,
  );
  console.log(`  CSRs        ${csrs.join('; ') || 'none'}`);
  console.log(
    `  requires    ${node ? node.requires.map((e) => e.ext).join(', ') : 'not in graph'}`,
  );
  console.log(`  parameters  ${Object.keys(params).join(', ') || 'none'}`);
}

/**
 * Copies of the Explorer, without the extension but with it approved, and of UDB.
 * `breakUdb` changes the UDB copy, which is then committed and pinned like a real one.
 */
function setup(name, breakUdb) {
  const dir = path.join(work, name);
  const udb = path.join(work, `${name}-udb`);
  fs.mkdirSync(dir);
  for (const item of ['integration', 'scripts', 'src', 'package.json']) {
    fs.cpSync(path.join(root, item), path.join(dir, item), { recursive: true });
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction');

  const catalogue = readData(dir, 'riscv_extensions');
  const has = (entries) => Array.isArray(entries) && entries.some((e) => e.id === ID);
  const category = Object.keys(catalogue).find((key) => has(catalogue[key]));
  catalogue[category] = catalogue[category].filter((e) => e.id !== ID);
  writeData(dir, 'riscv_extensions', catalogue);
  const graph = readData(dir, 'isa-dependency-graph');
  delete graph.nodes[ID];
  writeData(dir, 'isa-dependency-graph', graph);
  const params = readData(dir, 'isa-params');
  for (const [key, param] of Object.entries(params.params)) {
    if (mentions(param)) delete params.params[key];
  }
  writeData(dir, 'isa-params', params);
  fs.writeFileSync(
    path.join(dir, 'scripts', 'udb-discovery-scope.json'),
    `${JSON.stringify({ [ID]: { category } }, null, 2)}\n`,
  );

  const envFile = path.join(dir, 'integration', 'versions.env');
  const env = fs.readFileSync(envFile, 'utf8');
  const pin = env.match(/^UDB_FORK_COMMIT=(\w+)$/m)[1];
  const cloned = run('git', ['clone', '-q', '--shared', '--no-checkout', udbSource, udb]);
  assert.equal(cloned.status, 0, cloned.stderr);
  git(udb, 'checkout', '-q', '-B', 'main', pin);
  if (breakUdb) {
    breakUdb((file, edit) => {
      const target = path.join(udb, 'spec/std/isa', file);
      if (!edit) return fs.rmSync(target);
      const before = fs.readFileSync(target, 'utf8');
      const after = edit(before);
      assert.notEqual(after, before, `${file} was not changed`);
      return fs.writeFileSync(target, after);
    });
    const user = ['-c', 'user.name=demo', '-c', 'user.email=demo@example.com'];
    const commit = ['commit', '-q', '-a', '--no-verify', '--no-gpg-sign', '-m', name];
    git(udb, ...user, '-c', 'core.hooksPath=/dev/null', ...commit);
    fs.writeFileSync(envFile, env.replaceAll(pin, git(udb, 'rev-parse', 'HEAD')));
  }
  return { dir, sync: () => run('bash', ['integration/run-syncs.sh', '.', udb], dir) };
}

// ---- A complete import, twice ----
const committed = state(root);
const good = setup('good');
const before = state(good.dir);
assert.deepEqual([before.entry, before.node, before.params], [undefined, undefined, {}]);
show('Before', before);

const first = good.sync();
assert.equal(first.status, 0, first.stderr);
const after = state(good.dir);
show('After the first run', after);
for (const key of ['version', 'state', 'ratification_date', 'long_name', 'type', 'csrs']) {
  assert.deepEqual(after.entry[key], committed.entry[key], key);
}
assert.deepEqual(after.node, committed.node);
assert.deepEqual(after.params, committed.params);
console.log('  the same CSRs, dependencies and parameters as the committed data');

const once = hashes(good.dir);
const second = good.sync();
assert.equal(second.status, 0, second.stderr);
assert.deepEqual(hashes(good.dir), once);
console.log('After the second run: every byte the same');
DATA.forEach((name, i) => console.log(`  ${once[i]}  src/${name}.json`));

// ---- Imports that cannot be complete ----
const definition = `ext/${ID}.yaml`;
const unclosed = () => 'name: [unclosed\n';
const cases = [
  ['definition missing', (edit) => edit(definition), /ERROR: .*not in this UDB checkout/],
  ['definition unreadable', (edit) => edit(definition, unclosed), /ERROR: .*could not be parsed/],
  [
    'state misspelled',
    (edit) => edit(definition, (s) => s.replace('state: ratified', 'state: ratifed')),
    /ERROR: .*unsupported state "ratifed"/,
  ],
  [
    'no link',
    (edit) => edit(definition, (s) => s.replace(/^ +url: .*\n/m, '')),
    /ERROR: .*no https link/,
  ],
  [
    'unknown requirement',
    (edit) => edit(definition, (s) => s.replace('name: S,', 'name: Znotreal,')),
    /ERROR: .*requires Znotreal/,
  ],
  [
    'CSR unreadable',
    (edit) => edit(`csr/${ID}/srmcfg.yaml`, unclosed),
    /ERROR: could not read a CSR from .*srmcfg\.yaml/,
  ],
  ['parameter unreadable', (edit) => edit('param/MCID_WIDTH.yaml', unclosed), /.*MCID_WIDTH.*/],
  [
    'no ratification date',
    (edit) => edit(definition, (s) => s.replace(/^ +ratification_date: .*\n/m, '')),
    /.*no ratification date/,
    0,
  ],
  ['CSR file missing', (edit) => edit(`csr/${ID}/srmcfg.yaml`), /.*no CSRs found/, 0],
];
console.log('\nIncomplete imports:');
for (const [name, breakUdb, message, expected = 1] of cases) {
  const { dir, sync } = setup(name.replaceAll(' ', '-'), breakUdb);
  const untouched = hashes(dir);
  const { status, stdout, stderr } = sync();
  assert.equal(status, expected, `${name}: exit ${status}\n${stdout}${stderr}`);
  const said = (expected ? stderr : stdout).match(message);
  assert.ok(said, `${name}: ${message} not in\n${stdout}${stderr}`);
  if (expected) assert.deepEqual(hashes(dir), untouched, `${name}: data files changed`);
  console.log(`  ${name}: exit ${status}, ${expected ? 'nothing written' : 'imported'}`);
  console.log(`    ${said[0].trim()}`);
}
console.log('\nEvery result is as expected.');
