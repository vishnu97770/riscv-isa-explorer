/**
 * The data pipeline: every generated file comes from one pinned upstream, and
 * can be regenerated from it byte for byte.
 *
 * Two failures this guards against, both found on 2026-10-14:
 *
 * - src/instruction-metadata.json had been generated from a local UDB feature
 *   branch. Its 1,200 source links pointed at a commit GitHub does not have, so
 *   every instruction's "source" link was a 404, and nothing noticed, because
 *   no test compared it with the other UDB-derived files.
 * - The weekly UDB sync failed on a test that only runs with a UDB checkout,
 *   which CI did not have. CI now clones UDB at the commit these files record
 *   (.github/workflows/ci.yml), which also fails outright if that commit is not
 *   on GitHub, so the checks below run on every push.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { instructionSynopsis } from '../src/instructionMetadata.js';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UDB = path.resolve(process.env.UDB_DIR ?? path.join(root, '..', 'riscv-unified-db'));
const haveUdb = fs.existsSync(path.join(UDB, 'spec', 'std', 'isa'));

const graph = require('../src/isa-dependency-graph.json');
const params = require('../src/isa-params.json');
const metadata = require('../src/instruction-metadata.json');
const catalog = require('../src/riscv_extensions.json');

const node = (script, args) =>
  spawnSync(process.execPath, [path.join(root, 'scripts', script), ...args], {
    cwd: root,
    encoding: 'utf8',
  });

test('every UDB-derived file points at the same upstream commit', () => {
  const pin = graph.sources.udb.commit;
  assert.match(pin, /^[0-9a-f]{40}$/);
  assert.equal(graph.sources.udb.branch, 'main', 'the graph was seeded from a non-main UDB branch');
  assert.equal(params.sources.udb.commit, pin, 'isa-params.json');
  assert.equal(params.sources.udb.branch, 'main', 'isa-params.json branch');

  // A CSR from an experimental fork links to that fork (docs/udb-source-links.md).
  // The official links still share the pin, and one fork commit supplies the rest.
  const official = new Set();
  const forks = new Set();
  for (const ext of Object.values(catalog).flat().filter(Boolean)) {
    for (const csr of Object.values(ext.csrs ?? {})) {
      if (!csr.source) continue;
      const m = csr.source.match(
        /^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/([0-9a-f]{40})\/spec\/std\/isa\/csr\/.+\.yaml$/,
      );
      assert.ok(m, `not a link to one commit of a CSR file: ${csr.source}`);
      if (m[1] === graph.sources.udb.repo) official.add(m[2]);
      else forks.add(`${m[1]}@${m[2]}`);
    }
  }
  assert.deepEqual([...official], [pin], 'official CSR source links in riscv_extensions.json');
  // CI's experimental job tests against this fork commit (integration/README.md).
  const pins = fs.readFileSync(path.join(root, 'integration', 'versions.env'), 'utf8');
  const pinned = (name) => pins.match(new RegExp(`^${name}=(.+)$`, 'm'))[1];
  const fork = pinned('UDB_FORK_REPO').match(/github\.com\/(.+)\.git$/)[1];
  const forkPin = pinned('UDB_FORK_COMMIT');
  assert.deepEqual([...forks], [`${fork}@${forkPin}`], 'fork CSR source links');
  assert.equal(pinned('UDB_COMMIT'), pin, 'integration/versions.env UDB_COMMIT');

  // An instruction the fork changed links to the fork in the same way. No third
  // commit is allowed, and the recorded revision is the one in the link.
  const allowed = {
    [pin]: `https://github.com/${graph.sources.udb.repo}/blob/${pin}/`,
    [forkPin]: `https://github.com/${fork}/blob/${forkPin}/`,
  };
  for (const [name, m] of Object.entries(metadata)) {
    const base = allowed[m.source_revision];
    assert.ok(base, `${name}: unexpected source_revision ${m.source_revision}`);
    assert.ok(m.source.startsWith(`${base}spec/std/isa/inst/`), `${name}: ${m.source}`);
  }
});

test('the UDB-derived files regenerate byte for byte from the pinned commit', (t) => {
  if (!haveUdb) return t.skip('no riscv-unified-db checkout (CI clones one at the pinned commit)');
  const head = spawnSync('git', ['-C', UDB, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).stdout.trim();
  if (head !== graph.sources.udb.commit) {
    return t.skip(
      `UDB checkout is at ${head.slice(0, 7)}, not the pinned ${graph.sources.udb.commit.slice(0, 7)}`,
    );
  }
  for (const [script, args] of [
    ['sync_instruction_metadata.mjs', [UDB, '--check']],
    ['sync-profile-optional.mjs', [UDB, '--check']],
    ['seed-dependency-graph.mjs', ['--check', '--udb', UDB]],
  ]) {
    const run = node(script, args);
    assert.equal(run.status, 0, `${script} ${args.join(' ')}\n${run.stdout}${run.stderr}`);
  }
  // sync_udb_params.mjs has no --check: regenerate and compare, then restore.
  const file = path.join(root, 'src', 'isa-params.json');
  const before = fs.readFileSync(file, 'utf8');
  try {
    const run = node('sync_udb_params.mjs', [UDB]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(
      fs.readFileSync(file, 'utf8'),
      before,
      'isa-params.json does not regenerate identically',
    );
  } finally {
    fs.writeFileSync(file, before);
  }
});

test('the ISA manual snapshot regenerates byte for byte from its pinned commit', (t) => {
  const manual = path.resolve(process.env.MANUAL_DIR ?? path.join(root, '..', 'riscv-isa-manual'));
  if (!fs.existsSync(path.join(manual, 'src', 'priv', 'preface.adoc'))) {
    return t.skip('no riscv-isa-manual checkout (CI clones one at the pinned commit)');
  }
  const pin = require('../src/isa-manual-status.json').source.commit;
  const head = spawnSync('git', ['-C', manual, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).stdout.trim();
  if (head !== pin)
    return t.skip(`manual checkout is at ${head.slice(0, 7)}, not ${pin.slice(0, 7)}`);
  const run = node('sync_manual_status.mjs', [manual, '--check']);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('the syncs that need another checkout refuse to run without it', () => {
  // Their parsers are tested elsewhere; here, only that a missing argument is
  // an error with a usage line, never a silent write of empty data.
  for (const script of [
    'sync_intrinsics.mjs',
    'sync_reference_impls.mjs',
    'sync_udb_params.mjs',
    'sync_manual_status.mjs',
  ]) {
    const run = node(script, []);
    assert.equal(run.status, 2, `${script} exited ${run.status}`);
    assert.match(run.stdout + run.stderr, /usage/i, script);
  }
});

test('no instruction description shows template code', () => {
  for (const [mnemonic, record] of Object.entries(metadata)) {
    assert.doesNotMatch(instructionSynopsis(record.description), /<%|%>|\{%|%\}|\{\{/, mnemonic);
  }
});

test('instructionSynopsis keeps the lead paragraph as plain text', () => {
  assert.equal(instructionSynopsis(undefined), '');
  assert.equal(
    instructionSynopsis('Adds `xs1` to **xs2**.\n\nMore detail.\n\n[NOTE] ignored'),
    'Adds xs1 to xs2.',
  );
  // A lead that is a template or table is skipped for the first prose paragraph.
  assert.equal(instructionSynopsis('<%- if x %>\n\nThe real text.'), 'The real text.');
  assert.equal(instructionSynopsis('{%- if x -%}\n\nThe real text.'), 'The real text.');
  // UDB moved from ERB templates to Jinja (#817).
  assert.equal(
    instructionSynopsis('Stores 64 bits.\n{%- if extensions.Zilsd -%}\nOr a pair.\n{%- endif -%}'),
    'Stores 64 bits. Or a pair.',
  );
  // Admonitions are cut from the lead, and UDB's "Can causes" typo is fixed.
  assert.equal(instructionSynopsis('Can causes a trap. [NOTE] Details.'), 'Can cause a trap.');
});

test('CI tests this fork with its UDB fork, and still compares it with official UDB', () => {
  // Merging upstream's workflows could undo any of these without a conflict.
  const workflow = (name) => fs.readFileSync(path.join(root, '.github', 'workflows', name), 'utf8');
  const ci = workflow('ci.yml');
  const buildAndTest = ci.slice(ci.indexOf('\n  build-and-test:'), ci.indexOf('\n  modern-march:'));
  for (const [name, text] of [
    ['ci.yml', buildAndTest],
    ['udb-validate.yml', workflow('udb-validate.yml')],
  ]) {
    assert.match(text, /\. integration\/versions\.env/, `${name} does not read the pins`);
    assert.match(text, /UDB_FORK_COMMIT/, `${name} does not use the UDB fork`);
    assert.doesNotMatch(text, /github\.com\/riscv\/riscv-unified-db/, `${name} names official UDB`);
  }
  assert.match(buildAndTest, /integration\/check-syncs\.sh/);
  const official = workflow('official-compatibility.yml');
  assert.match(official, /checkout "\$UDB_REPO" "\$UDB_COMMIT"/);
  assert.match(official, /diff -u integration\/expected\/cross\.tests\.txt/);
  // The official Explorer needs the UDB commit of its own data, not of this fork's.
  assert.match(official, /checkout "\$UDB_REPO" "\$EXPLORER_OFFICIAL_UDB_COMMIT"/);
  assert.match(official, /diff -u integration\/expected\/official\.tests\.txt/);
  const baseline = fs.readFileSync(
    path.join(root, 'integration/expected/official.tests.txt'),
    'utf8',
  );
  assert.doesNotMatch(baseline, /^FAIL/m, 'the official baseline may not record a failure');
  const deploy = ci.slice(ci.indexOf('\n  deploy:'));
  assert.match(
    deploy,
    /github\.repository == 'riscv\/riscv-isa-explorer' &&/,
    'a fork would publish',
  );
});

test('the weekly UDB sync reads the UDB fork, and pins what it read', () => {
  // From official UDB it would delete every extension that only the fork has.
  const sync = fs.readFileSync(
    path.join(root, '.github', 'workflows', 'sync-udb-extensions.yml'),
    'utf8',
  );
  assert.match(sync, /integration\/pin-udb\.sh \.\.\/riscv-unified-db/);
  assert.match(sync, /integration\/run-syncs\.sh \. \.\.\/riscv-unified-db/);
  assert.doesNotMatch(sync, /git clone.*github\.com\/riscv\/riscv-unified-db/);
  assert.match(sync, /SYNCED=".*integration\/versions\.env"/, 'the new pins are not in the PR');
});
