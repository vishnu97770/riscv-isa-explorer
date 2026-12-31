# The four target extensions, imported from nothing

This runs the pipeline in [udb-discovery.md](udb-discovery.md) on **Smsd, Smsdia,
Smgeien and Smijt**. It starts from the official Explorer's data, where three of them are
missing and Smsdia has only a hand-written entry, and ends with the data this fork ships.

**This is a demonstration in a fork.** The four are not ratified. Their UDB definitions
come from a fork of riscv-unified-db, not from the official database. Nothing here is
published, and nothing here claims the extensions: others are working on some of them
upstream.

## Run it

```bash
git clone https://github.com/vishnu97770/riscv-unified-db.git ../riscv-unified-db
npm ci
node integration/demo-target-extensions.mjs ../riscv-unified-db demo-report
```

It takes about 10 seconds, works on copies in a temporary directory, and exits 1 if any
result differs from the expected one. The commits it uses are in
`integration/versions.env`. CI runs it in `experimental-extensions.yml`, and keeps the
output and the report as the artifact `target-extensions-demo`.

## What it does

1. Takes `src/` from the official Explorer at `EXPLORER_OFFICIAL_COMMIT`, removes the
   four, and runs `integration/run-syncs.sh` once. That is the command the weekly
   workflow runs. Nobody edits the generated JSON.
2. Runs it again. Every byte must stay the same.
3. Repeats step 1 with the official Smsdia entry left in place. The facts must be the
   same, and the text a person wrote must stay.
4. Breaks one UDB file at a time, for the first sync, the second and the last. Each run
   must fail, say why, and leave `src/` exactly as it was.

The report folder gets `original.json` and `generated.json`: the facts about the four,
and a hash of each file in `src/`, before and after.

## Output

Recorded on 2026-12-31:

```text
Official Explorer 2cf9b3ff, UDB fork 492c1ddd

Before:
  Smsd: absent
  Smsdia: absent
  Smgeien: absent
  Smijt: absent

After one sync:
  Smsd: 0.9.0 frozen
    requires    Sm
    CSR         msdcfg 0x74e: SIDN 5-0
    parameters  none
  Smsdia: 0.9.0 frozen
    requires    Smsd
    CSR         msideie 0x74f: ENABLE 63-0
    CSR         msideieh 0x75f: ENABLE 31-0
    CSR         msideip 0xf4f: PENDING 63-0
    CSR         msideiph 0xf5f: PENDING 31-0
    parameters  NUM_SUPERVISOR_INTERRUPT_DOMAINS
  Smgeien: 0.9.0 frozen
    requires    H, Smaia, Smsdia
    CSR         mgeien 0x74d: A 0, GIF 31-1 (rv32) or 63-1 (rv64)
    parameters  MGEILEN
  Smijt: 0.8.0 development
    requires    nothing
    CSR         mijt 0x307: BASE 31-6 (rv32) or 63-6 (rv64), SHAMT 1-0
    parameters  MIJT_BASE_ALIGNMENT, MIJT_SHAMT_LEGAL_VALUES
  the same as the data committed in this repository
  every CSR links to its file at the pinned UDB commit
  the curated text of the other 215 entries is unchanged

After a second sync: every byte the same
With the official Smsdia entry kept: the same facts, and its own text

Broken inputs:
  Smgeien requires an unknown extension (sync 2 of 5): exit 1, src/ unchanged
    ERROR: Smgeien requires Smnotreal, which this UDB checkout does not have
  the CSR of Smijt belongs to another extension (sync 1 of 5): exit 1, src/ unchanged
    ERROR: Smijt: UDB gives it no CSR mijt, which the approved list expects
  a profile is unreadable (sync 5 of 5): exit 1, src/ unchanged
    sync-profile-optional.mjs failed

Every result is as expected.
```

## What it does not show

- That the definitions are right. The fork's notes and tests in riscv-unified-db are
  about that.
- That a real processor behaves this way. The Explorer describes extensions; it does not
  run them.
- That the approved list was discovered. A person adds each extension to
  `scripts/udb-discovery-scope.json`, on purpose.
