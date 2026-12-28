#!/usr/bin/env bash
# Run the Explorer's five UDB syncs.
#
#   integration/run-syncs.sh <explorer> <riscv-unified-db>
#
# <riscv-unified-db> is a checkout of UDB_COMMIT, UDB_FORK_COMMIT, or for the
# official Explorer EXPLORER_OFFICIAL_UDB_COMMIT (versions.env).
# Four of the syncs record the commit of the checkout, and the data files name the
# official one, so with the fork it is put back afterwards.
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
    # To tell which CSR files are the fork's, the sync needs the official ones.
    git -C "$udb" cat-file -e "$UDB_COMMIT^{commit}" 2>/dev/null ||
      git -C "$udb" fetch -q --depth 1 "$UDB_REPO" "$UDB_COMMIT" || exit 1
    ;;
  *)
    echo "$udb is at $head, which versions.env does not name" >&2
    exit 2
    ;;
esac

cd "$explorer" || exit 2
trap 'rm -f src/*.json.bak' EXIT
node scripts/sync_udb_extensions.cjs "$udb" --revision="$official" "${fork[@]}" || exit 1
node scripts/seed-dependency-graph.mjs --udb "$udb" || exit 1
for sync in sync_udb_params sync_instruction_metadata sync-profile-optional; do
  node "scripts/$sync.mjs" "$udb" || exit 1
done
for file in src/*.json; do
  [ "$file" = src/riscv_extensions.json ] || sed -i.bak "s/$head/$official/g" "$file"
done
