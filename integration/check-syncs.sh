#!/usr/bin/env bash
# Run the Explorer's five UDB syncs and require the committed files back.
#
#   integration/check-syncs.sh <explorer> <riscv-unified-db>
#
# <riscv-unified-db> is a checkout of UDB_COMMIT or UDB_FORK_COMMIT (versions.env).
# Four of the syncs record the commit of the checkout, and the data files name the
# official one, so with the fork it is put back before comparing. The syncs write
# to <explorer>/src, which is restored afterwards and must have no changes before.
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=versions.env
. "$here/versions.env"
explorer=$(cd "${1:?}" && pwd) && udb=$(cd "${2:?}" && pwd) || exit 2

[ -z "$(git -C "$explorer" status --porcelain -- src)" ] || {
  echo "$explorer/src has changes; commit or remove them first" >&2
  exit 2
}
head=$(git -C "$udb" rev-parse HEAD)
fork=()
case $head in
  "$UDB_COMMIT") ;;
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
trap 'git checkout -q -- src; rm -f src/*.json.bak' EXIT
node scripts/sync_udb_extensions.cjs "$udb" --revision="$UDB_COMMIT" "${fork[@]}" || exit 1
node scripts/seed-dependency-graph.mjs --udb "$udb" || exit 1
for sync in sync_udb_params sync_instruction_metadata sync-profile-optional; do
  node "scripts/$sync.mjs" "$udb" || exit 1
done
for file in src/*.json; do
  [ "$file" = src/riscv_extensions.json ] || sed -i.bak "s/$head/$UDB_COMMIT/g" "$file"
done
rm -f src/*.json.bak
git --no-pager diff --exit-code --stat -- src && echo "the five syncs give back the committed files"
