# Reproducing the UDB and ISA Explorer integration

This fork's catalogue has four extensions that official riscv-unified-db (UDB)
does not have: Smsd, Smsdia, Smgeien and Smijt. This directory rebuilds the UDB
they need, and tests official data and experimental data separately.

**The experimental track is not an upstream result.** It passes against UDB plus
four patches that upstream has not accepted. Against official UDB, this fork's
Explorer fails; the `cross` track shows exactly how.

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
| UDB | `32b2577c` | official; the commit both Explorer revisions record |
| UDB, experimental | `b2131601` | the same commit plus `patches/` |
| Explorer, official | `62c32fe3` | official `main`, 2026-12-23 |
| Explorer, fork | `01fc2ee4` | this fork, when Smijt was added; later commits on `main` are not tested here |
| ISA manual | `2c955229` | the commit in `src/isa-manual-status.json` |

UDB's tools come from its own `mise.toml`, `.python-version` and `uv.lock` at that
commit, and the Explorer's packages from `package-lock.json`. The script sets a
fixed committer, so the patched UDB has the same commit id everywhere and is
checked against it.

## The Smsd dependency

| patch | author | source |
|---|---|---|
| `0001-smsd.patch` | **Tuhin Mondal** | commit `d9c59106` of riscv-unified-db pull request 3035, open and waiting for review on 2026-12-27 |
| `0002-smsdia.patch` | V Vishnu | `5b590a1c` in vishnu97770/riscv-unified-db |
| `0003-smgeien.patch` | V Vishnu | `8a28374a`, same fork |
| `0004-smijt.patch` | V Vishnu | `969ddb61`, same fork |

Each is an unmodified `git format-patch`, so its author, date and sign-off survive.
Smsd is not our work. It is a patch rather than a branch reference so that this
still runs if that pull request is rebased or closed.

Smsdia requires Smsd, and Smgeien requires Smsdia, Smaia and H. The Supervisor
Domains specification does not state the first one outright: it is our reading,
because `msdcfg`, which Smsd defines, holds the `SIDN` field Smsdia uses.

Without Smsd, UDB cannot load the other two:

```
Error: no version catalog for extension 'Smsd'
```

`validate idl` and `validate encodings` stop with that error, but `validate data`
passes, so a data check alone does not find the problem. The step
`missing-smsd-is-refused` applies the patches without Smsd and requires this error.
The `main` branch of the UDB fork is in that state at `55a03905`: it has Smsdia and
Smgeien, but not Smsd.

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
| UDB refuses the patches without Smsd | | yes | |
| Explorer: the five UDB syncs give back the committed data | yes | yes | recorded by its tests |
| Explorer: `sync:check`, build, lint, full test suite | yes | yes | yes |
| `samples.json` through `riscv-udb validate cfg` | | yes | yes, all rejected |
| Every profile, and each extension on RV32I and RV64I, through UDB | yes | yes | yes |

The last step fills parameters mechanically, so most of its configurations are
invalid for their *values*; it looks for structural faults, as the Explorer's own
workflow does. `samples.json` covers the other half: RV32 and RV64 configurations
for each of the four extensions, with deliberate values UDB must accept, and two it
must reject for a named parameter.

`expected/` records which tests fail or skip and what the export check reports. A
result that differs fails the step, so a new skip is noticed like a new failure. Only
`cross` may record failures; the script refuses them on the other two.

## How the baselines differ

From a clean run on 2026-12-28 (Linux x86-64, empty caches, `JOBS=8`). All three
tracks took 33 minutes and 2.5 GB:

| | official | experimental | cross |
|---|---|---|---|
| UDB's checks | pass | pass | same UDB as official |
| Explorer tests passed / failed / skipped | 1077 / 0 / 3 | 1073 / 0 / 11 | 1078 / **3** / 3 |
| Exports checked | 434 | 444 | 444 |
| New structural failures | 0 | 0 | **72** |
| Structural failures upstream's baseline accepts | 14 | 14 | 12 |
| Samples valid / rejected as intended | | 8 / 2 | 0 / all 10 rejected |

A `PASS` line on `cross` means the failures are the recorded ones, not that there are
none.

What `cross` shows about this fork:

- **Three tests fail**, because UDB does not define the `mijt` and `mgeien` CSRs or
  the requirements of Smsd, Smsdia and Smgeien. The third, "the graph matches
  upstream", skips itself when UDB is not on a branch called `main`, which is how CI
  checks it out.
- **The effect is wider than four extensions.** The fork's `MTVEC_MODES` accepts mode
  3, which only Smijt defines. 38 configurations that turn every option on get it, 34
  of them without Smgeien or Smijt, and 8 are standard profiles. Official UDB rejects
  the value.
- **Two source links are wrong.** The catalogue links `mijt` and `mgeien` to official
  UDB at `32b2577c`, where those files do not exist.

What a clean experimental run does not show:

- **Eight tests skip** that run on official, because the patched UDB is not at the
  pinned commit. The step `explorer-syncs` replaces the most important one: it runs
  all five syncs on the patched UDB and requires the committed files back, once the
  patched commit id is replaced by the official one the fork records.
- UDB's own test suite (`mise run test`), its lint, and the checks of its other
  configurations are not run.
- Three tests that need a RISC-V clang skip on every track.
- It has been run on Linux x86-64 only.
- Two versions float: mise itself, and Python's patch release, since UDB asks for 3.15.
  The recorded run used Python 3.15.3.

## Changing a pin

When upstream accepts Smsd, move `UDB_COMMIT` past it, delete `0001-smsd.patch` and
rebase the others. After any change to the patches, put the new commit id in
`UDB_EXPERIMENTAL_COMMIT` (the first line of the `apply-patches` log), then:

```bash
UPDATE_EXPECTED=1 integration/reproduce.sh all
git diff integration/expected      # every line is a change to explain
```
