#!/bin/bash
# Stages a release for this Mac's pool worker and makes it current.
#
#   stage-mac-release.sh <version> <commit>
#
# Run by keep-releases-current.sh. Like MSI's stage-release.ps1: a new folder
# per release under ~/Library/Application Support/Seyirlik/app (outside
# Documents, so launchd needs no privacy grant), dependencies reused from an
# earlier release with the same package-lock, the worker checked against the
# database before anything switches, then `current` moved in one rename. The
# running worker sees `current` move (SEYIRLIK_RELEASE_POINTER), finishes the
# job it holds and exits; launchd starts it again on the new release.
set -euo pipefail

version="$1"
sha="$2"
repo="${SEYIRLIK_REPO:-$HOME/Library/Application Support/Seyirlik/repo.git}"
base="$HOME/Library/Application Support/Seyirlik"
app="$base/app"
env_file="$base/config/worker.env"
node_bin="${SEYIRLIK_NODE_BIN:-/opt/homebrew/opt/node@22/bin}"
git=/usr/bin/git
export PATH="$node_bin:/usr/bin:/bin:/usr/sbin:/sbin"

[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "not a commit: $sha" >&2; exit 2; }
[ -f "$env_file" ] || { echo "no $env_file; install the Mac worker first" >&2; exit 2; }

target="$app/$version"
n=1
while [ -e "$target" ]; do
  n=$((n + 1))
  target="$app/$version-$n"
done
mkdir -p "$target"
$git -C "$repo" archive "$sha" | tar -x -C "$target"

lock_hash=$(shasum -a 256 "$target/package-lock.json" | cut -d' ' -f1)
donor=""
for candidate in "$app"/*/; do
  candidate="${candidate%/}"
  [ "$candidate" = "$target" ] && continue
  [ -f "$candidate/.lock-sha256" ] && [ -d "$candidate/node_modules" ] || continue
  if [ "$(cat "$candidate/.lock-sha256")" = "$lock_hash" ]; then
    donor="$candidate"
  fi
done
if [ -n "$donor" ]; then
  # A copy on write clone: instant on APFS, and no release depends on another.
  cp -cR "$donor/node_modules" "$target/node_modules"
  echo "dependencies: cloned from $(basename "$donor")"
else
  (cd "$target" && npm ci --no-audit --no-fund --loglevel=error >/dev/null)
  echo "dependencies: installed"
fi
printf '%s\n' "$lock_hash" >"$target/.lock-sha256"
printf '{\n  "version": "%s",\n  "commit": "%s",\n  "stagedAt": "%s"\n}\n' \
  "$(basename "$target")" "$sha" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$target/RELEASE.json"

# The worker this release would start, against the real database, before
# anything moves.
(cd "$target" && node --env-file="$env_file" --import tsx src/server/mediaWorker.ts --check)

ln -sfn "$target" "$app/.current-next"
mv -fh "$app/.current-next" "$app/current"
echo "current: $(basename "$target")"
