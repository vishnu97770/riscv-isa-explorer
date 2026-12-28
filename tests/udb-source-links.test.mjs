/**
 * The source link the UDB sync gives each CSR must open the file the data came
 * from (scripts/udb-source-links.cjs). Everything here is a small made-up UDB
 * repository in a temporary directory; nothing uses the network or a real UDB
 * checkout.
 *
 * A link that opens proves little: GitHub serves a fork's commits under the
 * official repository's address too. So these tests compare file contents.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { git } from '../scripts/kernel-git.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(root, 'scripts', 'sync_udb_extensions.cjs');
const OFFICIAL = 'riscv/riscv-unified-db';
const FORK = 'someone/riscv-unified-db';
const ABSENT = 'deadbeef'.repeat(5);

const csr = (name, over = {}) => ({
  name,
  long_name: `${name} CSR`,
  address: 0x300,
  priv_mode: 'M',
  length: 32,
  definedBy: { extension: { name: 'Zold' } },
  fields: { BAR: { location: '3-0', type: 'RW', reset_value: 0 } },
  ...over,
});
const csrPath = (name) => `spec/std/isa/csr/${name}.yaml`;
const link = (repo, commit, name) => `https://github.com/${repo}/blob/${commit}/${csrPath(name)}`;

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'udb-source-links-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, contents) => {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  };
  const catalogue = path.join(dir, 'src', 'riscv_extensions.json');
  const zold = {
    id: 'Zold',
    name: 'Zold',
    tags: [],
    desc: 'Curated.',
    use: '',
    url: 'https://example.com/zold',
    instructions: {},
  };
  write('src/riscv_extensions.json', `${JSON.stringify({ z_integer: [zold] }, null, 2)}\n`);
  write('scripts/udb-discovery-scope.json', '{}');
  write(
    'udb/spec/std/isa/ext/Zold.yaml',
    YAML.stringify({
      kind: 'extension',
      name: 'Zold',
      type: 'privileged',
      long_name: 'Zold',
      versions: [{ version: '1.0.0', state: 'ratified', ratification_date: '2020-01' }],
    }),
  );

  const udb = path.join(dir, 'udb');
  return {
    dir,
    udb,
    write,
    setCsr: (name, over) => write(`udb/${csrPath(name)}`, YAML.stringify(csr(name, over))),
    init(repo = udb) {
      git(repo, ['init', '-q', '-b', 'main']);
      git(repo, ['config', 'user.name', 'Fixture']);
      git(repo, ['config', 'user.email', 'fixture@example.com']);
      git(repo, ['config', 'commit.gpgsign', 'false']);
    },
    commit(repo = udb) {
      git(repo, ['add', '-A']);
      git(repo, ['commit', '-q', '--allow-empty', '-m', 'fixture']);
      return git(repo, ['rev-parse', 'HEAD']).trim();
    },
    /** Pretend `commit` was fetched from the GitHub repository `repo`. */
    fetched(remote, repo, commit) {
      git(udb, ['remote', 'add', remote, `https://github.com/${repo}.git`]);
      git(udb, ['update-ref', `refs/remotes/${remote}/main`, commit]);
    },
    sync(...flags) {
      const run = spawnSync(process.execPath, [SCRIPT, 'udb', ...flags], {
        cwd: dir,
        encoding: 'utf8',
      });
      return { status: run.status, output: run.stdout + run.stderr };
    },
    text: () => fs.readFileSync(catalogue, 'utf8'),
    sources() {
      const [entry] = JSON.parse(fs.readFileSync(catalogue, 'utf8')).z_integer;
      return Object.fromEntries(Object.entries(entry.csrs ?? {}).map(([n, c]) => [n, c.source]));
    },
  };
}

