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
#   MONGO_CONTAINER  the MongoDB container            (default openstock-mongodb)
#   BACKUP_DIR       where archives go                (default /mnt/nvme0n1p1/openstock/backups)
#   CSV_DIR          original Schwab CSV exports      (default /mnt/nvme0n1p1/openstock/schwab-csv)
#   KEEP             archives to keep                 (default 30)
#   BACKUP_REMOTE    rsync destination, e.g. me@nas:/backups/openstock

set -eu
# The archives hold the whole database (ledger, sessions, encrypted keys): readable by the owner only
umask 077

MONGO_CONTAINER="${MONGO_CONTAINER:-openstock-mongodb}"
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
tmp="$out.partial"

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

# Keep the newest $KEEP archives (names sort by date)
count=0
for f in $(ls -1 "$BACKUP_DIR"/*.archive.gz 2>/dev/null | sort -r); do
    count=$((count + 1))
    if [ "$count" -gt "$KEEP" ]; then
        rm -f "$f"
        log "removed old $f"
    fi
done

if [ -d "$CSV_DIR" ]; then
    mkdir -p "$BACKUP_DIR/csv"
    cp -p "$CSV_DIR"/*.csv "$BACKUP_DIR/csv/" 2>/dev/null || true
    log "copied Schwab CSVs from $CSV_DIR"
fi

if [ -n "$BACKUP_REMOTE" ]; then
    log "rsync to $BACKUP_REMOTE"
    rsync -a --delete "$BACKUP_DIR/" "$BACKUP_REMOTE/"
fi

log "done"
