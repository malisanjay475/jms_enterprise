#!/usr/bin/env bash
# ============================================================
# JMS Enterprise — VPS Backup to Cloud (Google Drive via rclone)
# ============================================================
# Runs on the VPS. Called by .github/workflows/scheduled-backup.yml over SSH.
#   bash scripts/vps-backup-to-cloud.sh
# Steps: pg_dump+gzip, incremental uploads mirror (rsync), optional full uploads tar
#        (off by default), rotate, rclone->Google Drive (if set), disk check.
# Exit 0 = DB backup created (and on Drive, if configured). Exit 1 = DB backup or its
# Drive upload FAILED, or the photos on Drive have been incomplete for more than
# PHOTOS_MAX_AGE_DAYS (workflow alerts). A single incomplete photo run only warns.
# One-time VPS setup (docs/OPS-SETUP.md): install rclone, `rclone config` remote "gdrive".
# ============================================================
set -uo pipefail

BACKUP_ROOT="${BACKUP_ROOT:-/var/jms-backups}"
DB_CONTAINER="${DB_CONTAINER:-jms-enterprise-v1-db-1}"
APP_CONTAINER="${APP_CONTAINER:-jms-enterprise-v1-app-1}"
RCLONE_REMOTE="${RCLONE_REMOTE:-gdrive}"
RCLONE_DEST="${RCLONE_DEST:-JMS-Backups}"
KEEP_DB_DUMPS="${KEEP_DB_DUMPS:-28}"   # 7 days at 4/day (Drive keeps 35 days)
KEEP_UPLOAD_TARS="${KEEP_UPLOAD_TARS:-1}"   # only used when FULL_ARCHIVE_DAYS > 0
FULL_ARCHIVE_DAYS="${FULL_ARCHIVE_DAYS:-0}"  # 0 = no full uploads tar; N = one every N days (~31 GB, Dec-2026)
PHOTOS_MAX_AGE_DAYS="${PHOTOS_MAX_AGE_DAYS:-7}"  # fail the run if Drive photos were not complete for this long
UPLOADS_MOUNT="/app/PUBLIC/uploads"
DISK_WARN_PCT="${DISK_WARN_PCT:-85}"

# --- Throttling: keep the backup from starving the live site --------------
# The dump/gzip/tar/rclone steps compete with the app for CPU, disk I/O, and
# uplink bandwidth, which shows up as site-wide slowness during backup windows.
# Run the heavy host-side work at the lowest CPU + idle I/O priority, and cap
# rclone's upload bandwidth so the VPS uplink stays available for users.
LOWPRIO=""
command -v nice   >/dev/null 2>&1 && LOWPRIO="nice -n 19"
command -v ionice >/dev/null 2>&1 && LOWPRIO="ionice -c3 ${LOWPRIO}"
RCLONE_BWLIMIT="${RCLONE_BWLIMIT:-8M}"   # cap Drive upload (e.g. 8M = 8 MByte/s); set 0 to disable

DUMP_DIR="$BACKUP_ROOT/dumps"; UPLOAD_DIR="$BACKUP_ROOT/uploads"
mkdir -p "$DUMP_DIR" "$UPLOAD_DIR"
TS="$(date +%Y-%m-%d_%H-%M)"
DB_FILE="$DUMP_DIR/jms_db_${TS}.sql.gz"
MIRROR_DIR="$BACKUP_ROOT/uploads-mirror"
UP_FILE=""   # set only on runs that make a full archive

log()  { echo "[backup] $*"; }
fail() { echo "[backup][ERROR] $*" >&2; exit 1; }

log "Dumping database from '$DB_CONTAINER'..."
docker ps --format '{{.Names}}' | grep -q "^${DB_CONTAINER}$" || fail "DB container '$DB_CONTAINER' not running."
if docker exec "$DB_CONTAINER" sh -eu -c '
       export PGPASSWORD="$POSTGRES_PASSWORD"
       exec pg_dump -U "$POSTGRES_USER" --no-owner --no-acl "${POSTGRES_DB:-$POSTGRES_USER}"
     ' | $LOWPRIO gzip -6 > "$DB_FILE"; then
  SIZE_KB="$(du -k "$DB_FILE" | cut -f1)"
  [ "${SIZE_KB:-0}" -lt 5 ] && { rm -f "$DB_FILE"; fail "DB dump <5 KB."; }
  log "DB backup OK: $(basename "$DB_FILE") (${SIZE_KB} KB)"
