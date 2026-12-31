# A run of the UDB discovery pipeline

This shows the pipeline in [udb-discovery.md](udb-discovery.md) on a real extension,
and what it does when an import cannot be complete.

The extension is **Ssqosid** (Quality-of-Service Identifiers). It is ratified, and
official riscv-unified-db (UDB) has it, so nothing here proposes or claims a new
extension. The catalogue has it too: the demo removes it from a copy, imports it
again, and compares the result with the committed data. The copy has its
own approved list, with only Ssqosid on it.

## Run it

```bash
git clone https://github.com/vishnu97770/riscv-unified-db.git ../riscv-unified-db
npm ci
node integration/demo-discovery.mjs ../riscv-unified-db
```

It works on copies in a temporary directory and takes about 15 seconds. It exits 1 if
any result differs from the expected one. For each case, the demo:

1. copies the Explorer, and removes Ssqosid from the catalogue, the dependency graph
   and the parameters;
2. writes `{ "Ssqosid": { "category": "s_interrupt" } }` to
   `scripts/udb-discovery-scope.json`;
3. checks UDB out at `UDB_FORK_COMMIT`, and breaks one file for the incomplete cases;
4. runs `integration/run-syncs.sh . <udb>`, which is what the weekly workflow runs.

Nobody edits the generated JSON after step 1.

## Output

Recorded on 2026-12-31 with UDB at `15ca377b`:

```text
Before:
  catalogue   absent
  CSRs        none
  requires    not in graph
  parameters  none
After the first run:
  catalogue   1.0.0 ratified 2024-06
  CSRs        srmcfg 0x181 (RCID, MCID)
  requires    S
  parameters  MCID_WIDTH, MSTATEEN0_SRMCFG_TYPE, RCID_WIDTH
  the same CSRs, dependencies and parameters as the committed data
After the second run: every byte the same
  063a5154cb70  src/riscv_extensions.json
  0417417e6b6a  src/isa-dependency-graph.json
  4d39ed25ed68  src/isa-params.json
  e0b255a3a2f4  src/instruction-metadata.json
  4ed96c8db77c  src/profile-optional.json

Incomplete imports:
  definition missing: exit 1, nothing written
    ERROR: Ssqosid: not in this UDB checkout
  definition unreadable: exit 1, nothing written
    ERROR: Ssqosid.yaml could not be parsed
  state misspelled: exit 1, nothing written
    ERROR: Ssqosid: unsupported state "ratifed"
  no link: exit 1, nothing written
    ERROR: Ssqosid: UDB gives no https link
  unknown requirement: exit 1, nothing written
    ERROR: Ssqosid requires Znotreal
  CSR unreadable: exit 1, nothing written
    ERROR: could not read a CSR from spec/std/isa/csr/Ssqosid/srmcfg.yaml
  parameter unreadable: exit 1, nothing written
    MCID_WIDTH.yaml: unparseable (Flow sequence in block collection must be sufficiently indented and end with a ] at line 2, column 1:
  no ratification date: exit 0, imported
    Ssqosid: ratified, but UDB gives no ratification date
  CSR file missing: exit 0, imported
    Ssqosid: no CSRs found

Every result is as expected.
```

## What it does not show

- **Some text stays basic.** `short` and `desc` are UDB's `long_name`, `use` is empty,
  and the link is UDB's. The committed entry has better ones, written by a person.
- **Instructions are not imported**; Ssqosid has none.
- **A missing CSR file is only listed**, because the demo's rule has no `csrs`. With it,
  the sync stops ([udb-discovery.md](udb-discovery.md)).
- **The parameter sync does not depend on the approved list.** It copies every UDB
  parameter, so it restores these three with or without the import.
