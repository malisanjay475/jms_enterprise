#!/usr/bin/env bash
# ============================================================
# JMS Enterprise — decrypt an age-encrypted offsite backup
# ============================================================
# Backups uploaded to Google Drive by vps-backup-to-cloud.sh are encrypted with
# age when BACKUP_AGE_RECIPIENT is set (docs/BACKUP-ENCRYPTION.md). Only the
# owner's PRIVATE key (kept offline, never on the VPS or in GitHub) opens them.
#
# Run this on a trusted machine that has the private key file, or copy the key
# onto the restore server only for the restore and delete it afterwards.
#
# Usage:
#   scripts/decrypt-backup.sh -i KEYFILE FILE.age [FILE2.age ...]
#       writes FILE (the name without .age) next to each input; never overwrites.
#   scripts/decrypt-backup.sh -i KEYFILE -o OUT FILE.age
#       writes to OUT; "-o -" streams to stdout, e.g. straight into psql:
#   scripts/decrypt-backup.sh -i key.txt -o - jms_db_2026-12-14_06-00.sql.gz.age \
#       | gunzip | docker exec -i jms-enterprise-v1-db-1 psql -U jms_v1 jms_v1
#
# KEYFILE is the file made by `age-keygen -o KEYFILE` (it may itself be
# passphrase-protected with `age -p`; age then asks for the passphrase).
# Exit 0 = all files decrypted (and .gz outputs pass `gzip -t`).
# ============================================================
set -euo pipefail

usage() { sed -n '12,19p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
die()   { echo "[decrypt][ERROR] $*" >&2; exit 1; }

KEY=""; OUT=""
while getopts ":i:o:h" opt; do
  case "$opt" in
    i) KEY="$OPTARG" ;;
    o) OUT="$OPTARG" ;;
    *) usage ;;
  esac
done
shift $((OPTIND - 1))
[ -n "$KEY" ] && [ "$#" -ge 1 ] || usage
[ -r "$KEY" ] || die "key file '$KEY' not readable."
command -v age >/dev/null 2>&1 || die "age is not installed (apt-get install age, brew install age, or https://github.com/FiloSottile/age/releases)."
if [ -n "$OUT" ] && [ "$#" -ne 1 ]; then die "-o works with exactly one input file."; fi
if grep -q 'AGE-SECRET-KEY-' "$KEY" 2>/dev/null; then
  perms="$(stat -c %a "$KEY" 2>/dev/null || stat -f %Lp "$KEY" 2>/dev/null || echo '')"
  case "$perms" in ""|*00) ;; *) echo "[decrypt][WARN] key file '$KEY' is accessible to other users (mode $perms); chmod 600 it." >&2 ;; esac
fi

for in_file in "$@"; do
  [ -f "$in_file" ] || die "'$in_file' not found."
  out_file="${OUT:-${in_file%.age}}"
  if [ "$out_file" = "-" ]; then
    age -d -i "$KEY" "$in_file"
    continue
  fi
  [ "$out_file" != "$in_file" ] || die "'$in_file' does not end in .age; give -o OUT."
  [ ! -e "$out_file" ] || die "'$out_file' already exists; not overwriting."
  echo "[decrypt] $in_file -> $out_file" >&2
  if ! age -d -i "$KEY" -o "$out_file.part" "$in_file"; then
    rm -f "$out_file.part"; die "decryption of '$in_file' failed (wrong key or damaged file)."
  fi
  mv "$out_file.part" "$out_file"
  case "$out_file" in
    *.gz) gzip -t "$out_file" || die "'$out_file' decrypted but is not a valid gzip file." ;;
  esac
  echo "[decrypt] OK: $out_file ($(du -k "$out_file" | cut -f1) KB)" >&2
done
