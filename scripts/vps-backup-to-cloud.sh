#!/usr/bin/env bash
# ============================================================
# JMS Enterprise — VPS Backup to Cloud (Google Drive via rclone)
# ============================================================
# Runs on the VPS. Called by .github/workflows/scheduled-backup.yml over SSH.
#   bash scripts/vps-backup-to-cloud.sh
# Steps: pg_dump+gzip, incremental uploads mirror (rsync), weekly full uploads tar,
#        rotate, rclone->Google Drive (if set), disk check.
# Exit 0 = DB backup created (and on Drive, if configured). Exit 1 = DB backup or its
# Drive upload FAILED (workflow alerts). Uploaded-files copies are best-effort.
# One-time VPS setup (docs/OPS-SETUP.md): install rclone, `rclone config` remote "gdrive".
#
# Offsite encryption (docs/BACKUP-ENCRYPTION.md):
#   BACKUP_AGE_RECIPIENT="age1..."   one or more age PUBLIC keys (space/comma separated).
#       Set  -> every file sent to Drive is encrypted with age first (*.age); only the
#               owner's offline private key can open it. The VPS never holds that key.
#       Unset -> old behaviour (plaintext upload) plus a loud WARNING.
#   BACKUP_REQUIRE_ENCRYPTION=1      never upload plaintext: fail instead.
#   BACKUP_MIRROR_PLAINTEXT=1        with encryption on, still upload the per-file
#                                    uploads mirror (photos) UNENCRYPTED (default: skip it).
#   Any of these may also be set as KEY=value lines in /etc/jms-backup.env (BACKUP_ENV_FILE)
#   on the VPS; a non-empty environment value wins.
#   Local copies on the VPS stay plaintext (the live database is on the same disk, and
#   verify-backup-restore.sh / backup-db.sh restore need them).
# ============================================================
set -uo pipefail

BACKUP_ROOT="${BACKUP_ROOT:-/var/jms-backups}"
DB_CONTAINER="${DB_CONTAINER:-jms-enterprise-v1-db-1}"
APP_CONTAINER="${APP_CONTAINER:-jms-enterprise-v1-app-1}"
RCLONE_REMOTE="${RCLONE_REMOTE:-gdrive}"
RCLONE_DEST="${RCLONE_DEST:-JMS-Backups}"
KEEP_DB_DUMPS="${KEEP_DB_DUMPS:-28}"   # 7 days at 4/day (Drive keeps 35 days)
KEEP_UPLOAD_TARS="${KEEP_UPLOAD_TARS:-1}"   # ~18 GB each (Dec-2026); Drive keeps 35 days
FULL_ARCHIVE_DAYS="${FULL_ARCHIVE_DAYS:-7}"  # make a full uploads tar only every N days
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

# --- Offsite encryption (age, public-key) ----------------------------------
# ENCRYPT: 1 = encrypt before upload; 0 = plaintext upload (legacy);
#          blocked = do NOT upload anything (encryption wanted but unavailable).
BACKUP_ENV_FILE="${BACKUP_ENV_FILE:-/etc/jms-backup.env}"
conf_value() {   # read KEY=value from BACKUP_ENV_FILE without sourcing it
  [ -r "$BACKUP_ENV_FILE" ] || return 0
  sed -n "s/^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}$1=//p" "$BACKUP_ENV_FILE" | tail -1 | sed -e 's/^["'\'']//' -e 's/["'\'']$//'
}
BACKUP_AGE_RECIPIENT="${BACKUP_AGE_RECIPIENT:-$(conf_value BACKUP_AGE_RECIPIENT)}"
BACKUP_REQUIRE_ENCRYPTION="${BACKUP_REQUIRE_ENCRYPTION:-$(conf_value BACKUP_REQUIRE_ENCRYPTION)}"
BACKUP_MIRROR_PLAINTEXT="${BACKUP_MIRROR_PLAINTEXT:-$(conf_value BACKUP_MIRROR_PLAINTEXT)}"
# age release used only when neither `age` nor apt can provide it. sha256 of the
# official release tarballs (github.com/FiloSottile/age/releases/tag/v1.2.1).
AGE_VERSION="v1.2.1"
AGE_SHA256_AMD64="7df45a6cc87d4da11cc03a539a7470c15b1041ab2b396af088fe9990f7c79d50"
AGE_SHA256_ARM64="57fd79a7ece5fe501f351b9dd51a82fbee1ea8db65a8839db17f5c080245e99f"

ENCRYPT=0
ENCRYPT_REASON=""
AGE_BIN=""
# Staging under BACKUP_ROOT (not /tmp, which may be a small tmpfs); removed on exit.
ENC_TMP="$(mktemp -d "$BACKUP_ROOT/.offsite-tmp.XXXXXX")" || fail "cannot create temp dir in $BACKUP_ROOT"
trap 'rm -rf "$ENC_TMP"' EXIT
RECIPIENTS_FILE="$ENC_TMP/recipients.txt"

