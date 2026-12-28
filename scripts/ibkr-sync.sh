#!/bin/sh
# Daily IBKR Flex pull for the self-hosted router (R10). POSIX sh, so it runs under OpenWrt's BusyBox ash. Standalone:
# it needs no other file from scripts/, and works from any directory (cron starts in /).
#
#   scripts/ibkr-sync.sh
#
# Calls POST /api/ledger/ibkr-sync (or ENDPOINT) with CRON_SECRET, read from the compose folder's .env (never from the command line,
# so it doesn't show up in `ps` or the crontab). Prints the app's answer: counts only, no tokens or user ids.
#
# Settings, all optional (environment variables):
#   ENV_FILE   where CRON_SECRET is   (default /mnt/nvme0n1p1/openstock/.env)
#   APP_URL    the app                (default OPENSTOCK_URL from ENV_FILE, else http://127.0.0.1:3000)
#   ENDPOINT   the route              (default /api/ledger/ibkr-sync)
#   NAME       the log prefix         (default ibkr-sync)

set -eu
ENV_FILE="${ENV_FILE:-/mnt/nvme0n1p1/openstock/.env}"
ENDPOINT="${ENDPOINT:-/api/ledger/ibkr-sync}"
NAME="${NAME:-ibkr-sync}"
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $NAME: $*"; }

envval() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | tr -d '"'"'"'\r'; }
# The app's address: APP_URL, else OPENSTOCK_URL from .env, else 127.0.0.1:3000. Set OPENSTOCK_URL when the compose
# file publishes the port on the LAN address only (e.g. OPENSTOCK_URL=http://192.168.100.1:3000).
APP_URL="${APP_URL:-$(envval OPENSTOCK_URL)}"
APP_URL="${APP_URL:-http://127.0.0.1:3000}"
APP_URL="${APP_URL%/}"
SECRET=$(envval CRON_SECRET)
if [ -z "$SECRET" ]; then log "CRON_SECRET is not set in $ENV_FILE"; exit 1; fi

# The header goes through a file, so the secret never appears in a process list
HDR=$(mktemp)
trap 'rm -f "$HDR"' EXIT
chmod 600 "$HDR"
printf 'x-cron-secret: %s\n' "$SECRET" > "$HDR"

if command -v curl >/dev/null 2>&1; then
    REPLY=$(curl -sS -m 600 -X POST -H @"$HDR" -w '\n%{http_code}' "$APP_URL$ENDPOINT") || { log "request failed"; exit 1; }
    OUT=$(printf '%s\n' "$REPLY" | sed '$d')
    case "$(printf '%s\n' "$REPLY" | tail -n 1)" in
        2??) ;;
        *) log "request failed: $OUT"; exit 1 ;;
    esac
else
    # BusyBox / uclient wget has no header file: fall back to the header on its command line (local call only)
    OUT=$(wget -q -T 600 -O - --post-data='' --header="x-cron-secret: $SECRET" "$APP_URL$ENDPOINT") || { log "request failed"; exit 1; }
fi
log "$OUT"
# The Keel API emits a single JSON object with its top-level status first.
# OpenWrt includes jsonfilter. Accept the compact API response on minimal hosts.
if command -v jsonfilter >/dev/null 2>&1; then
    [ "$(printf '%s' "$OUT" | jsonfilter -e '@.ok')" = true ] || exit 1
elif command -v jq >/dev/null 2>&1; then
    printf '%s' "$OUT" | jq -e -s 'length == 1 and .[0].ok == true' >/dev/null || exit 1
else
    printf '%s' "$OUT" | tr -d '[:space:]' | grep -Eq '^\{"ok":true(,.*)?\}$' || exit 1
fi