else
  rm -f "$DB_FILE"; fail "pg_dump failed."
fi

# --- Uploaded files ------------------------------------------------------
# Before Dec-2026 every run tarred ALL uploads (~18 GB, mostly qc-images) and
# kept 2 tars + an unpacked mirror on the VPS: the same photos sat on disk 4-6
# times and an 18 GB archive went to Drive every day. Now every run rsyncs only
# new/changed files into uploads-mirror/ (seconds), and only those go to Drive
# (uploads-files/). The weekly full tar is off since 24-Dec-2026: at 31 GB it no
# longer fitted its upload window, rclone cannot resume a file, and each retry
# re-sent it from zero. Set FULL_ARCHIVE_DAYS=7 to bring it back.
# The mirror never deletes files, so a photo removed in the app can still be
# restored from it.
log "Updating uploaded-files mirror..."
mkdir -p "$MIRROR_DIR/uploads"
MIRROR_OK=0
UP_SRC=""
if docker ps --format '{{.Names}}' | grep -q "^${APP_CONTAINER}$"; then
  UP_SRC="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "'"$UPLOADS_MOUNT"'"}}{{.Source}}{{end}}{{end}}' "$APP_CONTAINER" 2>/dev/null)"
  if [ -n "$UP_SRC" ] && [ -d "$UP_SRC" ] && command -v rsync >/dev/null 2>&1; then
    if $LOWPRIO rsync -a "$UP_SRC/" "$MIRROR_DIR/uploads/"; then MIRROR_OK=1; fi
  else
    # No host volume or no rsync: stream from the container (slower, still incremental on disk).
    if $LOWPRIO docker exec "$APP_CONTAINER" sh -c 'cd /app/PUBLIC && tar -cf - uploads 2>/dev/null'          | $LOWPRIO tar -xf - -C "$MIRROR_DIR" --keep-newer-files 2>/dev/null; then MIRROR_OK=1; fi
  fi
  [ "$MIRROR_OK" = 1 ] && log "Uploads mirror OK ($(du -sh "$MIRROR_DIR/uploads" 2>/dev/null | cut -f1))" || log "WARN: uploads mirror update failed."
else log "WARN: app container not running — skipping uploads."; fi

if [ "$FULL_ARCHIVE_DAYS" -gt 0 ]; then
LATEST_TAR="$(find "$UPLOAD_DIR" -name 'jms_uploads_*.tar.gz' -type f -mtime "-${FULL_ARCHIVE_DAYS}" 2>/dev/null | sort | tail -1)"
if [ "$MIRROR_OK" = 1 ] && [ -z "$LATEST_TAR" ]; then
  UP_FILE="$UPLOAD_DIR/jms_uploads_${TS}.tar.gz"
  log "Making full uploads archive (every ${FULL_ARCHIVE_DAYS} days)..."
  if $LOWPRIO tar -czf "$UP_FILE.part" -C "$MIRROR_DIR" uploads 2>/dev/null && mv "$UP_FILE.part" "$UP_FILE"; then
    log "Full uploads archive OK: $(basename "$UP_FILE") ($(du -k "$UP_FILE" | cut -f1) KB)"
  else log "WARN: full uploads archive failed."; rm -f "$UP_FILE.part" "$UP_FILE"; UP_FILE=""; fi
else
  log "Full uploads archive not due (latest: $(basename "${LATEST_TAR:-none}"))."
fi
fi

rotate() {
  local dir="$1" pat="$2" keep="$3" n
  n="$(find "$dir" -name "$pat" -type f 2>/dev/null | wc -l)"
  if [ "$n" -gt "$keep" ]; then
    find "$dir" -name "$pat" -type f | sort | head -n "$((n - keep))" | while read -r f; do rm -f "$f" && log "Rotated: $(basename "$f")"; done
  fi
}
rotate "$DUMP_DIR" "jms_db_*.sql.gz" "$KEEP_DB_DUMPS"
rotate "$UPLOAD_DIR" "jms_uploads_*.tar.gz" "$KEEP_UPLOAD_TARS"

