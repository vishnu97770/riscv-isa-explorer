/**
 * Import Smsd, Smsdia, Smgeien and Smijt into the official Explorer's data, from
 * nothing, with the general discovery pipeline. See docs/target-extensions-demo.md.
 *
 *   node integration/demo-target-extensions.mjs <riscv-unified-db> [<report folder>]
 *
 * <riscv-unified-db> is a checkout that has UDB_FORK_COMMIT (versions.env). The data is
 * the official Explorer's at EXPLORER_OFFICIAL_COMMIT; the scripts and the approved list
 * are this repository's. Everything runs on copies in a temporary directory. Exits 1 if
 * a result is not the expected one.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitEnv } from '../scripts/kernel-git.mjs';

const IDS = ['Smsd', 'Smsdia', 'Smgeien', 'Smijt'];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [udbArg, reportArg] = process.argv.slice(2);
if (!udbArg) {
  console.error('usage: demo-target-extensions.mjs <riscv-unified-db> [<report folder>]');
  process.exit(2);
}
const udbSource = path.resolve(udbArg);
const work = fs.mkdtempSync(path.join(tmpdir(), 'demo-targets-'));
process.on('exit', () => fs.rmSync(work, { recursive: true, force: true }));

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: gitEnv() });
  if (result.error) throw result.error;
  return result;
}
function git(dir, ...args) {
  const { status, stdout, stderr } = run('git', ['-C', dir, ...args]);
  assert.equal(status, 0, stderr);
  return stdout.trim();
}
const pins = Object.fromEntries(
  fs
    .readFileSync(path.join(root, 'integration/versions.env'), 'utf8')
    .split('\n')
    .filter((line) => /^\w+=/.test(line))
    .map((line) => line.split(/=(.*)/)),
);
const file = (dir, name) => path.join(dir, 'src', `${name}.json`);
const read = (dir, name) => JSON.parse(fs.readFileSync(file(dir, name), 'utf8'));
const write = (dir, name, data) =>
  fs.writeFileSync(file(dir, name), `${JSON.stringify(data, null, 2)}\n`);
const entriesOf = (dir) =>
  new Map(
    Object.values(read(dir, 'riscv_extensions'))
      .filter(Array.isArray)
      .flat()
      .map((entry) => [entry.id, entry]),
  );
/** Every file in src/ and its hash, so a stray file is noticed too. */
const snapshot = (dir) =>
  Object.fromEntries(
    fs
      .readdirSync(path.join(dir, 'src'), { recursive: true, withFileTypes: true })
      .filter((item) => item.isFile())
      .map((item) => path.join(item.parentPath, item.name))
      .sort()
      .map((name) => [
        path.relative(dir, name),
        createHash('sha256').update(fs.readFileSync(name)).digest('hex').slice(0, 12),
      ]),
  );

// ---- The official Explorer, as pinned ----
const official = path.join(work, 'official');
git(work, 'init', '-q', official);
const pin = pins.EXPLORER_OFFICIAL_COMMIT;
const local = run('git', ['-C', root, 'cat-file', '-e', `${pin}^{commit}`]).status === 0;
git(official, 'fetch', '-q', '--depth', '1', local ? root : pins.EXPLORER_OFFICIAL_REPO, pin);
git(official, 'checkout', '-q', 'FETCH_HEAD');

/**
 * A copy to sync: official data, this repository's pipeline. The official catalogue has
 * a hand-written Smsdia entry without a version or CSRs; `keepStub` leaves it there.
 * `breakUdb` changes a copy of UDB, which is then committed and pinned like a real one.
 */
