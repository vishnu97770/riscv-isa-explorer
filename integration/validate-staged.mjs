/**
 * Whether the data files that the five UDB syncs wrote fit together.
 *
 *   node integration/validate-staged.mjs <folder with src/ and scripts/>
 *
 * run-syncs.sh asks before it publishes them. This is only what must hold for any
 * catalogue; `npm test` checks the committed data in full. Exits 1 with the problems.
 */
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
const problems = [];
const read = (file) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  } catch (err) {
    problems.push(`${file}: ${err.message}`);
    return {};
  }
};
const [catalogue, graph] = [
  'riscv_extensions',
  'isa-dependency-graph',
  'isa-params',
  'instruction-metadata',
  'profile-optional',
].map((name) => read(`src/${name}.json`));
const scopeFile = 'scripts/udb-discovery-scope.json';
const scope = fs.existsSync(path.join(dir, scopeFile)) ? read(scopeFile) : {};

if (!problems.length) {
  // Names are compared as udb-discovery.cjs does, ignoring case.
  const key = (id) => id.toLowerCase();
  const entries = new Map();
  for (const entry of Object.values(catalogue).filter(Array.isArray).flat()) {
    if (entries.has(key(entry.id))) problems.push(`${entry.id} is in the catalogue twice`);
    entries.set(key(entry.id), entry);
  }

  const nodes = graph.nodes ?? {};
  for (const { id } of entries.values()) {
    if (!nodes[id]) problems.push(`${id} is not in the dependency graph`);
  }
  for (const [id, { requires = [], requiresOneOf = [] }] of Object.entries(nodes)) {
    for (const ext of [...requires.map((e) => e.ext), ...requiresOneOf.flatMap((c) => c.options)]) {
      if (!nodes[ext]) problems.push(`${id} requires ${ext}, which is not in the dependency graph`);
    }
  }

  for (const [id, rule] of Object.entries(scope)) {
    const old = rule.removed ? id : rule.renamedFrom;
    if (old && entries.has(key(old))) {
      problems.push(`${old} was removed or renamed, but is still in the catalogue`);
    }
    if (rule.removed) continue;
    const entry = entries.get(key(id));
    if (!entry) problems.push(`${id} is approved, but not in the catalogue`);
    for (const csr of entry ? (rule.csrs ?? []) : []) {
      if (!entry.csrs?.[csr]) problems.push(`${id} has no CSR ${csr}`);
    }
  }
}

for (const problem of problems) console.error(`ERROR: ${problem}`);
if (problems.length) {
  console.error('The new data files do not fit together, so none is published.');
  process.exitCode = 1;
}
