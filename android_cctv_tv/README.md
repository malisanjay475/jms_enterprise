# CCTV Viewer (Android TV)

Part of JMS Enterprise. Source: `android_cctv_tv/`.

Watch your Hikvision, Dahua or CP Plus DVR/NVR cameras live on any Android TV or Google TV over your home network. The app plays the DVR's RTSP streams directly, so you don't need the cloud, Hik-Connect or a mouse.

## Build the APK

The APK is built in CI by `.github/workflows/android-cctv-tv-apk.yml` runs on every push or PR
that touches `android_cctv_tv/`.

- Every run uploads a **debug APK** (Actions → latest run → Artifacts → `jms-cctv-tv-debug-apk`).
  It installs beside the release app as "com.cctvviewer.tv.debug".
- With the signing secrets set it also builds a **signed release APK** with the same JMS key as
  the QC and Shifting apps, so each new build installs over the last one.
- On push to `main` the release APK is published to the JMS server feed
  (`/api/qc-app/publish`, `app=cctv` → `https://jmsocean.cloud/qc-app/cctv/`).
  `versionCode` = 1000 + the run number, so it always goes up. Bump `versionName` in
  `app/build.gradle.kts` for each app release.

Local builds still work in Android Studio (File → Open this folder → Build APK(s)).

## Updates

The app checks `https://jmsocean.cloud/qc-app/cctv/version.json` on start (at most every 6 hours)
and from **Settings → Check for updates**. Leave the Auto-update URL blank to use it. When a newer
version is there it offers to download it, checks the file's size and SHA-256 against the feed,
and opens the Android installer.

**TVs that have the hand-built v1.0 / v1.1 installed** were signed with a different key. Uninstall
the old app once, then install the JMS release APK. The settings (DVR IP, password) have to be
entered again after that.

## Install on the TV

- **Pen drive:** copy the APK onto a USB drive. On the TV, open it with a file manager such as "File Commander" or "X-plore", then allow "Install unknown apps" when the TV asks.
- **ADB over Wi-Fi:** on the TV, go to Settings → Device Preferences → About and press Build 7 times. Then turn on Developer options → USB/Network debugging. On the PC, run:
  ```
  adb connect <TV-IP>:5555
  adb install -r app-release.apk
  ```
- **Send Files to TV app:** install it on both your phone and the TV, then send the APK from the phone to the TV.

CCTV Viewer then appears in the TV launcher with its own banner.

## Setup

Press Back and choose Manage NVRs to add, edit or remove a recorder. Choose View NVR to filter the grid or restore All NVRs. Each profile has a separate address, login and channel range. Saving a profile returns to All NVRs. Existing single-recorder settings remain available under NVR 1. The layout, rotation interval and update URL apply to the entire TV.

Only the visible page plays. The grid staggers startup and disables audio decoding. Start with four tiles for lower-powered TVs. The TV requires RTSP on a reachable LAN or VPN. The proprietary Hikvision server service on port 8000 works in Windows Lite only.

On first launch enter the following settings.

- A name for the recorder
- Brand: Hikvision, Dahua/CP Plus or Custom
- DVR IP address, such as `192.168.1.64`. You can find it on the DVR under Menu → Network.
- RTSP port: normally 554
- Username and password: the same ones you use on the DVR
- Number of cameras and the first channel number
- Layout (1, 4, 9 or 16 per screen) and auto-rotate

The DVR password stays on the TV only: it is kept in the app's private storage and left out of Android backups.

## Remote control

| Screen | Key | Action |
|---|---|---|
| Grid | D-pad | Move between cameras |
| Grid | OK | Open the camera full screen in HD |
| Grid | Right at the right edge / Left at the left edge | Next / previous page |
| Grid | CH+ / CH-, FF / REW | Next / previous page |
| Grid | 1–9 | Open that tile full screen |
| Grid | Back | Manage NVRs / View NVR / Reload / Updates / Exit |
| Grid | Long-press OK, or Menu | Manage NVRs |
| Full screen | Left / Right | Previous / next camera |
| Full screen | Up / Down | Switch between HD and SD stream |
| Full screen | OK | Reconnect |
| Full screen | Back | Return to the grid |

## Stream URLs used

- Hikvision: `rtsp://user:pass@IP:554/Streaming/Channels/101` (HD), `.../102` (sub-stream)
- Dahua / CP Plus: `rtsp://user:pass@IP:554/cam/realmonitor?channel=1&subtype=0` (HD), `subtype=1` (sub-stream)

## Troubleshooting

- **"Reconnecting…" forever:** check the IP, password and port. Test the URL in VLC on your PC (Media → Open Network Stream). On Hikvision, make sure RTSP is enabled and set Authentication to "digest/basic" under Network → Advanced.
- **Black tiles in the 16-camera view:** many TVs can only decode 4–8 videos at once. Use the 4 or 9 layout, and set the DVR's sub-stream to H.264 at a low resolution.
- **H.265 cameras:** older TVs may not decode H.265. Switch the camera to H.264 in the DVR's encoding settings.
- **Remote viewing outside your home** needs a VPN or port forwarding. The app is built for the local network.
