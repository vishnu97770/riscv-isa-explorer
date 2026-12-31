#!/usr/bin/env node

// Extract instruction prose and ownership from riscv-unified-db without
// touching the hand-maintained encoding dictionary or generated instruction
// encodings. The catalogue remains the allowlist: upstream-only instructions
// are reported, never silently added to the UI.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { attribute, sourceOptions } from './udb-source-links.cjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The first argument that is not a --flag is the UDB checkout; flags such as
// --check and --revision= may come before or after it.
const udbArg = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const udbRoot = path.resolve(udbArg || path.join(root, '..', 'riscv-unified-db'));
const checkOnly = process.argv.includes('--check');
const instRoot = path.join(udbRoot, 'spec', 'std', 'isa', 'inst');
const catalogPath = path.join(root, 'src', 'riscv_extensions.json');
const outputPath = path.join(root, 'src', 'instruction-metadata.json');

if (!fs.existsSync(instRoot)) {
  throw new Error(`Unified DB instruction directory not found: ${instRoot}`);
}

const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
const catalogNames = new Set(
  Object.values(catalog)
    .flat()
    .flatMap((extension) =>
      Object.keys(extension.instructions || {}).map((name) => name.toLowerCase()),
    ),
);

function yamlFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return yamlFiles(target);
    return entry.isFile() && entry.name.endsWith('.yaml') ? [target] : [];
  });
}

const files = yamlFiles(instRoot).sort();
const byName = new Map();
for (const file of files) {
  const instruction = YAML.parse(fs.readFileSync(file, 'utf8'));
  if (instruction?.kind !== 'instruction' || !instruction.name) continue;
  const name = String(instruction.name).toLowerCase();
  if (byName.has(name)) throw new Error(`Duplicate UDB instruction name: ${name}`);
  byName.set(name, { file, instruction });
}

const relativeToUdb = (file) => path.relative(udbRoot, file).split(path.sep).join('/');
const usedFiles = [...catalogNames]
  .filter((name) => byName.has(name))
  .map((name) => relativeToUdb(byName.get(name).file));
const source = attribute({ root: udbRoot, files: usedFiles, ...sourceOptions(process.argv) });
if (source.sources.udb.commit === 'unknown') {
  throw new Error(`${udbRoot} is not a Git checkout; give its commit with --revision=`);
}
const metadata = {};
function extractCompressedFields(encoding) {
  if (!encoding || typeof encoding !== 'object') return null;
  const variant =
    encoding.match?.length === 16
      ? encoding
      : encoding.RV64?.match?.length === 16
        ? encoding.RV64
        : encoding.RV32?.match?.length === 16
          ? encoding.RV32
          : null;
  if (!variant || !Array.isArray(variant.variables) || !variant.variables.length) return null;
  return variant.variables.map((v) => ({
    name: String(v.name),
    location: String(v.location),
  }));
}

for (const name of [...catalogNames].sort((a, b) => a.localeCompare(b))) {
  if (!byName.has(name)) continue;
  const { file, instruction } = byName.get(name);
  const from = relativeToUdb(file);
  const encodingFields = extractCompressedFields(instruction.encoding);
  metadata[name] = {
    long_name: instruction.long_name || '',
    description: typeof instruction.description === 'string' ? instruction.description.trim() : '',
    defined_by: instruction.definedBy || null,
    // Operand template exactly as UDB writes it (`xd, imm(xs1)`); the UI
    // renames UDB's xd/xs1 to the spec's rd/rs1 at display time.
    assembly: typeof instruction.assembly === 'string' ? instruction.assembly.trim() : '',
    ...(encodingFields ? { encoding_fields: encodingFields } : {}),
    // Only `true` is a claim (the Zkt/Zvkt lists). `false` and absent both
    // mean "not guaranteed", so absent is not written.
    ...(instruction.data_independent_timing === true ? { data_independent_timing: true } : {}),
    source: source.link(from),
    source_revision: source.sources[source.origin(from)].commit,
  };
}

const output = `${JSON.stringify(metadata, null, 2)}\n`;
if (checkOnly) {
  const current = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8') : '';
  if (current !== output) {
    console.error('Instruction metadata is stale; run npm run sync:instruction-metadata.');
    process.exitCode = 1;
  }
} else {
  fs.writeFileSync(outputPath, output);
  const missing = [...catalogNames].filter((name) => !byName.has(name)).sort();
  console.log(
    `Wrote ${Object.keys(metadata).length} instruction records from ` +
      `${source.generatedFrom.repo} ${source.generatedFrom.commit}; ` +
      `${missing.length} catalogue mnemonics have no UDB record.`,
  );
  if (missing.length) console.log(`No UDB source: ${missing.join(', ')}`);
}