/** An official commit, then a fork commit that changes one CSR and adds one. */
function forked(t) {
  const w = workspace(t);
  w.setCsr('same');
  w.setCsr('changed');
  w.init();
  const official = w.commit();
  w.setCsr('changed', { long_name: 'Changed by the fork' });
  w.setCsr('added');
  const fork = w.commit();
  return { ...w, official, fork };
}
const FORK_LINKS = ({ official, fork }) => ({
  added: link(FORK, fork, 'added'),
  changed: link(FORK, fork, 'changed'),
  same: link(OFFICIAL, official, 'same'),
});

const succeeds = ({ status, output }) => {
  assert.equal(status, 0, output);
  return output;
};
/** The run must fail for the stated reason and leave the catalogue alone. */
function refuses(w, flags, reason) {
  const before = w.text();
  const { status, output } = w.sync(...flags);
  assert.equal(status, 1, output);
  assert.match(output, reason);
  assert.equal(w.text(), before, 'a refused sync must not write');
}

// ---- Official upstream ----

test('an official checkout links every CSR to the official repository at HEAD', (t) => {
  const w = workspace(t);
  w.setCsr('one');
  w.setCsr('sub/two', { name: 'two' });
  w.init();
  const head = w.commit();
  w.fetched('origin', OFFICIAL, head);
  assert.doesNotMatch(succeeds(w.sync()), /warning/);
  assert.deepEqual(w.sources(), {
    one: link(OFFICIAL, head, 'one'),
    two: link(OFFICIAL, head, 'sub/two'),
  });

  const first = w.text();
  succeeds(w.sync());
  assert.equal(w.text(), first, 'a repeat sync writes nothing');
});

test('an official checkout without remotes, as CI makes it, is linked too', (t) => {
  const w = workspace(t);
  w.setCsr('one');
  w.init();
  const head = w.commit();
  succeeds(w.sync());
  assert.deepEqual(w.sources(), { one: link(OFFICIAL, head, 'one') });
});

// ---- A fork ----

test('a fork sync links each CSR to the repository that has that version of it', (t) => {
  const w = forked(t);
  succeeds(w.sync(`--revision=${w.official}`, `--fork=${FORK}@${w.fork}`));
  assert.deepEqual(w.sources(), FORK_LINKS(w));
});

test('a fork sync corrects links an earlier sync got wrong', (t) => {
  const w = forked(t);
  succeeds(w.sync(`--revision=${w.official}`, `--fork=${FORK}@${w.fork}`));
  const right = w.text();
  const wrong = right.replaceAll(`${FORK}/blob/${w.fork}`, `${OFFICIAL}/blob/${w.official}`);
  assert.notEqual(wrong, right);
  w.write('src/riscv_extensions.json', wrong);
  succeeds(w.sync(`--revision=${w.official}`, `--fork=${FORK}@${w.fork}`));
  assert.equal(w.text(), right);
});

test('the official revision over fork files links only the files it matches', (t) => {
  // How the Smgeien and Smijt links were made: fork data, official commit.
  const w = forked(t);
  const output = succeeds(w.sync(`--revision=${w.official}`));
  assert.deepEqual(w.sources(), {
    added: undefined,
    changed: undefined,
    same: link(OFFICIAL, w.official, 'same'),
  });
  assert.match(output, /warning: .*added\.yaml/);
  assert.match(output, /warning: .*changed\.yaml/);
});

test("a commit only a fork's branch has is not called official", (t) => {
  const w = forked(t);
  w.fetched('upstream', OFFICIAL, w.official);
  w.fetched('origin', FORK, w.fork);
  for (const flags of [[], [`--revision=${w.fork}`]]) {
    assert.match(succeeds(w.sync(...flags)), /warning: .*someone\/riscv-unified-db.*--fork/);
    assert.deepEqual(w.sources(), { added: undefined, changed: undefined, same: undefined });
  }
  refuses(w, [`--revision=${w.fork}`, `--fork=${FORK}@${w.fork}`], /must be the official commit/);
  // The official commit is in the fork's history as well, and still official.
  succeeds(w.sync(`--revision=${w.official}`, `--fork=${FORK}@${w.fork}`));
  assert.deepEqual(w.sources(), FORK_LINKS(w));
});