PHOTOS_MARK="$BACKUP_ROOT/.last-photos-drive-ok"   # mtime = last complete photo copy on Drive
PHOTOS_OK=0; PHOTOS_STALE=0

DB_OFFSITE="skipped"
if command -v rclone >/dev/null 2>&1 && rclone listremotes 2>/dev/null | grep -q "^${RCLONE_REMOTE}:"; then
  M="$(date +%Y-%m)"
  # Drive upload order = priority: DB dump (must) -> full uploads
  # archive (only if enabled) -> incremental uploaded-files mirror. Every step is
  # time-boxed so the whole run always finishes inside the workflow's SSH
  # timeout; before this, a slow or rate-limited mirror sync (Drive 403
  # rateLimitExceeded) was killed at 60 min and the run failed even though the
  # DB copy was already on Drive.
  # --drive-chunk-size 64M: 8x fewer upload requests than the default 8M.
  # Fewer low-level retries: a rate-limited file fails fast and is retried
  # next run instead of backing off for many minutes.
  RC_FLAGS="--transfers 1 --tpslimit 4 --drive-chunk-size 64M --retries 3 --low-level-retries 4 --stats 0"
  [ "${RCLONE_BWLIMIT}" != "0" ] && RC_FLAGS="$RC_FLAGS --bwlimit ${RCLONE_BWLIMIT}"
  if rclone config show "$RCLONE_REMOTE" 2>/dev/null | grep -Eq '^client_id *= *[^ ]'; then :; else
    echo "[backup][WARN] rclone remote '${RCLONE_REMOTE}' uses rclone's SHARED Google client ID, which is rate-limited across all rclone users (403 rateLimitExceeded, very slow uploads). Set up your own client ID: docs/OPS-SETUP.md section 1b." >&2
  fi
  log "Uploading to Google Drive (${RCLONE_REMOTE}:${RCLONE_DEST}, bwlimit=${RCLONE_BWLIMIT})..."

  if $LOWPRIO timeout "${DB_UPLOAD_TIMEOUT:-20m}" rclone copy "$DB_FILE" "${RCLONE_REMOTE}:${RCLONE_DEST}/db/${M}/" --no-traverse $RC_FLAGS 2>&1; then
    DB_OFFSITE="ok"; log "Drive: DB uploaded."
  else
    DB_OFFSITE="failed"; log "WARN: Drive DB upload failed."
  fi

  if [ -n "$UP_FILE" ] && [ -f "$UP_FILE" ]; then
    # Full archive (~31 GB in Dec-2026) goes up only on the runs that make one.
    # At 8 MB/s that is over 60 min and rclone cannot resume: raise
    # FULL_UPLOAD_TIMEOUT (and the workflow's command_timeout) if you enable it.
    if $LOWPRIO timeout "${FULL_UPLOAD_TIMEOUT:-60m}" rclone copy "$UP_FILE" "${RCLONE_REMOTE}:${RCLONE_DEST}/uploads/${M}/" --no-traverse $RC_FLAGS 2>&1; then
      log "Drive: full uploads archive uploaded."
    else log "WARN: Drive full uploads archive failed or ran out of time."; fi
  fi

  # Uploaded files are mirrored one by one (only new/changed files) so a
  # single photo can be restored without the full archive. Thumbnail caches
  # are skipped: the app rebuilds them and they are thousands of tiny files
  # that burn Drive's request quota. --max-duration + soft cutoff stops
  # starting new files when time is up; the rest go up next run.
  # A 403 rate limit can end a run within seconds, so retry inside the window.
  if [ "$MIRROR_OK" = 1 ]; then
    MIRROR_MIN="${MIRROR_MAX_MIN:-15}"
    MIRROR_END=$(( $(date +%s) + MIRROR_MIN * 60 ))
    [ -f "$PHOTOS_MARK" ] || touch "$PHOTOS_MARK"   # start the age clock on the first run
    for ATTEMPT in 1 2 3 4 5; do
      LEFT=$(( MIRROR_END - $(date +%s) ))
      [ "$LEFT" -gt 0 ] || break
      MIRROR_RC=0
      $LOWPRIO timeout "$((LEFT + 300))s" rclone copy "$MIRROR_DIR/uploads" "${RCLONE_REMOTE}:${RCLONE_DEST}/uploads-files/" \
        $RC_FLAGS --fast-list --max-duration "${LEFT}s" --cutoff-mode soft --log-level ERROR \
        --exclude "/thumbs/**" --exclude ".thumbs/**" 2>&1 | tail -n 20 || MIRROR_RC=$?
      if [ "$MIRROR_RC" = 0 ]; then PHOTOS_OK=1; touch "$PHOTOS_MARK"; break; fi
      # 10 = --max-duration reached, 124 = timeout: the window is used up.
      case "$MIRROR_RC" in 10|124) break ;; esac
      log "Drive: photo copy attempt $ATTEMPT stopped (rclone exit $MIRROR_RC)."
      [ "$ATTEMPT" -lt 5 ] && sleep "${MIRROR_RETRY_WAIT:-60}"
    done
    if [ "$PHOTOS_OK" = 1 ]; then log "Drive: uploaded files are all on Drive."
    else log "WARN: Drive uploaded-files copy incomplete (continues next run)."; fi
  fi
  if [ -f "$PHOTOS_MARK" ] && [ -n "$(find "$PHOTOS_MARK" -mmin "+$((PHOTOS_MAX_AGE_DAYS * 1440))")" ]; then PHOTOS_STALE=1; fi
  # Retention: delete for real instead of moving to Drive's trash (trash
  # counts against storage and had grown past 1 TiB).
  rclone delete "${RCLONE_REMOTE}:${RCLONE_DEST}/db"      --min-age 35d --drive-use-trash=false 2>/dev/null || true
  # Old full archives go only when every photo is on Drive one by one; until
  # then an old archive may be the only offsite copy.
  if [ "$PHOTOS_OK" = 1 ]; then
    rclone delete "${RCLONE_REMOTE}:${RCLONE_DEST}/uploads" --min-age 35d --drive-use-trash=false 2>/dev/null || true
  fi
