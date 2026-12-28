# Test matrix: Smsdia, Smgeien and Smijt

What is tested for the three experimental extensions, and what is not. The tests are in
two repositories: this one, and the UDB fork `vishnu97770/riscv-unified-db`.

Specifications: Supervisor Domains v0.9, `smsdia.adoc` (Smsdia, Smgeien), and ACLIC v0.21,
`aclic.adoc`, section "Support for interrupt jump table" (Smijt).

## Kinds of test

| Kind         | What a pass means                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------ |
| **Data**     | The catalogue, graph or parameter data has the value the specification gives.                                      |
| **Model**    | UDB accepts or rejects a configuration, or a generated C++ hart reads and writes a CSR, as the specification says. |
| **Page**     | The built page does the right thing when it is clicked, in jsdom. No real browser is used.                         |
| **External** | UDB's own command judges a file the Explorer exported.                                                             |

## Coverage

Numbers are Explorer tests, listed below. Names in code are UDB test files.

| Requirement                                        | Smsdia                 | Smgeien                 | Smijt                  | Kind        |
| -------------------------------------------------- | ---------------------- | ----------------------- | ---------------------- | ----------- |
| In the catalogue, once                             | 1                      | 1                       | 1                      | Data        |
| Version and maturity                               | 1                      | 1                       | 1, `test_smijt.py`     | Data        |
| Required dependencies                              | 2, 3, `test_smsdia.py` | 2, 4, `test_smgeien.py` | 2, 5, `test_smijt.py`  | Data, Model |
| Optional or conditional extensions: there are none | 2                      | 2                       | 2                      | Data        |
| Conditional parameter rules                        | 9                      | 10                      | 11, 12                 | Data        |
| RV32 and RV64                                      | 2, 6, 13, 17, 18       | 2, 6, 10, 13            | 2, 6, 7, 8             | Data, Page  |
| CSR address, width and fields                      | 13, `test_smsdia.py`   | 7, `test_smgeien.py`    | 7, `test_smijt.py`     | Data        |
| CSR behavior in a generated hart                   | `tests/hart/smsdia`    | `tests/hart/smgeien`    | **none**               | Model       |
| Legal and illegal parameter values                 | 14, `test_smsdia.py`   | 10, `test_smgeien.py`   | 8, 11, `test_smijt.py` | Data, Model |
| Automatic selection in the builder                 | 15                     | 15                      | 15                     | Page        |
| Exported UDB configuration                         | 6                      | 6                       | 6, 12                  | Data        |
| Export accepted or rejected by UDB                 | `samples.json`         | `samples.json`          | `samples.json`         | External    |
| Repeated sync, curated text kept                   | 16                     | 16                      | 16                     | Data        |

