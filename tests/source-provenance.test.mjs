/**
 * Data that came from a UDB fork must say so, in every file the syncs write.
 *
 * integration/run-syncs.sh used to replace the fork's commit with the official
 * one in the finished files, so six parameters and four extensions that only the
 * fork has, or has in another version, claimed to be in official UDB.
 *
 * The first half runs the syncs on a small made-up UDB. The second half checks
 * the committed data files, against the real UDB commits when they are there.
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
import { buildIsaConfigYaml } from '../src/exportUtils.js';
import * as isaGraph from '../src/isaGraph.js';

const { udbSourceLabel } = isaGraph;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OFFICIAL = 'riscv/riscv-unified-db';
const FORK = 'someone/riscv-unified-db';
const EXT = 'spec/std/isa/ext';
const PARAM = 'spec/std/isa/param';
const INST = 'spec/std/isa/inst/Zold';

const extension = (name, needs) => ({
  kind: 'extension',
  name,
  versions: [{ version: '1.0.0', state: 'ratified' }],
  ...(needs ? { requirements: { extension: { name: needs } } } : {}),
});
const param = (name, over = {}) => ({
  name,
  description: 'A width.',
  schema: { type: 'integer' },
  definedBy: { extension: { name: 'Zold' } },
  ...over,
});
const instruction = (name, over = {}) => ({
  kind: 'instruction',
  name,
  long_name: name,
  description: 'Does something.',
  definedBy: { extension: { name: 'Zold' } },
  assembly: 'xd',
  ...over,
});

/** An official commit, then a fork commit that adds and changes one of each kind. */
function forked(t) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'source-provenance-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const udb = path.join(dir, 'udb');
  const write = (name, contents) => {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof contents === 'string' ? contents : YAML.stringify(contents));
  };
  const commit = () => {
    git(udb, ['add', '-A']);
    git(udb, ['commit', '-q', '-m', 'fixture']);
    return git(udb, ['rev-parse', 'HEAD']).trim();
  };
  const catalogue = {
    z: ['Zbase', 'Zold', 'Zchanged', 'Zadded', 'Zlone', 'Zcurated'].map((id) => ({
      id,
      instructions: id === 'Zold' ? { SAME: {}, CHANGED: {}, ADDED: {} } : {},
    })),
  };
  write('src/riscv_extensions.json', JSON.stringify(catalogue));
  fs.cpSync(path.join(root, 'scripts'), path.join(dir, 'scripts'), { recursive: true });
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction');

  write(`udb/${EXT}/Zbase.yaml`, extension('Zbase'));
  write(`udb/${EXT}/Zold.yaml`, extension('Zold', 'Zbase'));
  write(`udb/${EXT}/Zchanged.yaml`, extension('Zchanged'));
  write(`udb/${PARAM}/SAME.yaml`, param('SAME'));
  write(`udb/${PARAM}/CHANGED.yaml`, param('CHANGED'));
  write(`udb/${INST}/same.yaml`, instruction('same'));
  write(`udb/${INST}/changed.yaml`, instruction('changed'));
  git(dir, ['init', '-q', '-b', 'main', udb]);
  for (const [key, value] of [
    ['user.name', 'Fixture'],
    ['user.email', 'fixture@example.com'],
    ['commit.gpgsign', 'false'],
  ]) {
    git(udb, ['config', key, value]);
  }
  const official = commit();
  write(`udb/${EXT}/Zchanged.yaml`, extension('Zchanged', 'Zbase'));
  write(`udb/${EXT}/Zadded.yaml`, extension('Zadded', 'Zold'));
  write(`udb/${EXT}/Zlone.yaml`, extension('Zlone'));
  write(`udb/${PARAM}/CHANGED.yaml`, param('CHANGED', { description: 'By the fork.' }));
  write(`udb/${PARAM}/ADDED.yaml`, param('ADDED'));
  write(`udb/${INST}/changed.yaml`, instruction('changed', { description: 'By the fork.' }));
  write(`udb/${INST}/added.yaml`, instruction('added'));
  const fork = commit();

  const FILES = ['isa-dependency-graph', 'isa-params', 'instruction-metadata'];
  const file = (name) => path.join(dir, 'src', `${name}.json`);
  const node = (...args) => spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' });
  return {
    dir,
    udb,
    write,
    official,
    fork,
    flags: [`--revision=${official}`, `--fork=${FORK}@${fork}`],
    sync: (...flags) => [
      node('scripts/seed-dependency-graph.mjs', '--udb', 'udb', ...flags),
      node('scripts/sync_udb_params.mjs', 'udb', ...flags),
      node('scripts/sync_instruction_metadata.mjs', 'udb', ...flags),
    ],
    texts: () => FILES.map((f) => (fs.existsSync(file(f)) ? fs.readFileSync(file(f), 'utf8') : '')),
    data() {
      const [graph, params, metadata] = this.texts().map((text) => JSON.parse(text));
      return { graph, params, metadata };
    },
  };
}
const succeed = (runs) => {
  for (const run of runs) assert.equal(run.status, 0, run.stdout + run.stderr);
};
/** Each sync must fail for the stated reason and write nothing. */
function refuse(w, flags, reason) {
  const before = w.texts();
  for (const run of w.sync(...flags)) {
    assert.notEqual(run.status, 0, run.stdout);
    assert.match(run.stderr, reason);
  }
  assert.deepEqual(w.texts(), before, 'a refused sync must not write');
}