ensure_age() {
  if command -v age >/dev/null 2>&1; then AGE_BIN="$(command -v age)"; return 0; fi
  local local_bin="$BACKUP_ROOT/bin/age"
  if [ -x "$local_bin" ]; then AGE_BIN="$local_bin"; return 0; fi
  local sudo_cmd=""
  [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null && sudo_cmd="sudo -n"
  if command -v apt-get >/dev/null 2>&1 && { [ "$(id -u)" -eq 0 ] || [ -n "$sudo_cmd" ]; }; then
    log "age not found - installing it with apt (Ubuntu 22.04+/Debian 12+)..."
    # shellcheck disable=SC2086  # $sudo_cmd is empty or "sudo -n": must word-split
    timeout 300 $sudo_cmd env DEBIAN_FRONTEND=noninteractive apt-get install -y -q age >/dev/null 2>&1 \
      || { timeout 300 $sudo_cmd apt-get update -q >/dev/null 2>&1 \
           && timeout 300 $sudo_cmd env DEBIAN_FRONTEND=noninteractive apt-get install -y -q age >/dev/null 2>&1; } || true
    if command -v age >/dev/null 2>&1; then AGE_BIN="$(command -v age)"; return 0; fi
  fi
  local arch sha
  case "$(uname -m)" in
    x86_64|amd64)  arch=amd64; sha="$AGE_SHA256_AMD64" ;;
    aarch64|arm64) arch=arm64; sha="$AGE_SHA256_ARM64" ;;
    *) log "WARN: no pinned age binary for $(uname -m)."; return 1 ;;
  esac
  local url="https://github.com/FiloSottile/age/releases/download/${AGE_VERSION}/age-${AGE_VERSION}-linux-${arch}.tar.gz"
  log "Downloading age ${AGE_VERSION} (${arch}) release binary..."
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --max-time 120 -o "$ENC_TMP/age.tgz" "$url" || return 1
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 120 -O "$ENC_TMP/age.tgz" "$url" || return 1
  else
    log "WARN: neither curl nor wget available to download age."; return 1
  fi
  if ! echo "$sha  $ENC_TMP/age.tgz" | sha256sum -c --status; then
    log "WARN: age download sha256 MISMATCH - refusing to use it."; return 1
  fi
  tar -xzf "$ENC_TMP/age.tgz" -C "$ENC_TMP" age/age || return 1
  mkdir -p "$BACKUP_ROOT/bin" && install -m 0755 "$ENC_TMP/age/age" "$local_bin" || return 1
  AGE_BIN="$local_bin"
  log "age installed at $local_bin"
}

setup_encryption() {
  if [ -z "$BACKUP_AGE_RECIPIENT" ]; then
    if [ "$BACKUP_REQUIRE_ENCRYPTION" = "1" ]; then
      ENCRYPT=blocked; ENCRYPT_REASON="BACKUP_REQUIRE_ENCRYPTION=1 but BACKUP_AGE_RECIPIENT is not set"
    else
      echo "[backup][WARNING] ==================================================================" >&2
      echo "[backup][WARNING] BACKUP_AGE_RECIPIENT is NOT set: backups are uploaded to Google Drive" >&2
      echo "[backup][WARNING] UNENCRYPTED. Anyone who gets into that Drive can read the whole database." >&2
      echo "[backup][WARNING] Set it up: docs/BACKUP-ENCRYPTION.md" >&2
      echo "[backup][WARNING] ==================================================================" >&2
    fi
    return 0
  fi
  local r n=0
  : > "$RECIPIENTS_FILE"
  for r in $(printf '%s' "$BACKUP_AGE_RECIPIENT" | tr ',;' '  '); do
    if printf '%s' "$r" | grep -Eq '^age1[0-9a-z]{20,}$'; then
      echo "$r" >> "$RECIPIENTS_FILE"; n=$((n + 1))
    else
      ENCRYPT=blocked; ENCRYPT_REASON="BACKUP_AGE_RECIPIENT contains an entry that is not an age public key (age1...): '${r:0:12}...'"
      return 0
    fi
  done
  [ "$n" -gt 0 ] || { ENCRYPT=blocked; ENCRYPT_REASON="BACKUP_AGE_RECIPIENT has no keys"; return 0; }
  ensure_age || { ENCRYPT=blocked; ENCRYPT_REASON="age is not installed and could not be installed"; return 0; }
  if ! echo "jms-age-selftest" | "$AGE_BIN" -R "$RECIPIENTS_FILE" > /dev/null 2>"$ENC_TMP/age.err"; then
    ENCRYPT=blocked; ENCRYPT_REASON="age rejected BACKUP_AGE_RECIPIENT: $(head -c 300 "$ENC_TMP/age.err")"
    return 0
  fi
  ENCRYPT=1
  log "Offsite encryption ON: age ($("$AGE_BIN" --version 2>/dev/null)), ${n} recipient key(s)."
  # A crontab line that rclone-syncs the raw backup folder (old vps-cron-setup.sh)
  # would still upload plaintext and silently undo this.
  if crontab -l 2>/dev/null | grep -v '^[[:space:]]*#' | grep -Eq 'rclone[[:space:]]+(sync|copy).*JMS-Backups'; then
    echo "[backup][WARNING] This user's crontab still has an 'rclone sync/copy ... JMS-Backups' line: it uploads the PLAINTEXT local backup folder and defeats encryption. Remove it (docs/BACKUP-ENCRYPTION.md, step 6)." >&2
  fi
}
setup_encryption
if [ "$ENCRYPT" = "blocked" ]; then
  echo "[backup][ERROR] Offsite encryption required but unavailable: ${ENCRYPT_REASON}. NOTHING will be uploaded to Drive this run (local backup still made)." >&2