else
  echo "[backup][OFFSITE-WARNING] rclone remote '${RCLONE_REMOTE}' is NOT configured — the ONLY backup copy lives on this VPS. A disk/VPS loss would lose all backups. Set up the 'gdrive' remote (docs/OPS-SETUP.md)." >&2
  if [ "${STRICT_OFFSITE:-0}" = "1" ]; then
    fail "STRICT_OFFSITE=1 and no offsite remote configured — refusing to report success without an offsite copy."
  fi
  log "NOTE: Google Drive skipped. Local copy only: $DB_FILE"
fi

DISK_PCT="$(df --output=pcent "$BACKUP_ROOT" 2>/dev/null | tail -1 | tr -dc '0-9')"
if [ -n "${DISK_PCT:-}" ] && [ "$DISK_PCT" -ge "$DISK_WARN_PCT" ]; then
  echo "[backup][DISK-ALERT] Disk at ${DISK_PCT}% (>= ${DISK_WARN_PCT}%) on $(hostname)" >&2
fi
log "DONE. Latest: $(basename "$DB_FILE") | Drive DB copy: ${DB_OFFSITE} | Disk: ${DISK_PCT:-?}%"
# The DB dump is the backup that matters: if it did not reach Drive there is no
# fresh offsite copy, so fail the run (the workflow emails an alert). One missed
# photo run only warns; days without a complete photo copy fail the run too.
[ "$DB_OFFSITE" = "failed" ] && fail "DB dump is saved on the VPS but did NOT reach Google Drive."
[ "$PHOTOS_STALE" = 1 ] && fail "DB backup is OK, but the photos on Google Drive have not been complete for more than ${PHOTOS_MAX_AGE_DAYS} days."
exit 0
