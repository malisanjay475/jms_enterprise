# Encrypted offsite backups (age)

`scripts/vps-backup-to-cloud.sh` (run every 6 h by `.github/workflows/scheduled-backup.yml`)
puts the database dump, the uploaded photos and (if `FULL_ARCHIVE_DAYS` is set) a full
uploads archive on Google Drive. With encryption
on, every file is encrypted on the VPS with [age](https://github.com/FiloSottile/age)
**before** it leaves the VPS. Someone who gets into the Drive account, or the rclone
token on the VPS, only sees `*.age` files they cannot open.

It uses **public-key** encryption:

| Key | Where it lives | Can do |
|-----|----------------|--------|
| Public key `age1...` | GitHub secret/variable `BACKUP_AGE_RECIPIENT` and/or `/etc/jms-backup.env` on the VPS | encrypt only |
| Private key `AGE-SECRET-KEY-1...` | **Owner only:** password manager + an offline copy (paper / USB). **Never** on the VPS, in GitHub, in the repo, or in email/chat | decrypt |

So a hacked VPS or a leaked GitHub secret still cannot read old backups.

> **If you lose every copy of the private key, the encrypted backups can never be
> opened.** Nobody can recover them. Keep two copies in different places (step 2).

## What changes when it is on

| | Encryption OFF (`BACKUP_AGE_RECIPIENT` empty) | Encryption ON |
|---|---|---|
| Drive `db/<month>/` | `jms_db_*.sql.gz` (plaintext) | `jms_db_*.sql.gz.age` |
| Drive `uploads/<month>/` (full archive, only with `FULL_ARCHIVE_DAYS` > 0; off by default) | `jms_uploads_*.tar.gz` | `jms_uploads_*.tar.gz.age` (streamed into Drive, no extra copy on disk) |
| Drive `uploads-files/` (photo-by-photo mirror) | uploaded each run, plaintext | **skipped**: photos go offsite only inside the encrypted full archive. **Set `FULL_ARCHIVE_DAYS=7`** with encryption, or photos have no offsite copy (the run log warns every time). `BACKUP_MIRROR_PLAINTEXT=1` keeps uploading the mirror unencrypted instead, if you accept that |
| Local copies on the VPS (`/opt/jms-backups`) | plaintext | plaintext, unchanged (the live database sits on the same disk; the monthly restore test and `backup-db.sh restore` use them) |
| Run log | loud `[backup][WARNING] ... UNENCRYPTED` | `Offsite encryption ON` and `Drive DB copy: ok (age-encrypted)` |

Settings (environment, or `KEY=value` lines in `/etc/jms-backup.env` on the VPS; a
non-empty environment value wins):

| Setting | Meaning |
|---------|---------|
| `BACKUP_AGE_RECIPIENT` | one or more `age1...` public keys, separated by spaces or commas. Any one matching private key can decrypt |
| `BACKUP_REQUIRE_ENCRYPTION=1` | never upload plaintext. If the key is missing/invalid or `age` cannot be installed, nothing is uploaded and the run fails (alert email). The local dump is still made |
| `BACKUP_MIRROR_PLAINTEXT=1` | with encryption on, still upload the per-file photo mirror unencrypted. Ignored when `BACKUP_REQUIRE_ENCRYPTION=1` |

If `BACKUP_AGE_RECIPIENT` is set but wrong, or `age` cannot be installed, the script
does **not** fall back to plaintext: it uploads nothing and fails the run, so you get
the alert email.

`age` on the VPS: the script uses an installed `age`, otherwise installs it with
`apt-get install age` (Ubuntu 22.04+ / Debian 12+; needs root or passwordless sudo),
otherwise downloads the official v1.2.1 release binary from GitHub, checks its
pinned sha256, and keeps it at `/opt/jms-backups/bin/age`. You can also install it
yourself first: `sudo apt-get install -y age`.

---

## Turning it on (owner, about 20 minutes)

### 1. Make the key pair on YOUR computer (not on the VPS)

Install age:
- Windows: download `age-v1.2.1-windows-amd64.zip` from
  https://github.com/FiloSottile/age/releases, unzip, and run `age-keygen.exe` / `age.exe` from that folder.
- macOS: `brew install age`
- Ubuntu/Debian: `sudo apt-get install age`

Then:
```bash
age-keygen -o jms-backup-key.txt
# prints:  Public key: age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs...
```
`jms-backup-key.txt` is the **private key** file. Its last line starts with
`AGE-SECRET-KEY-1`. The `age1...` line is the **public key**; it is also written at
the top of the file as `# public key: age1...`.

### 2. Store the private key in two places

1. **Password manager** (Bitwarden, 1Password, KeePass, ...): new secure note
   "JMS backup decryption key", paste the **whole** contents of `jms-backup-key.txt`
   (all 3 lines).
2. **Offline copy**: print the file and keep the paper somewhere safe (office
   safe / locker), **and/or** copy it to a USB stick kept away from the office PC.
3. Delete `jms-backup-key.txt` from the Downloads/Desktop folder once both copies exist
   (keep it only in a protected folder if you restore often).

Optional, recommended: make a **second** key pair (for example for a trusted
partner, or a second safe) and give both public keys to the backup. Either private
key can then decrypt, so losing one is not fatal:
`BACKUP_AGE_RECIPIENT="age1aaa... age1bbb..."`.

Optional: protect the key file with a passphrase: `age -p -o jms-backup-key.txt.age jms-backup-key.txt`
(age 1.1 or newer can then use `-i jms-backup-key.txt.age` directly and asks for the passphrase).

### 3. Check the key works before switching on

```bash
echo "hello jms" | age -r age1YOUR_PUBLIC_KEY > test.age
age -d -i jms-backup-key.txt test.age      # must print: hello jms
```

### 4. Give the PUBLIC key to the backup

Either (or both):
- **GitHub** → repo → Settings → Secrets and variables → Actions →
  New repository secret → name `BACKUP_AGE_RECIPIENT`, value `age1...` (only the
  public key; two keys separated by a space). A repository *variable* with the same
  name also works.
- **VPS**: `sudo nano /etc/jms-backup.env` and add
  `BACKUP_AGE_RECIPIENT=age1...`. Used when the GitHub value is empty, and also when
  the script is run by hand on the VPS.

Never put the `AGE-SECRET-KEY-1...` line anywhere on the VPS or in GitHub.

### 5. Run one backup and check

GitHub → Actions → "Scheduled Database & Offsite Backup" → Run workflow. In the log:
```
[backup] Offsite encryption ON: age (...), 1 recipient key(s).
[backup] Drive: DB uploaded (jms_db_....sql.gz.age).
[backup] DONE. ... | Drive DB copy: ok (age-encrypted) | ...
```
In Google Drive, `JMS-Backups/db/<YYYY-MM>/` now has a `.sql.gz.age` file.

### 6. Make sure nothing else uploads plaintext

`scripts/vps-cron-setup.sh` without a key adds a cron line that copies the
**plaintext** `/opt/jms-backups/dumps` folder to Drive every 6 hours (older installs:
the whole folder every 30 minutes), which would undo this. The backup log warns if it sees one. On the VPS:
```bash
sudo crontab -l | grep -n rclone
```
If it shows an `rclone sync "/opt/jms-backups..." "gdrive:JMS-Backups..."` line, put the key line
in `/etc/jms-backup.env` (step 4) and re-run the installer, which then leaves that
line out and keeps the local `backup-db.sh` dumps:
```bash
sudo bash /opt/jms-enterprise/scripts/vps-cron-setup.sh
sudo crontab -l | grep -n rclone   # should print nothing now
```
(Or remove the line by hand with `sudo crontab -e`.) Offsite copies then come only
from the encrypted 6-hourly run, so Drive holds a DB copy at most ~6 h old; the
local 30-minute dumps (last 24 h) stay on the VPS.

### 7. Prove a restore works (see "Restoring" below) — then turn on the strict mode

On the VPS, add to `/etc/jms-backup.env`:
```
BACKUP_REQUIRE_ENCRYPTION=1
```
From then on a missing/broken key makes the run fail (and email you) instead of
uploading plaintext.

### 8. Delete the old unencrypted copies from Drive (manual, after step 7)

Do this only after you have decrypted and checked at least one `.age` backup.
Nothing here is automated on purpose.

- `db/` and `uploads/`: the existing 35-day retention deletes the old plaintext
  `*.sql.gz` / `*.tar.gz` files by itself. To remove them sooner, on the VPS:
  ```bash
  rclone ls  gdrive:JMS-Backups/db      --exclude '*.age'          # look first
  rclone delete gdrive:JMS-Backups/db      --exclude '*.age' --drive-use-trash=false --dry-run
  rclone delete gdrive:JMS-Backups/db      --exclude '*.age' --drive-use-trash=false
  rclone delete gdrive:JMS-Backups/uploads --exclude '*.age' --drive-use-trash=false   # same, dry-run first
  ```
- `uploads-files/` (plaintext photo-by-photo mirror) is **never** deleted by the
  retention. With encryption on it is no longer updated. Once a full encrypted
  `uploads/<month>/jms_uploads_*.tar.gz.age` exists and you have test-decrypted it:
  ```bash
  rclone size  gdrive:JMS-Backups/uploads-files
  rclone purge gdrive:JMS-Backups/uploads-files --drive-use-trash=false --dry-run
  rclone purge gdrive:JMS-Backups/uploads-files --drive-use-trash=false
  ```
- Any other plaintext folders the old cron line created at the top of
  `JMS-Backups/` (`dumps/`, `uploads-mirror/`): check with `rclone lsd gdrive:JMS-Backups` and delete the same way.
- In the Google Drive web UI, empty the **Trash** too.

---

## Restoring

1. Download the `.age` file(s) from Drive (web UI, or on a machine with rclone:
   `rclone copy gdrive:JMS-Backups/db/2026-12/jms_db_2026-12-14_06-00.sql.gz.age .`).
2. Decrypt on a trusted machine that has the private key:
   ```bash
   scripts/decrypt-backup.sh -i jms-backup-key.txt jms_db_2026-12-14_06-00.sql.gz.age
   # -> jms_db_2026-12-14_06-00.sql.gz  (checked with gzip -t)
   ```
   Without the repo (e.g. Windows): `age -d -i jms-backup-key.txt -o jms_db_....sql.gz jms_db_....sql.gz.age`.
   The uploads archive works the same way (`jms_uploads_*.tar.gz.age` -> `.tar.gz`).
3. Continue with the normal restore in [RECOVERY.md](RECOVERY.md) — the decrypted
   file is exactly the `.sql.gz` / `.tar.gz` the script made, e.g.
   `bash scripts/backup-db.sh restore /opt/jms-backups/jms_db_....sql.gz`.
   To decrypt directly on the VPS, copy the key there only for the restore, then
   remove it: `shred -u jms-backup-key.txt`. Or stream it without writing the
   plaintext dump:
   ```bash
   scripts/decrypt-backup.sh -i key.txt -o - jms_db_....sql.gz.age | gunzip \
     | docker exec -i jms-enterprise-v1-db-1 psql -U jms_v1 jms_v1
   ```

Practice this once (into a throwaway database, as `verify-backup-restore.sh` does)
so you know the key and the steps work before you need them. The monthly
"Backup Restore Test" workflow checks the plaintext dumps on the VPS, not the
encrypted Drive copies (the VPS cannot decrypt them by design), so this manual
check is the only test of the Drive copies.

## Rollback (back to the old behaviour)

1. Delete the `BACKUP_AGE_RECIPIENT` GitHub secret/variable, and remove the
   `BACKUP_AGE_RECIPIENT` and `BACKUP_REQUIRE_ENCRYPTION` lines from
   `/etc/jms-backup.env` on the VPS.
2. The next run uploads plaintext exactly as before (with the WARNING in the log).
   Nothing on the VPS needs to be undone; local backups were never changed.
3. Keep the private key: `.age` files already on Drive still need it until the
   35-day retention removes them.

To remove the code as well, revert the commit that added this file; the script then
behaves byte-for-byte as before.
