# Where UDB data says it came from

Data synced from riscv-unified-db (UDB) names a repository, a full commit and a path. They
must lead to the file the data was read from.

| file in `src/` | how a record names its source |
|---|---|
| `riscv_extensions.json` | each CSR has a `source` link |
| `instruction-metadata.json` | each instruction has a `source` link and its commit |
| `isa-dependency-graph.json` | `src` (or `verified`) is a key of `sources` |
| `isa-params.json` | `origin` is a key of `sources`; without one it is `udb` |
| `profile-optional.json` | not recorded |

In the graph and the parameters, `sources.udb` is the official baseline,
`sources.udb-fork` is the fork's commit, if there is one, and `generatedFrom` is the one
the sync read. The page exports and the pocket guide name both commits.

An official sync needs no options, and links to the checkout's commit:

```bash
node scripts/sync_udb_extensions.cjs ../riscv-unified-db
```

To sync from an experimental fork, name the official commit it is based on, and the
fork's own commit. Both must be pushed, and both must be in the checkout:

```bash
node scripts/sync_udb_extensions.cjs ../riscv-unified-db \
  --revision=<official commit> --fork=<owner>/riscv-unified-db@<fork commit>
```

`seed-dependency-graph.mjs`, `sync_udb_params.mjs` and `sync_instruction_metadata.mjs` take
the same two options, and `integration/run-syncs.sh` passes them to all four.

`scripts/udb-source-links.cjs` compares each file with those commits:

| the file as read is | link |
|---|---|
| the same in the official commit | the official repository |
| otherwise, the same in the fork commit | the fork |
| in neither, with `--fork` | none; the sync stops and writes nothing |
| in neither, without `--fork` | removed, with a warning |

That is for CSRs. The other three syncs stop and write nothing when a file is in neither
commit, or when a commit below cannot be used.

Checking that a link opens is not enough. GitHub also serves a fork's commits under the
official repository's address, and a file the fork changed exists in both.

## Commits

- Only a full 40-digit commit becomes a link. For a branch, a tag, a short commit or one
  the checkout does not have, the sync warns, writes no links and leaves existing ones.
- The same happens for a commit that is only on a fork's fetched branches. If no fetched
  branch has it, for example before it is pushed, the sync cannot tell.
- The sync does not use the network, so it cannot tell whether a commit was pushed.
- Without Git data, nothing can be compared. A full `--revision` is then taken as given,
  and `--fork` is refused. A copy inside another repository counts as having no Git data.

## Not covered

- **A record is credited as a whole file.** If the fork changes one line of a parameter,
  all of that parameter cites the fork.
- **An extension's own catalogue entry has no source field.** Its node in the graph says
  where UDB's definition came from.
- **`profile-optional.json` names no source.** It is a plain list for each profile.
- **The links on the instruction pages are labelled "Unified DB"** for a fork's file too.
