#!/usr/bin/env bash
# Run the Explorer's five UDB syncs.
#
#   integration/run-syncs.sh <explorer> <riscv-unified-db>
#
# <riscv-unified-db> is a checkout of UDB_COMMIT, UDB_FORK_COMMIT, or for the
# official Explorer EXPLORER_OFFICIAL_UDB_COMMIT (versions.env).
# With the fork, each sync that records a source is given both commits, and credits
# every file to the one that has it (docs/udb-source-links.md).
#
# All five or none: if one fails, the data files are put back as they were.
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=versions.env
. "$here/versions.env"
explorer=$(cd "${1:?}" && pwd) && udb=$(cd "${2:?}" && pwd) || exit 2

head=$(git -C "$udb" rev-parse HEAD)
official=$UDB_COMMIT fork=()
case $head in
  "$UDB_COMMIT") ;;
  "$EXPLORER_OFFICIAL_UDB_COMMIT") official=$head ;;
  "$UDB_FORK_COMMIT")
    fork=("--fork=$(sed -E 's#^https://github.com/(.*)\.git$#\1#' <<<"$UDB_FORK_REPO")@$head")
    # To tell which files are the fork's, the syncs need the official ones.
    git -C "$udb" cat-file -e "$UDB_COMMIT^{commit}" 2>/dev/null ||
      git -C "$udb" fetch -q --depth 1 "$UDB_REPO" "$UDB_COMMIT" || exit 1
    ;;
  *)
    echo "$udb is at $head, which versions.env does not name" >&2
    exit 2
    ;;
esac

cd "$explorer" || exit 2
backup=$(mktemp -d) && cp -p src/*.json "$backup" || exit 1
finish() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    cp -p "$backup"/*.json src/ || { echo "could not restore src/ from $backup" >&2; exit 1; }
    echo "a sync failed: the data files are as they were" >&2
  fi
  rm -rf "$backup"
}
trap finish EXIT
source=(--revision="$official" "${fork[@]}")
node scripts/sync_udb_extensions.cjs "$udb" "${source[@]}" || exit 1
node scripts/seed-dependency-graph.mjs --udb "$udb" "${source[@]}" || exit 1
node scripts/sync_udb_params.mjs "$udb" "${source[@]}" || exit 1
node scripts/sync_instruction_metadata.mjs "$udb" "${source[@]}" || exit 1
# Records no source: its format is a plain list for each profile.
node scripts/sync-profile-optional.mjs "$udb" || exit 1
