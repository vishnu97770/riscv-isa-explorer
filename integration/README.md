# Reproducing the UDB and ISA Explorer integration

This fork's catalogue has four extensions that official riscv-unified-db (UDB)
does not have: Smsd, Smsdia, Smgeien and Smijt. This directory rebuilds the UDB
they need, and tests official data and experimental data separately.

**The experimental track is not an upstream result.** It passes against a UDB fork
with four extensions that upstream has not accepted. Against official UDB, this
fork's Explorer fails; the `cross` track shows exactly how.

[TEST_MATRIX.md](TEST_MATRIX.md) lists what is tested for each extension, and what is not.

## In CI

Official UDB does not have the four extensions, so CI in this fork uses the UDB fork at the
pinned commit:

- `ci.yml`, `build-and-test`: the Explorer's full test suite, and the five UDB syncs, which
  must give back the committed files.
- `udb-validate.yml`: the export matrix.
- `experimental-extensions.yml`, `udb`: the fork's specification tests for Smsdia, Smgeien
  and Smijt, and `samples.json` through UDB's own validator.
- `official-compatibility.yml`, `baseline`: the official Explorer with the official UDB commit
  its data records. No test may fail, and only the known ones may skip.
- `official-compatibility.yml`, `official-udb`: the full suite against **official** UDB. It
  passes when the failures and skips are exactly those in `expected/cross.tests.txt`, so
  green here does not mean that official UDB accepts this fork. It also runs the tests
  that need the exact official commit, which skip in `ci.yml`.

The weekly `sync-udb-extensions.yml` reads the newest `main` of the UDB fork, not official UDB,
which would delete the four extensions. `pin-udb.sh` writes the commits it read to `versions.env`,
and `run-syncs.sh` runs the five syncs. Its pull request does not update the results in `expected/`:
record them again with a full run.

Two more differences from upstream: `modern-march` runs on Linux, because this fork gets no
macOS runner, and `deploy` runs only in the official repository.

Pull requests before this change have a red `build-and-test` and `report`: both compared
this fork with official UDB. CI is a part of the full run below, not a replacement: it does
not check UDB's data and IDL, or the recorded export reports.

## Run it

