# JMS Supervisor (Android)

Full-screen app around the factory LOCAL server's Supervisor page
(`http://192.168.1.173:3001/supervisor.html`). The page itself comes from the
server, so design and logic changes reach phones with each server update; a new
APK is only needed to change the address or the app shell.

- Back goes back inside the page; the page has its own Refresh button.
- If the factory server can't be reached (phone not on factory Wi-Fi), a retry screen shows.
- Location permission is asked only when the page needs it (geofence on).

Built in CI only: `.github/workflows/android-supervisor-apk.yml` (debug APK
artifact on every run; signed release APK when the keystore secrets exist).
Change the address in `app/build.gradle.kts` (`START_URL`).
