#!/usr/bin/env bash
# Export samples.json from an Explorer checkout and give each file to UDB's own
# validator, which must return the verdict samples.json states.
#
#   integration/check-samples.sh <explorer> <riscv-unified-db> <out dir> [unknown]
#
# With "unknown", UDB must refuse every sample instead, because it does not have
# the extensions. Needs node, and UDB's environment in <riscv-unified-db>/.venv.
# JOBS sets how many files are validated at once (default 4).
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
explorer=${1:?} udb=${2:?} out=${3:?} mode=${4:-}
validator=$udb/.venv/bin/riscv-udb
[ -x "$validator" ] || {
  echo "no UDB environment: $validator" >&2
  exit 2
}

sample() { # <name> <expected verdict>
  local output status
  output=$("$validator" validate cfg -c "$out/$1.yaml" 2>&1)
  status=$?
  echo "== $1: expected $2, exit $status"
  echo "$output"
  if [ "$mode" = unknown ]; then
    # Mode 3 without Smijt names only extensions that UDB has: the value is refused.
    # shellcheck disable=SC2016
    [ $status -ne 0 ] &&
      grep -qE 'Extension .* does not exist|Parameter `MTVEC_MODES` ' <<<"$output"
  elif [ "$2" = valid ]; then
    [ $status -eq 0 ]
  else
    [ $status -ne 0 ] &&
      grep -qE "Parameter \`$2\` (requires|value .* is outside its declared domain)" <<<"$output"
  fi
}

rm -rf "$out"
node "$here/export-samples.mjs" "$explorer" "$out" || exit 1
started=0
while IFS=$'\t' read -r name expect; do
  { sample "$name" "$expect" || echo "WRONG VERDICT"; } >"$out/$name.log" &
  started=$((started + 1))
  [ $((started % ${JOBS:-4})) -ne 0 ] || wait
done < <(node -e '
  const samples = require(process.argv[1]);
  for (const n in samples) console.log(n + "\t" + samples[n].expect);' "$here/samples.json")
wait
cat "$out"/*.log
wrong=$(grep -lx 'WRONG VERDICT' "$out"/*.log | wc -l)
echo "$started samples, $wrong with the wrong verdict"
[ "$started" -gt 0 ] && [ "$wrong" -eq 0 ]
