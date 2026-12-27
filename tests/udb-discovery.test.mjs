/**
 * Importing UDB extensions the catalogue lacks: scripts/udb-discovery.cjs
 * decides, scripts/sync_udb_extensions.cjs applies. Every extension here is
 * made up, so no test depends on what UDB or the catalogue holds today.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import discovery from '../scripts/udb-discovery.cjs';

const { planDiscovery, uncataloguedFiles } = discovery;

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
