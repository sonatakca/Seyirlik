#!/bin/bash
# Keeps the pool's other machines on the release the server runs.
#
# Run by the Mac every two minutes (deploy/pool/org.seyirlik.pool-releases.plist).
# deploy/ship.sh stages MSI only if MSI is on at that moment, and a laptop that
# is usually off is usually off then. A worker older than the schema claims
# nothing (`readNewerMigrations`), so until it is caught up an MSI that was
# switched on is wasted rather than dangerous; this closes that window to a
# couple of minutes.
#
#   keep-releases-current.sh            MSI and, when installed, this Mac
#   keep-releases-current.sh --once     the same, with output on the terminal
#
# Every step is the one ship.sh takes for MSI: a new folder named after the
# server's release, `git archive` of the server's commit into it,
# deploy/msi/stage-release.ps1 to install dependencies, check the worker and
# switch the junction. The worker hands over between jobs; nothing is stopped.
# For this Mac it is deploy/pool/stage-mac-release.sh.
set -uo pipefail

# A bare mirror of the public repository outside ~/Documents: launchd jobs
# may not read Documents (macOS privacy), and the mirror never has a working
# tree anyone edits. install-mac.sh creates it.
repo="${SEYIRLIK_REPO:-$HOME/Library/Application Support/Seyirlik/repo.git}"
server="${SEYIRLIK_SERVER_HOST:-sonat@100.71.12.79}"
msi="${SEYIRLIK_MSI_HOST:-sonat@100.112.168.11}"
mac_app="${SEYIRLIK_MAC_APP:-$HOME/Library/Application Support/Seyirlik/app}"
git=/usr/bin/git # Homebrew git is broken on this machine (libpcre2).
ssh_opts=(-n -o BatchMode=yes -o ConnectTimeout=8)

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
quiet() { grep -vE 'post-quantum|store now, decrypt later|openssh.com/pq|^[[:space:]]*$' || true; }

# One at a time, and never beside a ship: two stagings share a version name.
lock="${TMPDIR:-/tmp}/seyirlik-pool-releases.lock"
if ! mkdir "$lock" 2>/dev/null; then
  # A lock older than an hour belongs to a run that died.
  if [ -n "$(find "$lock" -maxdepth 0 -mmin +60 2>/dev/null)" ]; then
    rmdir "$lock" 2>/dev/null
    mkdir "$lock" 2>/dev/null || exit 0
  else
    exit 0
  fi
fi
trap 'rm -rf "$lock"' EXIT

release=$(ssh "${ssh_opts[@]}" "$server" \
  'powershell -NoProfile -Command "$r = Get-Content C:\ProgramData\Seyirlik\app\current\RELEASE.json -Raw | ConvertFrom-Json; \"$($r.version) $($r.commit)\""' \
  2>/dev/null | quiet | tr -d '\r' | tail -1)
version=${release% *}
sha=${release#* }
if ! [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || [ -z "$version" ]; then
  log "server: release not readable; nothing to do"
  exit 0
fi
if ! $git -C "$repo" cat-file -e "$sha^{commit}" 2>/dev/null; then
  $git -C "$repo" fetch -q origin '+refs/heads/main:refs/heads/main' 2>/dev/null
  if ! $git -C "$repo" cat-file -e "$sha^{commit}" 2>/dev/null; then
    log "server runs ${sha:0:7}, which this repository does not have"
    exit 0
  fi
fi

stage_msi() {
  ssh "${ssh_opts[@]}" "$msi" exit >/dev/null 2>&1 || return 0
  local msi_commit
  msi_commit=$(ssh "${ssh_opts[@]}" "$msi" 'type C:\Seyirlik\app\current\RELEASE.json' 2>/dev/null |
    sed -nE 's/.*"commit": *"([0-9a-f]{40})".*/\1/p')
  [ "$msi_commit" = "$sha" ] && return 0
  # A version folder that exists already was staged by an earlier run or a
  # ship; a suffix keeps "never reuse a folder" true.
  local name="$version" n=1
  while ssh "${ssh_opts[@]}" "$msi" "if exist C:\\Seyirlik\\app\\$name (exit 0) else (exit 1)" >/dev/null 2>&1; do
    n=$((n + 1))
    name="$version-pool$n"
  done
  log "msi: on ${msi_commit:0:7}, staging $name (${sha:0:7})"
  local work
  work=$(mktemp -d)
  # Its place in the pool, read by the worker the hand-off is about to restart.
  if $git -C "$repo" show "$sha:deploy/pool/msi-pool-config.ps1" >"$work/msi-pool-config.ps1" 2>/dev/null; then
    scp -q -o BatchMode=yes "$work/msi-pool-config.ps1" "$msi:C:/Seyirlik/tmp/msi-pool-config.ps1" &&
      ssh "${ssh_opts[@]}" "$msi" "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\\Seyirlik\\tmp\\msi-pool-config.ps1" 2>&1 |
      quiet | sed 's/^/  msi: /'
  fi
  $git -C "$repo" show "$sha:deploy/msi/stage-release.ps1" >"$work/stage-release.ps1"
  scp -q -o BatchMode=yes "$work/stage-release.ps1" "$msi:C:/Seyirlik/tmp/stage-release.ps1"
  local ps="powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\\Seyirlik\\tmp\\stage-release.ps1 -Version $name -Commit $sha"
  if ssh "${ssh_opts[@]}" "$msi" "$ps -Prepare" 2>&1 | quiet &&
    $git -C "$repo" archive "$sha" | ssh -o BatchMode=yes "$msi" "tar -xf - -C C:/Seyirlik/app/$name" 2>&1 | quiet &&
    ssh "${ssh_opts[@]}" "$msi" "$ps" 2>&1 | quiet; then
    log "msi: $name is current"
  else
    log "msi: staging $name failed; it will be tried again"
  fi
  rm -rf "$work"
}

stage_mac() {
  [ -d "$mac_app" ] || return 0
  local mac_commit=""
  [ -f "$mac_app/current/RELEASE.json" ] &&
    mac_commit=$(sed -nE 's/.*"commit": *"([0-9a-f]{40})".*/\1/p' "$mac_app/current/RELEASE.json")
  [ "$mac_commit" = "$sha" ] && return 0
  log "mac: on ${mac_commit:0:7}, staging $version (${sha:0:7})"
  # From the commit being staged, never the working tree: the checkout may
  # be on any branch, with anything in it.
  local stager
  stager=$(mktemp)
  if ! $git -C "$repo" show "$sha:deploy/pool/stage-mac-release.sh" >"$stager" 2>/dev/null; then
    log "mac: ${sha:0:7} has no stage-mac-release.sh; nothing to do"
    rm -f "$stager"
    return 0
  fi
  if SEYIRLIK_REPO="$repo" bash "$stager" "$version" "$sha" 2>&1 | sed 's/^/  /'; then
    log "mac: $version is current"
  else
    log "mac: staging $version failed; it will be tried again"
  fi
  rm -f "$stager"
}

stage_msi
stage_mac