test('graph and parameters name the official baseline and the fork that was read', (t) => {
  const w = forked(t);
  succeed(w.sync(...w.flags));
  const { graph, params } = w.data();
  for (const [data, at] of [
    [graph, EXT],
    [params, PARAM],
  ]) {
    const { udb, 'udb-fork': fork } = data.sources;
    assert.deepEqual(udb, { repo: OFFICIAL, commit: w.official, branch: 'main', path: at });
    assert.deepEqual(fork, { repo: FORK, commit: w.fork, path: at });
    assert.deepEqual(data.generatedFrom, { repo: FORK, commit: w.fork });
  }
});

test('what only the fork has, or has in another version, never cites official UDB', (t) => {
  const w = forked(t);
  succeed(w.sync(...w.flags));
  const { graph, params, metadata } = w.data();
  const { Zadded, Zchanged, Zlone } = graph.nodes;
  assert.deepEqual(
    [...Zadded.requires, ...Zchanged.requires].map((e) => [e.ext, e.src]),
    [
      ['Zold', 'udb-fork'],
      ['Zbase', 'udb-fork'],
    ],
  );
  assert.equal(Zlone.verified, 'udb-fork', 'an extension without requirements');
  for (const name of ['ADDED', 'CHANGED']) {
    assert.equal(params.params[name].origin, 'udb-fork', name);
  }
  for (const name of ['added', 'changed']) {
    assert.equal(
      metadata[name].source,
      `https://github.com/${FORK}/blob/${w.fork}/${INST}/${name}.yaml`,
    );
    assert.equal(metadata[name].source_revision, w.fork);
  }
});

test('a definition the fork did not touch still cites the official commit', (t) => {
  const w = forked(t);
  succeed(w.sync(...w.flags));
  const { graph, params, metadata } = w.data();
  assert.equal(graph.nodes.Zold.requires[0].src, 'udb');
  assert.equal(graph.nodes.Zbase.verified, 'udb');
  assert.equal(graph.nodes.Zcurated.verified, 'none', 'UDB does not have it at all');
  assert.equal(params.params.SAME.origin, undefined);
  assert.equal(
    metadata.same.source,
    `https://github.com/${OFFICIAL}/blob/${w.official}/${INST}/same.yaml`,
  );
  assert.equal(metadata.same.source_revision, w.official);
});

test('an official sync names no fork', (t) => {
  const w = forked(t);
  git(w.udb, ['checkout', '-q', '-B', 'main', w.official]);
  succeed(w.sync());
  const { graph, params } = w.data();
  for (const data of [graph, params]) {
    assert.equal(data.sources['udb-fork'], undefined);
    assert.deepEqual(data.generatedFrom, { repo: OFFICIAL, commit: w.official });
  }
  assert.doesNotMatch(w.texts().join(''), /udb-fork/);
  const before = w.texts();
  succeed(w.sync(`--revision=${w.official}`));
  assert.deepEqual(w.texts(), before, 'naming the commit changes nothing');
});

