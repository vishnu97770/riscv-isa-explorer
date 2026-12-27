#!/usr/bin/env bash
# Reproduce the UDB and ISA Explorer integration from pinned revisions.
#
#   integration/reproduce.sh official|experimental|cross|all [work dir]
#
#   official      official UDB, official Explorer
#   experimental  official UDB + patches/, the fork's Explorer
#   cross         official UDB, the fork's Explorer: shows what the fork needs
#
# Needs bash, git, curl and mise. Everything else, tools and caches included, is
# downloaded into the work dir (default: a new temporary directory), which is kept.
#
# Each track's test failures, skips and export report must equal the recorded
# ones in expected/. UPDATE_EXPECTED=1 rewrites those files instead. JOBS sets
# how many processes validate exports (default 4, about 300 MB each).
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=versions.env
source "$here/versions.env"

case "${1:-}" in
  official | experimental | cross) tracks=("$1") ;;
  all) tracks=(official experimental cross) ;;
  *)
    sed -n '2,16s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
    exit 2
    ;;
esac
work=${2:-$(mktemp -d "${TMPDIR:-/tmp}/udb-integration.XXXXXX")}
mkdir -p "$work" && work=$(cd "$work" && pwd) || exit 1

# Nothing from the user's own setup: no global mise tools, caches, git hooks,
# active virtual environment or UDB checkout.
unset VIRTUAL_ENV UDB_DIR UDB_PYTHON UV_PYTHON NODE_OPTIONS NODE_PATH PYTHONPATH
export MISE_DATA_DIR=$work/cache/mise MISE_CACHE_DIR=$work/cache/mise-cache
export MISE_STATE_DIR=$work/cache/mise-state MISE_CONFIG_DIR=$work/cache/mise-config
export MISE_CEILING_PATHS=$work MISE_TRUSTED_CONFIG_PATHS=$work MISE_YES=1
export UV_CACHE_DIR=$work/cache/uv UV_PYTHON_INSTALL_DIR=$work/cache/python
export UV_PYTHON_PREFERENCE=only-managed UV_FROZEN=1
export NPM_CONFIG_CACHE=$work/cache/npm
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

jobs=${JOBS:-4}

# step <name> <command...>: run it, log it, and carry on when it fails.
step() {
  local name=$1 start=$SECONDS status=PASS
  shift
  "$@" >"$logs/$name.log" 2>&1 || status=FAIL
  printf '%-4s  %-13s %-28s %4ss\n' "$status" "$track" "$name" $((SECONDS - start)) |
    tee -a "$work/results.txt"
  [ "$status" = PASS ]
}
# Count failures here, not in step, which also runs in background jobs.
finish() {
  failures=$(grep -c '^FAIL' "$work/results.txt")
}

checkout() { # <repo> <commit> <dir>
  local try
  rm -rf "$3" && git init -q "$3" || return 1
  for try in 1 2 3; do
    # Give up on a transfer that stalls for 30 seconds, and try again.
    git -C "$3" -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=30 \
      fetch -q --depth 1 "$1" "$2" && break
    [ "$try" -lt 3 ] || return 1
    sleep 10
  done
  git -C "$3" checkout -q -B main FETCH_HEAD &&
    [ "$(git -C "$3" rev-parse HEAD)" = "$2" ]
}

