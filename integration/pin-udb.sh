#!/usr/bin/env bash
# Pin the UDB fork's current commit, and the official commit it is based on, in
# versions.env.
#
#   integration/pin-udb.sh <riscv-unified-db>
#
# <riscv-unified-db> is a fresh clone of the fork, with its history.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=versions.env
. "$here/versions.env"
udb=${1:?}

# As a remote, because the sync accepts an official commit only from an official branch.
git -C "$udb" remote add official "$UDB_REPO"
git -C "$udb" fetch -q --filter=blob:none official main
fork=$(git -C "$udb" rev-parse HEAD)
official=$(git -C "$udb" merge-base HEAD official/main)
sed -i.bak -E "s/^UDB_COMMIT=.*/UDB_COMMIT=$official/; s/^UDB_FORK_COMMIT=.*/UDB_FORK_COMMIT=$fork/" \
  "$here/versions.env"
rm "$here/versions.env.bak"
echo "official $official, fork $fork"
