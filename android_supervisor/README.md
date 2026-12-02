# JMS Supervisor (Android)

Full-screen app around the JMS Supervisor page. On first launch the phone picks
its server: Main (https://jmsocean.cloud), a factory LOCAL server (Dungra,
Shivani, Premier) or any other factory IP typed in. Hold the app icon > Change
server to switch later. The page itself comes from the server, so design and
logic changes reach phones with each server update; one APK serves every factory.

- Back goes back inside the page; the page has its own Refresh button.
- If the server can't be reached, a screen offers Try again and Change server.
- Location permission is asked only when the page needs it (geofence on).

Built in CI only: `.github/workflows/android-supervisor-apk.yml` (debug APK
artifact on every run; signed release APK when the keystore secrets exist).
Factory presets live in `ServerConfig.kt` (same list as the QC app).
