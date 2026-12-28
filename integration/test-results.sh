#!/usr/bin/env bash
# Run the Explorer's tests in the current directory and list every test that
# failed or skipped, to compare with a list in expected/.
#
#   integration/test-results.sh <out dir>
#
# Writes tests.tap and tests.txt there. A failed test does not fail this script:
# the caller decides by comparing tests.txt. It fails when the run has no summary.
# UDB_DIR and UDB_PYTHON say which riscv-unified-db is used, as for `npm test`.
set -uo pipefail

out=${1:?}
mkdir -p "$out"
# The page tests keep every page open, and can need more memory than Node's default.
NODE_OPTIONS=--max-old-space-size=4096 node --test --test-reporter=tap tests/*.test.mjs \
  >"$out/tests.tap"
{
  sed -nE 's/^not ok [0-9]+ - /FAIL  /p' "$out/tests.tap"
  sed -nE 's/^ok [0-9]+ - (.*) # SKIP ?(.*)/SKIP  \1  [\2]/p' "$out/tests.tap"
} | LC_ALL=C sort >"$out/tests.txt"
grep -E '^# (tests|pass|fail|skipped) ' "$out/tests.tap"