function setup(name, { keepStub = false, breakUdb } = {}) {
  const dir = path.join(work, name);
  const udb = path.join(work, `${name}-udb`);
  fs.mkdirSync(dir);
  fs.cpSync(path.join(official, 'src'), path.join(dir, 'src'), { recursive: true });
  for (const item of ['integration', 'scripts', 'package.json']) {
    fs.cpSync(path.join(root, item), path.join(dir, item), { recursive: true });
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  if (!keepStub) {
    const catalogue = read(dir, 'riscv_extensions');
    for (const [key, entries] of Object.entries(catalogue)) {
      if (Array.isArray(entries)) catalogue[key] = entries.filter((e) => !IDS.includes(e.id));
    }
    write(dir, 'riscv_extensions', catalogue);
    const graph = read(dir, 'isa-dependency-graph');
    for (const id of IDS) delete graph.nodes[id];
    write(dir, 'isa-dependency-graph', graph);
  }

  const cloned = run('git', ['clone', '-q', '--shared', '--no-checkout', udbSource, udb]);
  assert.equal(cloned.status, 0, cloned.stderr);
  git(udb, 'checkout', '-q', '-B', 'main', pins.UDB_FORK_COMMIT);
  if (breakUdb) {
    const [name_, edit] = breakUdb;
    const target = path.join(udb, 'spec/std/isa', name_);
    const before = fs.readFileSync(target, 'utf8');
    const after = edit(before);
    assert.notEqual(after, before, `${name_} was not changed`);
    fs.writeFileSync(target, after);
    const user = ['-c', 'user.name=demo', '-c', 'user.email=demo@example.com'];
    const commit = ['commit', '-q', '-a', '--no-verify', '--no-gpg-sign', '-m', name];
    git(udb, ...user, '-c', 'core.hooksPath=/dev/null', ...commit);
    const env = path.join(dir, 'integration/versions.env');
    const text = fs.readFileSync(env, 'utf8');
    fs.writeFileSync(env, text.replaceAll(pins.UDB_FORK_COMMIT, git(udb, 'rev-parse', 'HEAD')));
  }
  return { dir, sync: () => run('bash', ['integration/run-syncs.sh', '.', udb], dir) };
}

/** What the data says about the four, without the text a person writes. */
function facts(dir) {
  const entries = entriesOf(dir);
  const { nodes } = read(dir, 'isa-dependency-graph');
  const { params } = read(dir, 'isa-params');
  return Object.fromEntries(
    IDS.map((id) => {
      const { version, state, long_name, type, csrs = {} } = entries.get(id) ?? {};
      const named = Object.entries(params).filter(([, param]) =>
        JSON.stringify(param.definedBy ?? '').includes(`"${id}"`),
      );
      return [
        id,
        entries.has(id) && {
          ...{ version, state, long_name, type, csrs },
          requires: (nodes[id].requires ?? []).map((edge) => edge.ext),
          oneOf: (nodes[id].requiresOneOf ?? []).map((choice) => choice.options),
          params: Object.fromEntries(named),
        },
      ];
    }),
  );
}
function show(label, all) {
  console.log(`${label}:`);
  for (const [id, fact] of Object.entries(all)) {
    if (!fact) {
      console.log(`  ${id}: absent`);
      continue;
    }
    console.log(`  ${id}: ${fact.version} ${fact.state}`);
    const choices = fact.oneOf.map((options) => `one of ${options.join('/')}`);
    console.log(`    requires    ${[...fact.requires, ...choices].join(', ') || 'nothing'}`);
    for (const [name, csr] of Object.entries(fact.csrs)) {
      const text = (bits) =>
        typeof bits === 'string'
          ? bits
          : Object.entries(bits)
              .map(([xlen, range]) => `${range} (${xlen})`)
              .join(' or ');
      const fields = Object.entries(csr.fields).map(([f, { bits }]) => `${f} ${text(bits)}`);
      console.log(`    CSR         ${name} ${csr.address}: ${fields.join(', ')}`);
    }
    console.log(`    parameters  ${Object.keys(fact.params).join(', ') || 'none'}`);
  }
}

// ---- 1. From nothing ----
const fresh = setup('fresh');
const original = snapshot(fresh.dir);
const before = facts(fresh.dir);
assert.deepEqual(before, Object.fromEntries(IDS.map((id) => [id, false])));
const others = entriesOf(fresh.dir);
console.log(`Official Explorer ${pin.slice(0, 8)}, UDB fork ${pins.UDB_FORK_COMMIT.slice(0, 8)}\n`);
show('Before', before);

const first = fresh.sync();
assert.equal(first.status, 0, first.stderr);
const after = facts(fresh.dir);
show('\nAfter one sync', after);

// The same facts as the data this repository ships.
assert.deepEqual(after, facts(root));
console.log('  the same as the data committed in this repository');
// Each CSR links to the file it came from, at the pinned commit.
const base = `${pins.UDB_FORK_REPO.replace(/\.git$/, '')}/blob/${pins.UDB_FORK_COMMIT}/spec/std/isa/csr/`;
for (const { csrs } of Object.values(after)) {
  for (const [name, { source }] of Object.entries(csrs)) {
    assert.ok(source.startsWith(base) && source.endsWith(`/${name}.yaml`), source);
    git(udbSource, 'cat-file', '-e', `${pins.UDB_FORK_COMMIT}:${source.split(/\/blob\/\w+\//)[1]}`);
  }
}
console.log('  every CSR links to its file at the pinned UDB commit');
// What a person wrote about the other extensions is as it was.
const synced = entriesOf(fresh.dir);
for (const [id, entry] of others) {
  for (const key of ['name', 'short', 'desc', 'use', 'url', 'tags']) {
    assert.deepEqual(synced.get(id)[key], entry[key], `${id}.${key}`);
  }
}
assert.equal(synced.size, others.size + IDS.length);
console.log(`  the curated text of the other ${others.size} entries is unchanged`);

// ---- 2. Again ----
const once = snapshot(fresh.dir);
const second = fresh.sync();
assert.equal(second.status, 0, second.stderr);
assert.deepEqual(snapshot(fresh.dir), once);
console.log('\nAfter a second sync: every byte the same');

// ---- 3. Over the entry the official catalogue already has ----
const stub = setup('stub', { keepStub: true });
const written = entriesOf(stub.dir).get('Smsdia');
assert.deepEqual([written.version, written.csrs], [undefined, undefined]);
const enriched = stub.sync();
assert.equal(enriched.status, 0, enriched.stderr);
assert.deepEqual(facts(stub.dir), after);
for (const key of ['short', 'desc', 'use', 'url']) {
  assert.equal(entriesOf(stub.dir).get('Smsdia')[key], written[key], key);
}
console.log('With the official Smsdia entry kept: the same facts, and its own text');

// ---- 4. Failures, in an early phase and in the last one ----
const cases = [
  [
    'Smgeien requires an unknown extension (sync 2 of 5)',
    ['ext/Smgeien.yaml', (s) => s.replace(/name: Smsdia\b/, 'name: Smnotreal')],
    /ERROR: Smgeien requires Smnotreal.*/,
  ],
  [
    'the CSR of Smijt belongs to another extension (sync 1 of 5)',
    ['csr/Smijt/mijt.yaml', (s) => s.replace(/name: Smijt\b/, 'name: Smsd')],
    /ERROR: Smijt: UDB gives it no CSR mijt.*/,
  ],
  [
    'a profile is unreadable (sync 5 of 5)',
    ['profile/RVA23S64.yaml', () => 'name: [unclosed\n'],
    /sync-profile-optional\.mjs failed/,
  ],
];
console.log('\nBroken inputs:');
for (const [index, [name, breakUdb, message]] of cases.entries()) {
  const { dir, sync } = setup(`broken-${index}`, { breakUdb });
  assert.deepEqual(snapshot(dir), original);
  const { status, stdout, stderr } = sync();
  assert.notEqual(status, 0, `${name}\n${stdout}${stderr}`);
  const said = stderr.match(message);
  assert.ok(said, `${name}: ${message} not in\n${stdout}${stderr}`);
  assert.deepEqual(snapshot(dir), original, `${name}: src/ changed`);
  assert.equal(fs.existsSync(path.join(dir, '.cache/udb-sync')), false);
  console.log(`  ${name}: exit ${status}, src/ unchanged`);
  console.log(`    ${said[0]}`);
}

if (reportArg) {
  fs.mkdirSync(reportArg, { recursive: true });
  const states = { 'original.json': [before, original], 'generated.json': [after, once] };
  for (const [name, [extensions, files]] of Object.entries(states)) {
    fs.writeFileSync(
      path.join(reportArg, name),
      `${JSON.stringify({ extensions, files }, null, 2)}\n`,
    );
  }
}
console.log('\nEvery result is as expected.');
