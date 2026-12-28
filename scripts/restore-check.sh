#!/bin/sh
# Restore drill (T8, A11): restore a backup archive into a scratch database and check the ledger matches the live one.
#
#   scripts/restore-check.sh /mnt/nvme0n1p1/openstock/backups/2026-12-05.archive.gz
#
# Restore to a new scratch database and compare every application collection by count and
# SHA-256 over the documents sorted by _id. Entries added after the backup was taken show up as a difference, so run
# it right after a backup. Drops the scratch database at the end unless KEEP_RESTORE=1.
#
# Settings: MONGO_CONTAINER (auto-detect mongodb or openstock-mongodb), DB (default openstock), KEEP_RESTORE.

set -eu

archive="${1:?usage: restore-check.sh <archive.gz>}"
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
DB="${DB:-openstock}"
case "$DB" in ''|*[!a-zA-Z0-9_-]*|admin|local|config) echo 'Invalid application DB' >&2; exit 1;; esac
SCRATCH="${DB}_restore_$(date +%s)_$$"
[ "${#SCRATCH}" -lt 64 ] || { echo 'Scratch database name too long' >&2; exit 1; }

[ -s "$archive" ] || { echo "no such archive: $archive" >&2; exit 1; }

docker exec -e SCRATCH="$SCRATCH" "$MONGO_CONTAINER" sh -c \
    'mongosh --quiet --username root --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --eval "if (db.getSiblingDB(process.env.SCRATCH).getCollectionNames().length) quit(2)"'
echo "restoring $archive into $SCRATCH"
docker exec -i -e FROM="$DB.*" -e TO="$SCRATCH.*" "$MONGO_CONTAINER" sh -c \
    'mongorestore --quiet --archive --gzip --stopOnError --nsInclude="$FROM" --nsFrom="$FROM" --nsTo="$TO" --username root --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin' \
    < "$archive"

js='
const crypto = require("crypto");
const live = db.getSiblingDB(process.env.DB), copy = db.getSiblingDB(process.env.SCRATCH);
const sum = (d, c) => {
    const hash = crypto.createHash("sha256");
    let n = 0;
    d.getCollection(c).find().sort({ _id: 1 }).forEach(doc => {
        hash.update(EJSON.stringify(doc, { relaxed: false }) + "\n");
        n++;
    });
    return { n, sha: hash.digest("hex") };
};
const names = d => new Set(d.getCollectionNames().filter(name => !name.startsWith("system.")));
const src = names(live), dest = names(copy);
let ok = src.size > 0 && dest.size > 0;
for (const c of new Set([...src, ...dest])) {
    const a = sum(live, c), b = sum(copy, c);
    const same = src.has(c) && dest.has(c) && a.n === b.n && a.sha === b.sha;
    ok = ok && same;
    print(`${same ? "ok  " : "DIFF"} ${c}: live ${a.n}, restored ${b.n}`);
}
if (process.env.KEEP_RESTORE !== "1") copy.dropDatabase();
print(ok ? "ledger matches" : "ledger differs");
if (!ok) quit(2);
'
docker exec -e JS="$js" -e DB="$DB" -e SCRATCH="$SCRATCH" -e KEEP_RESTORE="${KEEP_RESTORE:-}" "$MONGO_CONTAINER" sh -c \
    'mongosh --quiet --username root --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --eval "$JS"'
