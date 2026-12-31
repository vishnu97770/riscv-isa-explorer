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
# All five or none. The syncs write to a copy, in .cache/udb-sync. The files are
# replaced only when all five succeeded and validate-staged.mjs found that they fit
# together. A run that is stopped while it replaces them is undone, by itself or, if
# it was killed, by the next run.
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
state=.cache/udb-sync

# Put back the files of a publish that did not finish. $state/publishing names them.
undo() {
  local name
  [ -e "$state/publishing" ] || return 0
  while read -r name; do
    if [ -e "$state/old/$name" ]; then
      cp -p "$state/old/$name" "$state/restore" && mv "$state/restore" "src/$name"
    else
      rm -f "src/$name"
    fi || return 1
  done <"$state/publishing"
  rm "$state/publishing"
}

mkdir -p .cache || exit 1
if ! mkdir "$state" 2>/dev/null; then
  pid=$(cat "$state/pid" 2>/dev/null)
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    echo "another sync is running, as process $pid" >&2
    exit 1
  fi
  if [ -e "$state/publishing" ]; then
    undo || { echo "could not undo the last sync from $explorer/$state/old" >&2; exit 1; }
    echo "undid a sync that was interrupted" >&2
  fi
  rm -rf "$state" && mkdir "$state" || exit 1
fi
echo $$ >"$state/pid"
finish() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    undo || { echo "could not put src/ back; the old files are in $explorer/$state/old" >&2; exit 1; }
    echo "a sync failed: the data files are as they were" >&2
  fi
  rm -rf "$state"
}
trap finish EXIT

# The syncs write to src/ beside themselves or in the current directory: a copy of both.
stage=$state/stage
mkdir "$stage" "$state/old" && cp -p src/*.json "$state/old" &&
  cp -Rp scripts src "$stage" || exit 1
for name in package.json node_modules; do
  [ ! -e "$name" ] || ln -s "$explorer/$name" "$stage/$name" || exit 1
done
source=(--revision="$official" "${fork[@]}")
sync() {
  (cd "$stage" && node "scripts/$1" "${@:2}") || { echo "$1 failed" >&2; exit 1; }
}
sync sync_udb_extensions.cjs "$udb" "${source[@]}"
sync seed-dependency-graph.mjs --udb "$udb" "${source[@]}"
sync sync_udb_params.mjs "$udb" "${source[@]}"
sync sync_instruction_metadata.mjs "$udb" "${source[@]}"
# Records no source: its format is a plain list for each profile.
sync sync-profile-optional.mjs "$udb"
node "$here/validate-staged.mjs" "$stage" || exit 1

# Publish. Each rename is atomic, and the list of them comes first, for undo.
for file in "$stage"/src/*.json; do
  name=${file##*/}
  cmp -s "$file" "$state/old/$name" && continue
  if [ -e "$state/old/$name" ]; then
    cmp -s "src/$name" "$state/old/$name"
  else
    [ ! -e "src/$name" ]
  fi || { echo "src/$name changed while the syncs ran" >&2; exit 1; }
  echo "$name"
done >"$state/changed" || exit 1
mv "$state/changed" "$state/publishing" || exit 1
while read -r name; do
  mv "$stage/src/$name" "src/$name" || exit 1
done <"$state/publishing"
rm "$state/publishing"