You need bash 4.4 or later, git, curl and [mise](https://mise.jdx.dev). Ruby,
Node.js, uv and Python do not need to be installed.

```bash
git clone https://github.com/vishnu97770/riscv-isa-explorer.git
cd riscv-isa-explorer
integration/reproduce.sh all          # or: official, experimental, cross
```

Everything is downloaded into a new temporary directory, tools and caches
included, and your own mise, uv, npm and git settings are ignored. The script
prints one line per step and exits 0 only if every step passes. Logs stay in
`<work dir>/<track>/logs`. Give a directory as the second argument to choose where
it works, and set `JOBS` to validate exports in more processes.

Run it on an otherwise idle machine: the Explorer's page tests use fixed waits,
and two of them failed here while another run was using the processor.

## What is pinned

`versions.env` holds every revision:

| | commit | from |
|---|---|---|
| UDB | `e62dde90` | official; the baseline this fork's data records |
| UDB, for the official Explorer | `50af9180` | official; the commit the official Explorer's data records |
| UDB fork | `492c1ddd` | vishnu97770/riscv-unified-db `main`: the first commit above, the four extensions, and fixes to CSR writes and `hip` |
| Explorer, official | `2cf9b3ff` | official `main`; the upstream commit this fork was based on when the results were recorded |
| ISA manual | `2c955229` | the commit in `src/isa-manual-status.json` |

The fork's Explorer is not pinned. `experimental` and `cross` test the commit this
directory is checked out at, without uncommitted changes, so the results in `expected/`
belong to the code beside them.

UDB's tools come from its own `mise.toml`, `.python-version` and `uv.lock` at that
commit, and the Explorer's packages from `package-lock.json`.

## The Smsd dependency

**Smsd is not our work.** Its author is Tuhin Mondal, in upstream pull request 3035, which
was open and waiting for review on 2026-12-27. The UDB fork has it as commit `6de1ba31`,
with its author unchanged.

Smsdia requires Smsd, and Smgeien requires Smsdia, Smaia and H. The Supervisor
Domains specification does not state the first one outright: it is our reading,
because `msdcfg`, which Smsd defines, holds the `SIDN` field Smsdia uses.

Without Smsd, UDB cannot load the other two:

```
Error: no version catalog for extension 'Smsd'
```

`validate idl` and `validate encodings` stop with that error, but `validate data`
passes, so a data check alone does not find the problem. The step
`missing-smsd-is-refused` removes Smsd and requires this error.

## UDB no longer uses Ruby

UDB replaced its Ruby tools with the `riscv-udb` Python package on 2026-12-11
(riscv-unified-db pull request 2938, `ddf5dc0a`). At the pinned commit there is no
`Gemfile`, `./do` or `./bin/regress`, and older instructions that use them do not
work. The Explorer's export check broke for this reason (Explorer issue 801) and was
moved to UDB's Python validator in Explorer pull request 820. The script uses only
the current tools: `mise run setup`, `mise run check:*` and
`uv run riscv-udb validate`.

## What each track runs

| step | official | experimental | cross |
|---|---|---|---|
| UDB schemas and data, CSRs, encodings | yes | yes | same UDB as official |
| UDB IDL and configuration checks: `_`, `rv32`, `rv64` | yes | yes | same UDB as official |
| UDB generated files up to date | yes | yes | same UDB as official |
| UDB refuses Smsdia and Smgeien without Smsd | | yes | |
| UDB's specification tests of the three extensions | | yes | |
| Explorer: the five UDB syncs give back the committed data | yes | yes | recorded by its tests |
| Explorer: `sync:check`, build, lint, full test suite | yes | yes | yes |
| `samples.json` through `riscv-udb validate cfg` | | yes | yes, all rejected |
| Every profile, and each extension on RV32I and RV64I, through UDB | yes | yes | yes |

The last step fills parameters mechanically, so most of its configurations are
invalid for their *values*; it looks for structural faults, as the Explorer's own
workflow does. `samples.json` covers the other half: RV32 and RV64 configurations
for each of the four extensions, with deliberate values. UDB must accept ten of them, and
reject six, each for a named parameter.

`expected/` records which tests fail or skip and what the export check reports. A
result that differs fails the step, so a new skip is noticed like a new failure. Only
`cross` may record failures; the script refuses them on the other two.

## How the baselines differ

From a clean run on 2026-12-29 (Linux x86-64, empty caches, `JOBS=6`). All three
tracks took 37 minutes and 2.5 GB:

| | official | experimental | cross |
|---|---|---|---|
| UDB's checks | pass | pass | same UDB as official |
| Explorer tests passed / failed / skipped | 1091 / 0 / 3 | 1148 / 0 / 11 | 1151 / **4** / 4 |
| Exports checked | 434 | 444 | 444 |
| New structural failures | 0 | 0 | **78** |
| Structural failures upstream's baseline accepts | 14 | 14 | 12 |
| Samples valid / rejected as intended | | 10 / 6 | 0 / all 16 rejected |

A `PASS` line on `cross` means the failures are the recorded ones, not that there are
none.

What `cross` shows about this fork:

- **Four tests fail**, because UDB does not define the CSRs and CSR fields of Smsdia,
  Smgeien and Smijt, or the requirements of Smsd, Smsdia and Smgeien. The repeated-sync test skips.
  Since that run there are six: two tests run the extension sync, which now refuses a UDB
  without the approved extensions ([udb-discovery.md](../docs/udb-discovery.md)).
- **The effect is wider than four extensions.** The fork's `MTVEC_MODES` accepts mode
  3, which only Smijt defines. 38 configurations that turn every option on get it, 34
  of them without Smgeien or Smijt, and 8 are standard profiles. Official UDB rejects
  the value.

What a clean experimental run does not show:

- **Eight tests skip** that run on official, because the UDB fork is not at the
  pinned commit. The step `explorer-syncs` replaces the most important one: it runs
  all five syncs on the UDB fork and requires the committed files back.
- UDB's own test suite (`mise run test`), its lint, and the checks of its other
  configurations are not run.
- Three tests that need a RISC-V clang skip on every track.
- It has been run on Linux x86-64 only.
- Two versions float: mise itself, and Python's patch release, since UDB asks for 3.15.
  The recorded run used Python 3.15.3.

## The discovery demo

`demo-discovery.mjs` imports a real extension that the catalogue lacks, twice, and then
tries nine incomplete ones. [docs/udb-discovery-demo.md](../docs/udb-discovery-demo.md)
has the command and the results. It is not a part of the full run or of CI.

## Changing a pin

When the UDB fork changes, put its new commit in `UDB_FORK_COMMIT` and run the UDB sync, so
that the data files name it too; `docs/udb-source-links.md` has the command. Tests in
`tests/pipeline.test.mjs` and `tests/source-provenance.test.mjs` fail until they agree. When upstream accepts an extension,
move `UDB_COMMIT` past it. Commit, then record the new results:

```bash
UPDATE_EXPECTED=1 integration/reproduce.sh all
git diff integration/expected      # every line is a change to explain
```