apply_patches() { # <patch...>
  GIT_COMMITTER_NAME=integration GIT_COMMITTER_EMAIL=integration@localhost \
    GIT_COMMITTER_DATE='2026-12-27T00:00:00Z' git -C "$udb" am -q "$@"
}
patched_as_recorded() {
  apply_patches "$here"/patches/*.patch && git -C "$udb" log --format='%H %an: %s' -4 &&
    [ "$(git -C "$udb" rev-parse HEAD)" = "$UDB_EXPERIMENTAL_COMMIT" ]
}

in_udb() { (cd "$udb" && mise exec -- "$@"); }
in_explorer() { (cd "$explorer" && mise exec "node@$EXPLORER_NODE" -- "$@"); }

# Without Smsd, UDB must refuse to load Smsdia and Smgeien, and for that reason.
missing_smsd_is_refused() {
  apply_patches "$here"/patches/000[2-4]-*.patch || return 1
  local output
  output=$(in_udb uv run riscv-udb validate idl -c _ 2>&1) && return 1
  echo "$output"
  git -C "$udb" reset -q --hard "$UDB_COMMIT"
  grep -q "no version catalog for extension 'Smsd'" <<<"$output"
}

udb_checks() {
  local config
  for config in data csrs encodings; do
    step "udb-$config" in_udb mise run "check:$config" &
  done
  wait
  for config in _ rv32 rv64; do
    step "udb-idl-$config" in_udb mise run check:idl -c "$config" &
    step "udb-cfg-$config" in_udb uv run riscv-udb validate cfg -c "$config" &
  done
  wait
}

# Run the Explorer's five UDB syncs and require the committed files back. The
# fork records the official commit, so the patched commit id is put back first.
syncs_reproduce() {
  local sync
  in_explorer node scripts/sync_udb_extensions.cjs "$udb" --revision="$UDB_COMMIT" || return 1
  in_explorer node scripts/seed-dependency-graph.mjs --udb "$udb" || return 1
  for sync in sync_udb_params sync_instruction_metadata sync-profile-optional; do
    in_explorer node "scripts/$sync.mjs" "$udb" || return 1
  done
  sed -i.bak "s/$(git -C "$udb" rev-parse HEAD)/$UDB_COMMIT/g" "$explorer"/src/*.json
  rm -f "$explorer"/src/*.json.bak
  git -C "$explorer" --no-pager diff --exit-code --stat
  local status=$?
  git -C "$explorer" checkout -q -- src
  return $status
}

# Compare a result with expected/<track>.<name>, or record it. Only cross may
# have failures at all, so recording can never bless one on the other tracks.
as_expected() { # <name> <file>
  local expected=$here/expected/$track.$1
  if [ "$track" != cross ] && grep -E '^FAIL |^report exit code: [^0]' "$2"; then
    return 1
  fi
  if [ "${UPDATE_EXPECTED:-}" = 1 ]; then
    mkdir -p "$here/expected" && cp "$2" "$expected"
  fi
  diff -u "$expected" "$2"
}

# What `npm test` runs, with a machine-readable report. The failing and skipped
# tests are compared by name, so a new skip is noticed like a new failure.
explorer_tests() {
  (cd "$explorer" && UDB_DIR=$udb UDB_PYTHON=$udb/.venv/bin/python \
    mise exec "node@$EXPLORER_NODE" -- node --test --test-reporter=tap tests/*.test.mjs) \
    >"$out/tests.tap"
  grep -E '^# (tests|pass|fail|skipped) ' "$out/tests.tap" || return 1
  {
    sed -nE 's/^not ok [0-9]+ - /FAIL  /p' "$out/tests.tap"
    sed -nE 's/^ok [0-9]+ - (.*) # SKIP ?(.*)/SKIP  \1  [\2]/p' "$out/tests.tap"
  } | sed "s#$work#<work>#g" | LC_ALL=C sort >"$out/tests.txt"
  as_expected tests.txt "$out/tests.txt"
}

validate_files() { # <results.json> <config...>
  (cd "$explorer" && "$udb/.venv/bin/python" scripts/udb-validate/validate.py "$@")
}
merge_results() { # <out.json> <in.json...>
  # shellcheck disable=SC2016
  in_explorer node -e '
    const fs = require("fs");
    const [out, ...files] = process.argv.slice(1);
    const all = files.flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8")));
    all.sort((a, b) => (a.name < b.name ? -1 : 1));
    fs.writeFileSync(out, JSON.stringify(all));
    console.log(`${all.length} results`);' "$@"
}

# Every profile, and every extension alone on RV32I and RV64I, split between
# processes as the Explorer's own workflow does it.
export_matrix() {
  local shard files pids=() pid
  rm -rf "$out/matrix" "$out"/matrix-*.json
  in_explorer node scripts/udb-validate/generate.mjs --out "$out/matrix" || return 1
  for ((shard = 0; shard < jobs; shard++)); do
    mapfile -t files < <(printf '%s\n' "$out"/matrix/*.yaml | LC_ALL=C sort | awk -v s=$shard -v n="$jobs" 'NR % n == s')
    validate_files "$out/matrix-$shard.json" "${files[@]}" &
    pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid" || return 1; done
  merge_results "$out/matrix.json" "$out"/matrix-*.json || return 1
  in_explorer node scripts/udb-validate/report.mjs "$out/matrix.json" --configs "$out/matrix" \
    --baseline scripts/udb-validate/baseline.json >"$out/export.md"
  echo "report exit code: $?" >>"$out/export.md"
  as_expected export.md "$out/export.md"
}

# samples.json through UDB's own command, each with the verdict it must have.
sample() { # <config> <expected verdict>
  local output status
  output=$(in_udb uv run riscv-udb validate cfg -c "$1" 2>&1)
  status=$?
  echo "== $(basename "$1" .yaml): expected $2, exit $status"
  echo "$output"
  if [ "$track" = cross ]; then
    [ $status -ne 0 ] && grep -q 'Extension .* does not exist' <<<"$output"
  elif [ "$2" = valid ]; then
    [ $status -eq 0 ]
  else
    [ $status -ne 0 ] && grep -q "Parameter \`$2\` requires" <<<"$output"
  fi
}
samples() {
  local name expect started=0
  rm -rf "$out/samples"
  in_explorer node "$here/export-samples.mjs" "$explorer" "$out/samples" || return 1
  while IFS=$'\t' read -r name expect; do
    { sample "$out/samples/$name.yaml" "$expect" || echo "WRONG VERDICT"; } \
      >"$out/samples/$name.log" &
    started=$((started + 1))
    [ $((started % jobs)) -ne 0 ] || wait
  done < <(in_explorer node -e '
    const samples = require(process.argv[1]);
    for (const n in samples) console.log(n + "\t" + samples[n].expect);' "$here/samples.json")
  wait
  cat "$out"/samples/*.log
  [ "$started" -gt 0 ] && ! grep -q '^WRONG VERDICT' "$out"/samples/*.log
}

run_track() {
  track=$1
  local dir=$work/$track
  logs=$dir/logs out=$dir/out udb=$dir/riscv-unified-db explorer=$dir/riscv-isa-explorer
  mkdir -p "$logs" "$out"

  local repo=$EXPLORER_FORK_REPO commit=$EXPLORER_FORK_COMMIT
  if [ "$track" = official ]; then
    repo=$EXPLORER_OFFICIAL_REPO commit=$EXPLORER_OFFICIAL_COMMIT
  fi
  step fetch-udb checkout "$UDB_REPO" "$UDB_COMMIT" "$udb" || return
  step fetch-explorer checkout "$repo" "$commit" "$explorer" || return
  # The Explorer's tests look for it beside the Explorer.
  step fetch-manual checkout "$MANUAL_REPO" "$MANUAL_COMMIT" "$dir/riscv-isa-manual" || return
  step udb-setup in_udb mise run setup || return
  step explorer-install in_explorer npm ci || return

  if [ "$track" = experimental ]; then
    step missing-smsd-is-refused missing_smsd_is_refused
    step apply-patches patched_as_recorded || return
  fi
  # cross has the same UDB as official, so its checks would only repeat.
  [ "$track" = cross ] || udb_checks

  # On cross the committed data cannot come back; its tests record that.
  [ "$track" = cross ] || step explorer-syncs syncs_reproduce
  step explorer-sync-check in_explorer npm run sync:check
  step explorer-build in_explorer npm run build
  step explorer-lint in_explorer npm run lint
  # Alone: the page tests use fixed waits and fail on a busy machine.
  step explorer-tests explorer_tests
  [ "$track" = official ] || step export-samples samples
  [ "$track" = cross ] || step udb-generated in_udb mise run check:generated &
  step export-matrix export_matrix
  wait
}

echo "work dir: $work"
: >"$work/results.txt"
for t in "${tracks[@]}"; do
  run_track "$t"
done
finish
echo "$failures step(s) failed; logs are in $work/<track>/logs"
[ "$failures" -eq 0 ]