fi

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
# times and an 18 GB archive went to Drive every day. Now:
#   1. every run: rsync only new/changed files into uploads-mirror/ (seconds);
#   2. every FULL_ARCHIVE_DAYS: one full tar for Drive (KEEP_UPLOAD_TARS kept).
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

rotate() {
  local dir="$1" pat="$2" keep="$3" n
  n="$(find "$dir" -name "$pat" -type f 2>/dev/null | wc -l)"
  if [ "$n" -gt "$keep" ]; then
    find "$dir" -name "$pat" -type f | sort | head -n "$((n - keep))" | while read -r f; do rm -f "$f" && log "Rotated: $(basename "$f")"; done
  fi
}
rotate "$DUMP_DIR" "jms_db_*.sql.gz" "$KEEP_DB_DUMPS"
rotate "$UPLOAD_DIR" "jms_uploads_*.tar.gz" "$KEEP_UPLOAD_TARS"

DB_OFFSITE="skipped"
if [ "$ENCRYPT" = "blocked" ]; then
  DB_OFFSITE="failed"
  log "Drive upload SKIPPED: encryption is required but unavailable (${ENCRYPT_REASON})."
elif command -v rclone >/dev/null 2>&1 && rclone listremotes 2>/dev/null | grep -q "^${RCLONE_REMOTE}:"; then
  M="$(date +%Y-%m)"
  # Drive upload order = priority: DB dump (must) -> daily full uploads archive
  # -> incremental uploaded-files mirror (nice to have). Every step is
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

  # DB dump. Encrypted: the .gz is encrypted into a short-lived .age file in a
  # staging dir, that file is uploaded, then deleted (the plaintext .gz stays
  # local only, as before).
  DB_UPLOAD_SRC="$DB_FILE"
  if [ "$ENCRYPT" = 1 ]; then
    DB_UPLOAD_SRC="$ENC_TMP/$(basename "$DB_FILE").age"
    if ! $LOWPRIO "$AGE_BIN" -R "$RECIPIENTS_FILE" -o "$DB_UPLOAD_SRC" "$DB_FILE"; then
      rm -f "$DB_UPLOAD_SRC"; DB_UPLOAD_SRC=""
      log "WARN: age encryption of the DB dump FAILED - not uploading it."
    fi
  fi
  if [ -z "$DB_UPLOAD_SRC" ]; then
    DB_OFFSITE="failed"
  elif $LOWPRIO timeout "${DB_UPLOAD_TIMEOUT:-20m}" rclone copy "$DB_UPLOAD_SRC" "${RCLONE_REMOTE}:${RCLONE_DEST}/db/${M}/" --no-traverse $RC_FLAGS 2>&1; then
    DB_OFFSITE="ok"; log "Drive: DB uploaded ($(basename "$DB_UPLOAD_SRC"))."
  else
    DB_OFFSITE="failed"; log "WARN: Drive DB upload failed."
  fi
  [ "$ENCRYPT" = 1 ] && [ -n "$DB_UPLOAD_SRC" ] && rm -f "$DB_UPLOAD_SRC"

  if [ -n "$UP_FILE" ] && [ -f "$UP_FILE" ]; then
    # Full archive (~18 GB in Dec-2026) goes up only on the days one is made.
    # At 8 MB/s that is ~40 min; rclone cannot resume, so keep the limit generous.
    if [ "$ENCRYPT" = 1 ]; then
      # Stream-encrypt straight into Drive (rclone rcat): no second ~18 GB file on disk.
      UP_REMOTE="${RCLONE_REMOTE}:${RCLONE_DEST}/uploads/${M}/$(basename "$UP_FILE").age"
      # shellcheck disable=SC2086  # $RC_FLAGS is a flag list, split on purpose (as elsewhere)
      if $LOWPRIO "$AGE_BIN" -R "$RECIPIENTS_FILE" < "$UP_FILE" \
           | $LOWPRIO timeout "${FULL_UPLOAD_TIMEOUT:-60m}" rclone rcat "$UP_REMOTE" $RC_FLAGS 2>&1; then
        log "Drive: full uploads archive uploaded (encrypted: $(basename "$UP_REMOTE"))."
      else
        log "WARN: Drive encrypted full uploads archive failed or ran out of time."
        rclone deletefile "$UP_REMOTE" --drive-use-trash=false >/dev/null 2>&1 || true   # no half-written archive
      fi
    elif $LOWPRIO timeout "${FULL_UPLOAD_TIMEOUT:-60m}" rclone copy "$UP_FILE" "${RCLONE_REMOTE}:${RCLONE_DEST}/uploads/${M}/" --no-traverse $RC_FLAGS 2>&1; then
      log "Drive: full uploads archive uploaded."
    else log "WARN: Drive full uploads archive failed or ran out of time."; fi
  fi

  # Uploaded files are mirrored one by one (only new/changed files) so a
  # single photo can be restored without the full archive. Thumbnail caches
  # are skipped: the app rebuilds them and they are thousands of tiny files
  # that burn Drive's request quota. --max-duration + soft cutoff stops
  # starting new files when time is up; the rest go up next run.
  # This per-file mirror is plaintext by nature. With encryption ON it is
  # skipped (photos then go offsite only inside the encrypted full archive,
  # every FULL_ARCHIVE_DAYS) unless BACKUP_MIRROR_PLAINTEXT=1 explicitly
  # accepts plaintext photos on Drive. BACKUP_REQUIRE_ENCRYPTION=1 always wins.
  MIRROR_UPLOAD=1
  if [ "$ENCRYPT" = 1 ]; then
    if [ "$BACKUP_MIRROR_PLAINTEXT" = "1" ] && [ "$BACKUP_REQUIRE_ENCRYPTION" != "1" ]; then
      log "NOTE: BACKUP_MIRROR_PLAINTEXT=1 - uploaded-files mirror still goes to Drive UNENCRYPTED."
    else
      MIRROR_UPLOAD=0
      log "Drive: uploaded-files mirror skipped (plaintext; photos go offsite in the encrypted full archive)."
    fi
  fi
  if [ "$MIRROR_OK" = 1 ] && [ "$MIRROR_UPLOAD" = 1 ]; then
    MIRROR_MIN="${MIRROR_MAX_MIN:-15}"
    MIRROR_FLAGS="--fast-list --max-duration ${MIRROR_MIN}m --cutoff-mode soft --log-level ERROR"
    if $LOWPRIO timeout "$((MIRROR_MIN + 5))m" rclone copy "$MIRROR_DIR/uploads" "${RCLONE_REMOTE}:${RCLONE_DEST}/uploads-files/"          $RC_FLAGS $MIRROR_FLAGS --exclude "/thumbs/**" --exclude ".thumbs/**" 2>&1 | tail -n 20; then
      log "Drive: uploaded-files mirror synced (or partly, if time ran out — continues next run)."
    else log "WARN: Drive uploaded-files mirror sync incomplete (continues next run)."; fi
  fi
  # Retention: delete for real instead of moving to Drive's trash (trash
  # counts against storage and had grown past 1 TiB).
  rclone delete "${RCLONE_REMOTE}:${RCLONE_DEST}/db"      --min-age 35d --drive-use-trash=false 2>/dev/null || true
  rclone delete "${RCLONE_REMOTE}:${RCLONE_DEST}/uploads" --min-age 35d --drive-use-trash=false 2>/dev/null || true   # daily archives only; uploads-files/ is kept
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
case "$ENCRYPT" in 1) ENC_STATE="age-encrypted" ;; blocked) ENC_STATE="BLOCKED" ;; *) ENC_STATE="PLAINTEXT" ;; esac
log "DONE. Latest: $(basename "$DB_FILE") | Drive DB copy: ${DB_OFFSITE} (${ENC_STATE}) | Disk: ${DISK_PCT:-?}%"
# The DB dump is the backup that matters: if it did not reach Drive there is no
# fresh offsite copy, so fail the run (the workflow emails an alert). Uploaded
# files are best-effort and only warn.
[ "$ENCRYPT" = "blocked" ] && fail "Offsite encryption required but unavailable (${ENCRYPT_REASON}). DB dump is saved on the VPS only; nothing was uploaded."
[ "$DB_OFFSITE" = "failed" ] && fail "DB dump is saved on the VPS but did NOT reach Google Drive."
exit 0
