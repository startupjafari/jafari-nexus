#!/usr/bin/env bash
# Memory of a running Jafari Terminal Desktop: the main process plus every descendant
# (WebKitGTK web/network processes). RSS double-counts shared pages; PSS
# splits them fairly, so PSS total is the honest "what this app costs" figure.
#   tests/manual/mem.sh [pid]   (default: newest process named jafari-terminal)
set -euo pipefail
root="${1:-$(pgrep -nx jafari-terminal)}"
pids() { echo "$1"; for c in $(cat /proc/"$1"/task/*/children 2>/dev/null); do pids "$c"; done; }
tot_rss=0; tot_pss=0
printf '%-8s %-28s %10s %10s\n' PID NAME RSS_KiB PSS_KiB
for p in $(pids "$root"); do
  [ -r /proc/$p/smaps_rollup ] || continue
  name=$(tr '\0' ' ' < /proc/$p/cmdline | awk '{print $1}' | xargs basename)
  rss=$(awk '/^Rss:/{print $2}' /proc/$p/smaps_rollup)
  pss=$(awk '/^Pss:/{print $2}' /proc/$p/smaps_rollup)
  printf '%-8s %-28s %10s %10s\n' "$p" "$name" "$rss" "$pss"
  tot_rss=$((tot_rss+rss)); tot_pss=$((tot_pss+pss))
done
printf '%-37s %10s %10s\n' TOTAL "$tot_rss" "$tot_pss"
printf 'TOTAL MiB: RSS %.1f  PSS %.1f\n' "$(echo "$tot_rss/1024" | bc -l)" "$(echo "$tot_pss/1024" | bc -l)"
