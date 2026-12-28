#!/usr/bin/env bash
# Run the Explorer's five UDB syncs and require the committed files back.
#
#   integration/check-syncs.sh <explorer> <riscv-unified-db>
#
# <riscv-unified-db> is as for run-syncs.sh. The syncs write to <explorer>/src,
# which is restored afterwards and must have no changes before.
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
explorer=$(cd "${1:?}" && pwd) || exit 2

[ -z "$(git -C "$explorer" status --porcelain -- src)" ] || {
  echo "$explorer/src has changes; commit or remove them first" >&2
  exit 2
}
trap 'git -C "$explorer" checkout -q -- src' EXIT
"$here/run-syncs.sh" "$explorer" "${2:?}" || exit
git -C "$explorer" --no-pager diff --exit-code --stat -- src &&
  echo "the five syncs give back the committed files"
