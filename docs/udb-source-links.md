# Where CSR source links point

Each CSR synced from riscv-unified-db (UDB) has a `source` link: a repository, a full
commit and a path. It must open the file the data was read from.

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

`scripts/udb-source-links.cjs` compares each file with those commits:

| the file as read is | link |
|---|---|
| the same in the official commit | the official repository |
| otherwise, the same in the fork commit | the fork |
| in neither, with `--fork` | none; the sync stops and writes nothing |
| in neither, without `--fork` | removed, with a warning |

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

`sync_instruction_metadata.mjs` still writes official links only. `isa-params.json` and
`isa-dependency-graph.json` name one official commit, also when a fork added to them.