// ---- Explicit revisions ----

test('an older official revision is linked where the files still match', (t) => {
  const w = workspace(t);
  w.setCsr('one');
  w.init();
  const old = w.commit();
  w.commit();
  succeeds(w.sync(`--revision=${old}`));
  assert.deepEqual(w.sources(), { one: link(OFFICIAL, old, 'one') });
});

test('a branch, tag, short or absent revision never becomes a link', (t) => {
  const w = workspace(t);
  w.setCsr('one');
  w.init();
  const head = w.commit();
  git(w.udb, ['tag', 'v1']);
  for (const revision of ['main', 'HEAD', 'v1', head.slice(0, 12), ABSENT]) {
    const output = succeeds(w.sync(`--revision=${revision}`));
    assert.match(output, /warning: .*no source links/i, revision);
    assert.deepEqual(w.sources(), { one: undefined }, revision);
  }
});

test('--fork needs a repository, a full commit and the official revision', (t) => {
  const w = forked(t);
  const base = `--revision=${w.official}`;
  for (const fork of ['', FORK, `${FORK}@main`, `${FORK}@${w.fork.slice(0, 12)}`, `x@${w.fork}`]) {
    refuses(w, [base, `--fork=${fork}`], /--fork=<owner>\/<repo>@<commit>/);
  }
  refuses(w, [`--fork=${FORK}@${w.fork}`], /--revision/);
  refuses(w, ['--revision=main', `--fork=${FORK}@${w.fork}`], /--revision/);
  refuses(w, [`--revision=${ABSENT}`, `--fork=${FORK}@${w.fork}`], /deadbeef.*not in/);
  refuses(w, [base, `--fork=${FORK}@${ABSENT}`], /deadbeef.*not in/);
});

// ---- Missing Git metadata ----

test('without Git, the data syncs with no link unless a full revision is given', (t) => {
  const w = workspace(t);
  w.setCsr('one');
  succeeds(w.sync());
  assert.deepEqual(w.sources(), { one: undefined });
  succeeds(w.sync(`--revision=${ABSENT}`));
  assert.deepEqual(w.sources(), { one: link(OFFICIAL, ABSENT, 'one') });
});

test('a fork sync without Git cannot be checked, so it is refused', (t) => {
  const w = workspace(t);
  w.setCsr('one');
  refuses(w, [`--revision=${ABSENT}`, `--fork=${FORK}@${ABSENT}`], /Git checkout/);
});

test("a UDB copy inside another repository does not take that repository's commit", (t) => {
  const w = workspace(t);
  w.setCsr('one');
  w.init(w.dir);
  w.commit(w.dir);
  succeeds(w.sync());
  assert.deepEqual(w.sources(), { one: undefined });
});

// ---- Source files a commit does not have ----

test('a fork sync is refused while a CSR file is not in either commit', (t) => {
  const w = forked(t);
  const flags = [`--revision=${w.official}`, `--fork=${FORK}@${w.fork}`];
  w.setCsr('uncommitted');
  refuses(w, flags, /uncommitted\.yaml/);
  fs.rmSync(path.join(w.udb, csrPath('uncommitted')));
  w.setCsr('same', { long_name: 'Edited, not committed' });
  refuses(w, flags, /same\.yaml/);
});

test('an official sync drops the link of a file edited after the commit', (t) => {
  const w = workspace(t);
  w.setCsr('one');
  w.setCsr('two');
  w.init();
  const head = w.commit();
  succeeds(w.sync());
  w.setCsr('two', { long_name: 'Edited, not committed' });
  assert.match(succeeds(w.sync()), /warning: .*two\.yaml/);
  assert.deepEqual(w.sources(), { one: link(OFFICIAL, head, 'one'), two: undefined });
});
