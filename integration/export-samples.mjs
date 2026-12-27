#!/usr/bin/env node
/**
 * Export the configurations in samples.json with an Explorer checkout's own UDB
 * exporter, using the parameter values given there.
 *
 *   node integration/export-samples.mjs <explorer checkout> <out dir>
 *
 * The export-check matrix fills parameters mechanically, so most of its
 * configurations are invalid for their values. These have deliberate values, so
 * UDB should accept each one, or reject it where samples.json says it must.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [explorer, outDir] = process.argv.slice(2).map((p) => path.resolve(p));
if (!outDir) {
  console.error('usage: export-samples.mjs <explorer checkout> <out dir>');
  process.exit(2);
}
const load = (file) => import(pathToFileURL(path.join(explorer, file)));
const YAML = createRequire(path.join(explorer, 'package.json'))('yaml');
const { buildIsaConfigYaml } = await load('src/exportUtils.js');
const { resolveSelection } = await load('src/isaGraph.js');
const { fillUdbConfig } = await load('scripts/udb-validate/fill.mjs');

const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const catalogue = Object.values(json(path.join(explorer, 'src/riscv_extensions.json'))).flat();
const known = new Set(catalogue.map((e) => e.id));

fs.mkdirSync(outDir, { recursive: true });
for (const [name, sample] of Object.entries(json(new URL('samples.json', import.meta.url)))) {
  const { resolved, conflicts } = resolveSelection({
    selected: sample.select,
    base: sample.select[0],
  });
  if (conflicts.length) throw new Error(`${name}: ${JSON.stringify(conflicts)}`);
  const ids = resolved.filter((id) => known.has(id));
  const { yaml } = buildIsaConfigYaml(ids, catalogue, {
    format: 'udb',
    paramChoices: sample.params,
  });
  const { doc, unfilled } = fillUdbConfig(YAML.parse(yaml), name);
  if (unfilled.length) throw new Error(`${name}: no value for ${unfilled.join(', ')}`);
  // A value the exporter dropped would leave the sample testing something else.
  for (const [param, value] of Object.entries(sample.params)) {
    if (JSON.stringify(doc.params[param]) !== JSON.stringify(value)) {
      throw new Error(`${name}: the export has ${param} = ${JSON.stringify(doc.params[param])}`);
    }
  }
  fs.writeFileSync(path.join(outDir, `${name}.yaml`), YAML.stringify(doc));
}