test('a second sync writes the same bytes', (t) => {
  const w = forked(t);
  succeed(w.sync(...w.flags));
  const first = w.texts();
  succeed(w.sync(...w.flags));
  assert.deepEqual(w.texts(), first);
});

test('fork data is refused when the fork is not named', (t) => {
  const w = forked(t);
  refuse(w, [`--revision=${w.official}`], /added|ADDED|Zadded/);
  git(w.udb, ['remote', 'add', 'origin', `https://github.com/${FORK}.git`]);
  git(w.udb, ['update-ref', 'refs/remotes/origin/main', w.fork]);
  refuse(w, [], /someone\/riscv-unified-db.*--fork/);
});

test('a file edited after the commit is refused, not credited to it', (t) => {
  const w = forked(t);
  succeed(w.sync(...w.flags));
  w.write(`udb/${EXT}/Zold.yaml`, extension('Zold'));
  w.write(`udb/${PARAM}/SAME.yaml`, param('SAME', { description: 'Edited.' }));
  w.write(`udb/${INST}/same.yaml`, instruction('same', { description: 'Edited.' }));
  refuse(w, w.flags, /Zold\.yaml|SAME\.yaml|same\.yaml/);
});

test('run-syncs.sh gives every sync both commits, and leaves what they write alone', (t) => {
  const w = forked(t);
  for (const name of ['run-syncs.sh', 'validate-staged.mjs', 'versions.env']) {
    w.write(`integration/${name}`, fs.readFileSync(path.join(root, 'integration', name), 'utf8'));
  }
  w.write(
    'integration/versions.env',
    `UDB_REPO=https://github.com/${OFFICIAL}.git\nUDB_COMMIT=${w.official}\n` +
      `UDB_FORK_REPO=https://github.com/${FORK}.git\nUDB_FORK_COMMIT=${w.fork}\n` +
      'EXPLORER_OFFICIAL_UDB_COMMIT=none\n',
  );
  // The stand-ins below write no catalogue, so none of its extensions can be approved.
  w.write('scripts/udb-discovery-scope.json', '{}');
  const outputs = {
    'sync_udb_extensions.cjs': 'riscv_extensions',
    'seed-dependency-graph.mjs': 'isa-dependency-graph',
    'sync_udb_params.mjs': 'isa-params',
    'sync_instruction_metadata.mjs': 'instruction-metadata',
    'sync-profile-optional.mjs': 'profile-optional',
  };
  for (const [script, output] of Object.entries(outputs)) {
    w.write(
      `scripts/${script}`,
      `import('node:fs').then((fs) =>
        fs.writeFileSync('src/${output}.json', JSON.stringify(process.argv.slice(2).join(' '))));`,
    );
  }
  const run = spawnSync('bash', ['integration/run-syncs.sh', '.', 'udb'], {
    cwd: w.dir,
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  for (const [script, output] of Object.entries(outputs)) {
    if (script === 'sync-profile-optional.mjs') continue; // records no source
    const got = fs.readFileSync(path.join(w.dir, `src/${output}.json`), 'utf8');
    for (const flag of w.flags) assert.ok(got.includes(flag), `${script}: ${got}`);
  }
});

// ---------------------------------------------------------------------------
// The committed data
// ---------------------------------------------------------------------------
const read = (name) => JSON.parse(fs.readFileSync(path.join(root, 'src', `${name}.json`), 'utf8'));
const graph = read('isa-dependency-graph');
const params = read('isa-params');
const metadata = read('instruction-metadata');
const catalogue = Object.values(read('riscv_extensions')).flat();
const pins = Object.fromEntries(
  fs
    .readFileSync(path.join(root, 'integration', 'versions.env'), 'utf8')
    .split('\n')
    .filter((line) => /^\w+=/.test(line))
    .map((line) => line.split(/=(.*)/)),
);
const repoOf = (url) => url.match(/github\.com\/(.+)\.git$/)[1];

/** Everything in a node that names where it came from. */
const cited = (node) =>
  [
    ...['requires', 'requiresOneOf', 'requiresWhen', 'conflicts', 'params'].flatMap((key) =>
      (node[key] ?? []).map((e) => e.src),
    ),
    node.verified,
  ].filter((src) => src === 'udb' || src === 'udb-fork');

/** [record, source, path] for every record that claims a UDB source. */
function claims() {
  const list = [];
  for (const [id, node] of Object.entries(graph.nodes)) {
    for (const src of new Set(cited(node))) list.push([`graph ${id}`, src, `${EXT}/${id}.yaml`]);
  }
  for (const [name, p] of Object.entries(params.params)) {
    list.push([`parameter ${name}`, p.origin ?? 'udb', `${PARAM}/${p.src}`]);
  }
  const linked = [
    ...Object.entries(metadata).map(([name, m]) => [`instruction ${name}`, m.source]),
    ...catalogue.flatMap((e) =>
      Object.entries(e?.csrs ?? {}).map(([name, csr]) => [`${e.id} CSR ${name}`, csr.source]),
    ),
  ];
  for (const [record, url] of linked.filter(([, link]) => link)) {
    const [, repo, commit, file] = url.match(/github\.com\/([^/]+\/[^/]+)\/blob\/(\w{40})\/(.+)$/);
    const src = Object.keys(graph.sources).find(
      (key) => graph.sources[key].repo === repo && graph.sources[key].commit === commit,
    );
    list.push([record, src, file]);
  }
  return list;
}

test('the committed files name the commits in versions.env', () => {
  const official = { repo: repoOf(pins.UDB_REPO), commit: pins.UDB_COMMIT };
  const fork = { repo: repoOf(pins.UDB_FORK_REPO), commit: pins.UDB_FORK_COMMIT };
  for (const { sources, generatedFrom } of [graph, params]) {
    assert.deepEqual({ repo: sources.udb.repo, commit: sources.udb.commit }, official);
    const { repo, commit } = sources['udb-fork'] ?? {};
    assert.deepEqual({ repo, commit }, fork);
    assert.deepEqual(generatedFrom, fork);
  }
});

test('the four extensions only the fork has cite the fork', () => {
  for (const id of ['Smsd', 'Smsdia', 'Smgeien', 'Smijt']) {
    const sources = cited(graph.nodes[id]);
    assert.ok(sources.length > 0, `${id} cites nothing`);
    assert.deepEqual([...new Set(sources)], ['udb-fork'], id);
  }
});

test('every UDB record comes from the commit it cites, compared by contents', (t) => {
  const udb = path.resolve(process.env.UDB_DIR ?? path.join(root, '..', 'riscv-unified-db'));
  const tree = (commit) => {
    try {
      const lines = git(udb, ['ls-tree', '-r', commit, '--', 'spec']).trim().split('\n');
      return new Map(lines.map((l) => [l.split('\t')[1], l.split('\t')[0].split(' ')[2]]));
    } catch {
      return null;
    }
  };
  const official = tree(pins.UDB_COMMIT);
  const fork = tree(pins.UDB_FORK_COMMIT);
  if (!official || !fork) return t.skip('needs a UDB checkout with the official and fork commits');
  const wrong = claims().filter(([, src, file]) => {
    const same = official.has(file) && official.get(file) === fork.get(file);
    return !fork.has(file) || src !== (same ? 'udb' : 'udb-fork');
  });
  assert.deepEqual(wrong, []);
});

test('an exported config names the fork its data came from', () => {
  const { repo, commit } = graph.generatedFrom ?? {};
  const all = catalogue.filter(Boolean);
  for (const format of ['landscape', 'udb', 'riscv-config']) {
    const { yaml } = buildIsaConfigYaml(['RV64I', 'Smijt'], all, { format });
    assert.ok(yaml.includes(`${repo} ${String(commit).slice(0, 12)}`), format);
    assert.ok(yaml.includes(`${OFFICIAL} ${pins.UDB_COMMIT.slice(0, 12)}`), format);
  }
});

test('an official graph is described by its one commit', () => {
  const at = { repo: OFFICIAL, commit: 'a'.repeat(40) };
  assert.equal(
    udbSourceLabel({ sources: { udb: at }, generatedFrom: at }),
    `riscv-unified-db ${'a'.repeat(12)}`,
  );
  assert.equal(udbSourceLabel({}), 'riscv-unified-db unknown');
});
