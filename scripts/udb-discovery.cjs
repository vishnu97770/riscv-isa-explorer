/**
 * Deciding which UDB extensions the catalogue lacks may be imported.
 *
 * The UDB sync looks up the ids the catalogue already has, so an extension
 * only UDB has could never arrive. This finds those, and lets one in only when
 * scripts/udb-discovery-scope.json names it: being in UDB is not enough, since
 * UDB has carried extensions no specification defines (#631), and UDB has no
 * notion of our categories, which cannot be told from a name.
 *
 * Pure: takes parsed files and returns a plan, and touches no disk. It leaves
 * version, state and ratification date to the reconcile in udb-status.cjs, and
 * CSRs, parameters and dependencies to the passes that own them.
 */

const { manualVersions, pickVersion, reconcileStatus } = require('./udb-status.cjs');

// The states in UDB's schema_defs.json spec_state, less nonstandard-released:
// that one is not a RISC-V standard, and the catalogue has no way to say so.
const DRAFT_STATES = new Set(['development', 'frozen', 'public-review', 'ratification-ready']);
const TYPES = new Set(['unprivileged', 'privileged']);
// What tests/data-integrity.test.mjs accepts in the catalogue.
const VERSION = /^\d+\.\d+(\.\d+)?$/;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const oneLine = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// ISA names are case insensitive (ISA manual, ISA Extension Naming Conventions).
const key = (id) => String(id).toLowerCase();
const stem = (file) => file.replace(/\.yaml$/, '');

const catalogueIds = (catalogue) =>
  Object.values(catalogue)
    .filter(Array.isArray)
    .flat()
    .filter((entry) => entry?.id)
    .map((entry) => entry.id);

/** The YAML files among `names` that are not named after a catalogue entry, sorted. */
function uncataloguedFiles(names, catalogue) {
  const known = new Set(catalogueIds(catalogue).map(key));
  return names.filter((n) => n.endsWith('.yaml') && !known.has(key(stem(n)))).sort(byName);
}

/** Why a file is not a usable extension definition, or null. */
function malformed({ doc, error }) {
  if (error) return `could not be parsed: ${error}`;
  if (!isObject(doc)) return 'is not a mapping';
  if (doc.kind !== 'extension') return `has kind "${doc.kind}", not "extension"`;
  if (typeof doc.name !== 'string' || !doc.name) return 'has no name';
  if (!oneLine(doc.long_name)) return 'has no long_name';
  if (!TYPES.has(doc.type)) return `has an unknown type "${doc.type}"`;
  if (!Array.isArray(doc.versions) || !doc.versions.length || !doc.versions.every(isObject)) {
    return 'has no usable versions list';
  }
  const { version } = pickVersion(doc.versions);
  return VERSION.test(String(version)) ? null : `has a malformed version "${version}"`;
}

/** What is wrong with the approved list, as messages. */
function scopeErrors(scope, catalogue) {
  if (!isObject(scope)) return ['the approved list must be an object of extension name -> rule'];
  const errors = [];
  const seen = new Set();
  for (const [id, rule] of Object.entries(scope)) {
    if (seen.has(key(id))) errors.push(`${id}: listed twice`);
    seen.add(key(id));
    if (!isObject(rule)) errors.push(`${id}: its rule must be an object`);
    else if (!Object.hasOwn(catalogue, rule.category) || !Array.isArray(catalogue[rule.category])) {
      errors.push(`${id}: category "${rule.category}" is not in the catalogue`);
    }
  }
  return errors;
}

/** Why a well-formed, listed extension may not be published, or null. */
function refusal({ file, doc }, rule, manualVersion) {
  if (doc.name !== stem(file)) return `${file} names itself "${doc.name}"`;
  const current = pickVersion(doc.versions);
  const { state } = current;
  if (state !== 'ratified' && !DRAFT_STATES.has(state)) return `unsupported state "${state}"`;
  const { held } = reconcileStatus({}, current, manualVersion);
  if (held) return held;
  if (state !== 'ratified' && rule.allowDraft !== true) {
    return `it is ${state}, and the approved list does not set allowDraft: true`;
  }
  if (!/^https:\/\//.test(rule.url ?? current.url ?? '')) {
    return 'UDB gives no https link to its specification; add a url to the approved list';
  }
  return null;
}

function newEntry(doc, rule) {
  const longName = oneLine(doc.long_name);
  return {
    id: doc.name,
    name: doc.name,
    short: longName,
    tags: [],
    desc: longName,
    use: '',
    url: rule.url ?? pickVersion(doc.versions).url,
    instructions: {},
    long_name: longName,
    type: doc.type,
  };
}

/**
 * Plan the import.
 *
 *   files         [{ file, doc } | { file, error }] for uncataloguedFiles()
 *   scope         the approved list: { id: { category, allowDraft?, url? } }
 *   catalogue     { category: [entry] }, not modified
 *   excluded      { id: reason } never to import: aliases, unspecified names
 *   manualStatus  src/isa-manual-status.json, which outranks UDB
 *
 * Returns { additions: [{ category, entry }], refused: [{ id, reason }],
 * unlisted: [{ id, state, version }], warnings, errors }, each sorted. Any
 * error means the sync must stop, so there are then no additions.
 */
function planDiscovery({ files, scope, catalogue, excluded = {}, manualStatus = {} }) {
  const plan = { additions: [], refused: [], unlisted: [], warnings: [], errors: [] };
  plan.errors.push(...scopeErrors(scope, catalogue));
  if (plan.errors.length) return plan;

  const sorted = files.toSorted((a, b) => byName(a.file, b.file));
  const known = catalogueIds(catalogue);
  const knownKeys = new Set(known.map(key));
  const excludedReason = new Map(Object.entries(excluded).map(([id, why]) => [key(id), why]));
  const listed = new Set(Object.keys(scope).map(key));
  const manual = manualVersions(manualStatus, [...known, ...Object.keys(scope)]);
  const claims = ({ file, doc }, id) => key(stem(file)) === id || key(doc?.name ?? '') === id;

  for (const [id, rule] of Object.entries(scope).sort(([a], [b]) => byName(a, b))) {
    if (knownKeys.has(key(id))) continue;
    const refuse = (reason) => plan.refused.push({ id, reason });
    const found = sorted.filter((f) => claims(f, key(id)));
    if (excludedReason.has(key(id))) refuse(excludedReason.get(key(id)));
    else if (!found.length) refuse('not in this UDB checkout');
    else if (found.length > 1) {
      refuse(`more than one file claims it: ${found.map((f) => f.file).join(', ')}`);
    } else {
      const problem = malformed(found[0]);
      const reason = problem ? null : refusal(found[0], rule, manual.get(key(id)));
      if (problem) plan.errors.push(`${found[0].file} ${problem}`);
      else if (reason) refuse(reason);
      else plan.additions.push({ category: rule.category, entry: newEntry(found[0].doc, rule) });
    }
  }

  for (const found of sorted) {
    const id = stem(found.file);
    if (listed.has(key(id)) || excludedReason.has(key(id))) continue;
    const problem = malformed(found);
    if (problem) {
      plan.warnings.push(`${found.file} ${problem}`);
      continue;
    }
    const { state, version } = pickVersion(found.doc.versions);
    plan.unlisted.push({ id, state, version: String(version) });
  }

  if (plan.errors.length) plan.additions = [];
  return plan;
}

module.exports = { planDiscovery, uncataloguedFiles };
