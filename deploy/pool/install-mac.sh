#!/bin/bash
# Installs this Mac as a pool machine: a Google Drive mount, the pool worker
# and the job that keeps its release (and MSI's) on the server's.
#
#   install-mac.sh            install or update, and start
#   install-mac.sh --stop     stop all three and leave everything in place
#
# Needs ~/Library/Application Support/Seyirlik/config/worker.env (the server's
# settings with this Mac's paths) and rclone/rclone.conf beside it. The worker
# encodes only while the Mac is on its charger, keeps the Mac awake while it
# runs and works at low priority, so the Mac stays usable and silent.
set -euo pipefail

base="$HOME/Library/Application Support/Seyirlik"
bin="$base/bin"
logs="$base/logs"
agents="$HOME/Library/LaunchAgents"
node_bin="/opt/homebrew/opt/node@22/bin"
rclone_bin="$(command -v rclone || echo /opt/homebrew/bin/rclone)"
mount_point="$HOME/SeyirlikDrive"
remote="gdrive:Seyirlik-rescue-2026-10-12"
here="$(cd "$(dirname "$0")" && pwd)"
uid="$(id -u)"
labels=(org.seyirlik.drive org.seyirlik.pool-worker org.seyirlik.pool-releases)

stop_all() {
  for label in "${labels[@]}"; do
    launchctl bootout "gui/$uid/$label" 2>/dev/null || true
  done
}

if [ "${1:-}" = "--stop" ]; then
  stop_all
  echo "stopped"
  exit 0
fi

[ -f "$base/config/worker.env" ] || { echo "missing $base/config/worker.env" >&2; exit 2; }
[ -f "$base/rclone/rclone.conf" ] || { echo "missing $base/rclone/rclone.conf" >&2; exit 2; }
mkdir -p "$bin" "$logs" "$base/app" "$mount_point" "$HOME/Library/Caches/Seyirlik/drive" "$agents"

# The old worker ran against a local database and a disk that is gone, and
# has failed on every start since November. Moved aside, never deleted.
if [ -f "$agents/org.seyirlik.worker.plist" ]; then
  launchctl bootout "gui/$uid/org.seyirlik.worker" 2>/dev/null || true
  mkdir -p "$base/retired"
  mv "$agents/org.seyirlik.worker.plist" "$base/retired/org.seyirlik.worker.plist"
  echo "retired org.seyirlik.worker"
fi

cp "$here/keep-releases-current.sh" "$bin/keep-releases-current.sh"

# The release job reads commits from its own bare mirror: launchd jobs may
# not read ~/Documents, where the working checkout lives.
mirror="$base/repo.git"
if [ ! -d "$mirror" ]; then
  /usr/bin/git clone -q --bare https://github.com/sonatakca/Seyirlik.git "$mirror"
fi

cat >"$bin/drive-mount.sh" <<EOF
#!/bin/bash
# Google Drive at $mount_point, the same folder the server mounts as D:.
exec "$rclone_bin" nfsmount "$remote" "$mount_point" \\
  --config "$base/rclone/rclone.conf" \\
  --vfs-cache-mode full --vfs-cache-max-size 40G --vfs-cache-max-age 336h \\
  --cache-dir "$HOME/Library/Caches/Seyirlik/drive" \\
  --dir-cache-time 1000h --poll-interval 1m --attr-timeout 10s \\
  --vfs-read-chunk-size 32M --vfs-read-chunk-size-limit 512M \\
  --buffer-size 32M --vfs-read-ahead 256M --drive-use-trash \\
  --volname SeyirlikDrive --log-level NOTICE
EOF

cat >"$bin/pool-worker.sh" <<EOF
#!/bin/bash
# The pool worker, only while on the charger. launchd starts this again a
# minute after it exits, so every "not now" below is just an exit.
on_battery() { /usr/bin/pmset -g batt | /usr/bin/grep -q "Battery Power"; }
on_battery && exit 0
[ -d "$mount_point/media" ] || exit 0
[ -e "$base/app/current/src/server/mediaWorker.ts" ] || exit 0
cd "$base/app/current" || exit 0
export PATH="$node_bin:/usr/bin:/bin:/usr/sbin:/sbin"
# -i: no idle sleep while it works. The lid can still close.
/usr/bin/caffeinate -i "$node_bin/node" --env-file="$base/config/worker.env" \\
  --import tsx src/server/mediaWorker.ts &
worker=\$!
trap 'kill -TERM \$worker 2>/dev/null; wait \$worker; exit 0' TERM INT
# Unplugged mid-encode: stop at once. The encode is pinned to this Mac and
# resumes from its checkpoints when the charger is back.
while kill -0 \$worker 2>/dev/null; do
  if on_battery; then
    kill -TERM \$worker 2>/dev/null
    wait \$worker
    exit 0
  fi
  sleep 30
done
wait \$worker
EOF
chmod +x "$bin"/*.sh

plist() {
  local label="$1" program="$2" extra="$3"
  cat >"$agents/$label.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$program</string></array>
  <key>StandardOutPath</key><string>$logs/$label.log</string>
  <key>StandardErrorPath</key><string>$logs/$label.log</string>
$extra
</dict>
</plist>
EOF
}

plist org.seyirlik.drive "$bin/drive-mount.sh" \
  "  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer>"
plist org.seyirlik.pool-worker "$bin/pool-worker.sh" \
  "  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>60</integer>
  <key>Nice</key><integer>10</integer>
  <key>ExitTimeOut</key><integer>30</integer>"
plist org.seyirlik.pool-releases "$bin/keep-releases-current.sh" \
  "  <key>RunAtLoad</key><true/><key>StartInterval</key><integer>120</integer>"

stop_all
for label in "${labels[@]}"; do
  launchctl bootstrap "gui/$uid" "$agents/$label.plist"
done
echo "installed: ${labels[*]}"
