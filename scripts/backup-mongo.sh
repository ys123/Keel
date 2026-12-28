#!/bin/sh
# Daily MongoDB backup for the self-hosted router (T8). POSIX sh, so it runs under OpenWrt's BusyBox ash.
#
#   scripts/backup-mongo.sh
#
# Writes  $BACKUP_DIR/<YYYY-MM-DD>.archive.gz  (mongodump --archive --gzip of the whole instance) and keeps the newest
# $KEEP of them. Also copies the original Schwab CSVs from $CSV_DIR, when that folder exists, into $BACKUP_DIR/csv/.
# With BACKUP_REMOTE set (user@host:/path), rsyncs the backup folder there as well.
#
# Not backed up: .env and SECRETS_ENCRYPTION_KEY. The API keys stored in user_secrets are encrypted with that key, so
# keep the key somewhere safe on its own; without it a restored database just needs the keys typed in again.
#
# Settings, all optional (environment variables):
#   MONGO_CONTAINER  the MongoDB container            (auto-detect mongodb or openstock-mongodb)
#   BACKUP_DIR       where archives go                (default /mnt/nvme0n1p1/openstock/backups)
#   CSV_DIR          original Schwab CSV exports      (default /mnt/nvme0n1p1/openstock/schwab-csv)
#   KEEP             archives to keep                 (default 30)
#   BACKUP_REMOTE_DELETE=1 also delete remote files missing locally (off by default)
#   BACKUP_REMOTE    rsync destination, e.g. me@nas:/backups/openstock

set -eu
# The archives hold the whole database (ledger, sessions, encrypted keys): readable by the owner only
umask 077

# An explicit container always wins. Do not pick a database arbitrarily
# on a host running both the legacy and current Compose projects.
if [ -z "${MONGO_CONTAINER:-}" ]; then
    running="$(docker ps --format '{{.Names}}' 2>/dev/null || true)"
    if printf '%s\n' "$running" | grep -Fxq openstock-mongodb; then
        if printf '%s\n' "$running" | grep -Fxq mongodb; then
            echo 'Both MongoDB containers are running. Set MONGO_CONTAINER explicitly.' >&2
            exit 1
        fi
        MONGO_CONTAINER=openstock-mongodb
    fi
fi
MONGO_CONTAINER="${MONGO_CONTAINER:-mongodb}"
BACKUP_DIR="${BACKUP_DIR:-/mnt/nvme0n1p1/openstock/backups}"
CSV_DIR="${CSV_DIR:-/mnt/nvme0n1p1/openstock/schwab-csv}"
KEEP="${KEEP:-30}"
case "$KEEP" in
    0*|*[!0-9]*|??????????*) echo 'KEEP must be a positive integer (1-999999999)' >&2; exit 1 ;;
esac
BACKUP_REMOTE="${BACKUP_REMOTE:-}"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') backup-mongo: $*"; }

mkdir -p "$BACKUP_DIR"
day="$(date +%Y-%m-%d)"
out="$BACKUP_DIR/$day.archive.gz"
tmp="$(mktemp "$out.partial.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
trap 'exit 1' HUP INT TERM

# The password never leaves the container: mongodump reads the root password from the container's own environment.
log "dumping $MONGO_CONTAINER to $out"
docker exec "$MONGO_CONTAINER" sh -c \
    'mongodump --quiet --archive --gzip --username root --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin' \
    > "$tmp"
if [ ! -s "$tmp" ]; then
    rm -f "$tmp"
    log "dump is empty, keeping the previous backups untouched"
    exit 1
fi
# Use the same container as the dump, including on hosts without gzip.
if ! docker exec -i "$MONGO_CONTAINER" gzip -t < "$tmp"; then
    log "archive verification failed, keeping previous backups untouched"
    exit 1
fi
mv "$tmp" "$out"
log "wrote $(wc -c < "$out" | tr -d ' ') bytes"

if [ -d "$CSV_DIR" ]; then
    mkdir -p "$BACKUP_DIR/csv"
    for csv in "$CSV_DIR"/*.csv; do
        [ -f "$csv" ] || continue
        cp -p "$csv" "$BACKUP_DIR/csv/"
    done
    log "copied Schwab CSVs from $CSV_DIR"
fi

# Only rotate dated archives created by this script. Preserve paths with spaces.
set --
for f in "$BACKUP_DIR"/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].archive.gz; do
    [ -f "$f" ] || continue
    set -- "$@" "$f"
done
while [ "$#" -gt "$KEEP" ]; do
    [ "$1" = "$out" ] && break
    rm -f "$1"
    log "removed old $1"
    shift
done

if [ -n "$BACKUP_REMOTE" ]; then
    log "rsync to $BACKUP_REMOTE"
    set -- -a
    if [ "${BACKUP_REMOTE_DELETE:-0}" = 1 ]; then set -- "$@" --delete; fi
    rsync "$@" -- "$BACKUP_DIR/" "$BACKUP_REMOTE/"
fi

log "done"