| #   | File                          | Test                                                                                      |
| --- | ----------------------------- | ----------------------------------------------------------------------------------------- |
| 1   | `tests/udb-status.test.mjs`   | the experimental extensions have the version and state of their specifications            |
| 2   | `tests/isa-graph.test.mjs`    | Smsdia, Smgeien and Smijt resolve to exactly what they need on RV32 and RV64              |
| 3   | `tests/isa-graph.test.mjs`    | Smsdia brings in Smsd and Sm, each edge cited to UDB                                      |
| 4   | `tests/isa-graph.test.mjs`    | Smgeien brings in Smsdia, Smaia and H, and what they need                                 |
| 5   | `tests/isa-graph.test.mjs`    | Smijt is in the catalogue and needs no other extension                                    |
| 6   | `tests/export.test.mjs`       | the UDB export of Smsdia, Smgeien and Smijt names each extension it needs, with a version |
| 7   | `tests/csr-fields.test.mjs`   | mgeien and mijt have the address, width and fields of their specifications                |
| 8   | `tests/param-model.test.mjs`  | Smijt takes a table alignment and shift amounts that fit mijt                             |
| 9   | `tests/param-model.test.mjs`  | mideleg bit 14 (MSDEI) can be delegated only with Smsdia                                  |
| 10  | `tests/param-model.test.mjs`  | MGEILEN fits GIF and is the largest GEILEN of the supervisor interrupt domains            |
| 11  | `tests/param-model.test.mjs`  | mtvec offers interrupt jump table mode exactly when Smijt is selected                     |
| 12  | `tests/export.test.mjs`       | the UDB export marks mtvec modes that do not match Smijt as invalid                       |
| 13  | `tests/csr-fields.test.mjs`   | Smsdia has its four CSRs, and MSDEI is bit 14 of the interrupt CSRs                       |
| 14  | `tests/param-model.test.mjs`  | Smsdia takes 1 to 64 supervisor interrupt domains                                         |
| 15  | `tests/render-smoke.test.mjs` | adding Smsdia, Smgeien or Smijt on the page adds and locks what each one needs            |
| 16  | `tests/sync-tooling.test.mjs` | a repeat sync from the experimental UDB changes nothing, and keeps curated text           |
| 17  | `tests/csr-layout.test.mjs`   | a CSR is offered for RV64 by its UDB condition, not by its width                          |
| 18  | `tests/render-views.test.mjs` | msideiph and msideieh are shown as RV32 only, msideip and msideie are not                 |

`tests/coverage-map.test.mjs` fails when a test named here does not exist.

## Not covered

- **Taking an interrupt through the Smijt table.** The UDB model has no `mtvec` mode 3 path,
  so nothing checks the table read, the vectoring bit, the address mask or a fault on the read.
- **Writes to `mijt`.** Its write rules are type-checked, not run in a hart.
- **Bit 53 of `mstateen0`,** which ACLIC v0.21 defines for Smstateen. UDB does not have it.
- **Real hardware, QEMU, Spike and Sail.** Nothing here runs on them.
- **Real browsers.** The page tests use jsdom, which has no layout.
- **Test 16 in `ci.yml`.** It needs a UDB with these extensions, so it runs only in
  `experimental-extensions.yml`, which uses the UDB fork.
- **The hart tests in CI.** They need a C++ toolchain and are run by hand in the UDB fork.

## Our reading, not the specification's words

- Smsdia requires Smsd, because `msdcfg.SIDN` is a field of a CSR that Smsd defines.
- Smijt must offer `mtvec` mode 3. The text says that it adds the mode.

## Each new test fails without what it protects

Tests 1, 2, 6, 7, 8, 12, 15 and 16 were added together. All eight fail on the data from before
these extensions were added (upstream commit `2cf9b3f`). Tests 17 and 18 came later, and
fail on the code and data from before CSRs kept their UDB condition (`40a5a41`). Then one thing at a time was broken in
a copy. Only the first row is a bug that existed; the others protect data that was right.

| Broken on purpose                                                                 | Tests that failed |
| --------------------------------------------------------------------------------- | ----------------- |
| Smijt version `0.21.0`, as it was                                                 | 1, 6, 16          |
| Smgeien state `development`                                                       | 1, 16             |
| `mgeien` address; `mijt` length; `mijt.BASE` on RV64                              | 7, 16 each        |
| `MIJT_BASE_ALIGNMENT` allows 32, or 2^32 on RV32; empty `MIJT_SHAMT_LEGAL_VALUES` | 8 each            |
| Smgeien without H; Smsdia without Smsd                                            | 2, 6, 15 each     |
| Smsdia also requires Smaia; H requires Smsdia                                     | 2 each            |
| Either half of the `MTVEC_MODES` rule for Smijt removed                           | 12 each           |
| `msideie` field bits edited by hand                                               | 16                |
| The sync overwrites curated text, of these or of another extension                | 16 each           |
| UDB's RV32 condition ignored, lost, or guessed from the CSR's width               | 17, 18 each       |
| The "RV32 only" label removed from the CSR details                                | 18                |
