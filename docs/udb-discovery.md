# Importing extensions the catalogue lacks

The UDB sync looks up each extension the catalogue already has. One that only
riscv-unified-db (UDB) has was never looked up, so it could not arrive. The sync
now starts with a discovery step that finds those extensions and adds the ones a
person has approved.

## Approving an extension

Add it to `scripts/udb-discovery-scope.json`, then run the sync and the seeder:

```json
{
  "Zfoo": { "category": "z_integer", "csrs": [] },
  "Smfoo": {
    "category": "s_trap",
    "allowDraft": true,
    "url": "https://example.com/spec.pdf",
    "csrs": ["foocsr"]
  }
}
```

| key | meaning |
|---|---|
| `category` | required; a group that exists in `src/riscv_extensions.json` |
| `allowDraft` | `true` to import an extension that is not ratified yet |
| `url` | the specification, when UDB has no https link or a worse one |
| `csrs` | the CSRs it must have, or `[]` when it has none; without this key, a missing CSR file may only be listed |
| `renamedFrom` | the name it had in the catalogue before |
| `removed` | why it leaves the catalogue; the only key of its rule |

```bash
npm run sync:udb -- <path-to-riscv-unified-db> [--dry-run]
node scripts/seed-dependency-graph.mjs --udb <path-to-riscv-unified-db>
```

Then replace the generated `short` and `desc`, and fill in `use`, which UDB has
no equivalent for. Later syncs keep what you write.

## After the import

The list is not only for new extensions. **Keep an extension on it, and every sync
checks it again**, in the catalogue or not. The four extensions that only this fork's
UDB has are on it, so syncing this fork from the official UDB stops.

| what happened in UDB | what the sync does |
|---|---|
| nothing | changes no byte |
| the definition is gone, unreadable, or fails a rule in the table below | stops |
| it requires an extension UDB does not have | stops, in the seeder |
| a CSR in `csrs`, or one the catalogue has, is gone or belongs to another extension | stops |
| it has a CSR that `csrs` does not name | adds it, and lists it under `Check by hand` |

Only a rule can take an extension out or rename it:

```json
{
  "Smgone": { "removed": "withdrawn by its task group" },
  "Smnew": { "category": "s_trap", "csrs": ["foocsr"], "renamedFrom": "Smold" }
}
```

- **A removal** stops while UDB still has the extension. The rule can stay: later syncs
  find nothing to do.
- **A rename** keeps the entry, its place and the text a person wrote. It stops while UDB
  has both names, or while the catalogue does.
- **Both** stop while any extension still requires the old name.

For old links to a renamed extension, add the old name to `RENAMED_EXTENSION_IDS` in
`src/permalinks.js`; the sync reminds you.

An extension that is not on the list is treated as before: the catalogue describes some
that UDB has never had, so a missing file proves nothing.

## How it works

```
UDB ext/*.yaml not in the catalogue
        |
scripts/udb-discovery.cjs  <-  approved list, ISA manual's ratified list
        |
a basic entry: id, desc, url, type
        |
existing sync passes: version, state, date, CSRs
        |
existing seeder and parameter sync: dependencies, parameters
```

`udb-discovery.cjs` only decides: it takes parsed files and returns a plan.
`sync_udb_extensions.cjs` does the reading and writing. No new code reads
dependencies, CSRs or versions, so each still has one parser.

| the extension is | result |
|---|---|
| not on the approved list | named in the sync's output, not added |
| ratified and approved | added |
| development, frozen, public-review or ratification-ready | added only with `allowDraft` |
| nonstandard-released, or in a state we do not know | refused |
| ratified in the ISA manual at a version or state UDB disagrees with | refused |
| in the catalogue already, in any letter case | not added again; checked if it is approved |
| an alias (`I`), or in `UPSTREAM_PHANTOM_EXTENSIONS` | refused |
| in a file with another name, or claimed by two files | refused |
| approved, but not in the UDB checkout | refused |
| without an https link | refused |
| malformed and not approved | a warning; the rest still import |
| malformed and approved, or given an unknown category | the sync stops and writes nothing |

**Refused means the sync stops**: it exits 1, says why, and writes nothing. So does
an approved extension that would arrive incomplete:

| problem | found by |
|---|---|
| it requires an extension UDB does not have | the seeder |
| any CSR file is unreadable, as it could be the new extension's | the extension sync |

`integration/run-syncs.sh` runs all five syncs on a copy in `.cache/udb-sync`. It replaces
the data files only when every sync succeeded and `integration/validate-staged.mjs` found
that they fit together: every catalogue entry and requirement is in the graph, and every
approved extension is there with its CSRs. So a failed run never touches `src/`. If a run
is killed while it replaces the files, the next one first puts the old ones back; until
then `src/` can hold some of each. Run separately, an earlier sync's files stay written.

Some gaps may be correct, so the sync only lists them, under `Check by hand`: a
ratified extension without a ratification date, and one without CSRs whose rule has no
`csrs`. UDB does not say how many CSRs an extension should have, so without `csrs` a file
that is missing looks the same as an extension that has none.

New entries go at the end of their category, sorted by name within one run.

## What the rules rest on

From a specification or schema:

- Names are compared ignoring case: "The ISA names are case insensitive" (ISA
  manual, `src/unpriv/naming.adoc` at `2c955229`, _ISA Extension Naming
  Conventions_, Case Sensitivity).
- The states and the two types are UDB's: `spec_state` in
  `spec/schemas/schema_defs.json` and `type` in `ext_schema.json` at `32b2577c`.

Our own choices, which no specification requires: the approved list, the
categories, asking for `allowDraft`, and refusing `nonstandard-released`.

## Trade-offs

- **An approved list, not every ratified extension.** UDB has listed extensions
  as ratified that no specification defines (#631), so someone should look first.
  The cost is one line per extension.
- **The category is written down, not guessed.** UDB has no such field. Mapping
  each three-letter prefix to its most common category places only 198 of the 219
  current entries correctly.
- **An approved extension that cannot be imported whole stops the sync.** Someone
  asked for it, so leaving it out quietly would be worse than a failed run. The cost:
  one wrong approval holds up the weekly sync until it is corrected or removed.

## Limitations

- **Instructions are not imported.** They are routed by riscv-opcodes tags (see
  #205), so a new entry starts with none.
- **An extension UDB calls ratified but the ISA manual does not list is allowed**,
  because some are ratified in a specification of their own. Check before approving.
- **CSR ownership is the existing pass's.** Where it lists a CSR an extension only
  adds a field to (#880), a new entry gets that too.
- **`src/toolchain-support.json` is synced separately**, and may need regenerating.
- **Extensions that are not on the list are not checked after their import.** Adding all
  of them would need someone to confirm the CSRs of each.
- **A lost CSR has no rule of its own.** If UDB is right, delete it from the catalogue
  entry and from `csrs` by hand.

## Performance

Only files not named after a catalogue entry, and approved ones, are read: 6 of 184 at
UDB `32b2577c`, when the list was empty. Over 15 dry runs each, the sync took 297 ms on average without
discovery and 294 ms with it, which is within noise.
