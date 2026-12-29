# JMS Shifting — native Android app

Shop-floor app for the Shifting department: pick the **machine**, check the **job**, make
the **entry**. Labels carry no QR code any more, so the app has no scanner or camera.
Talks to the same `/api/shifting/*` endpoints as the web Shifting Supervisor page.

Login needs the **Shifting Supervisor App** access on the user.

## Screens
- **Machines** (opens first): every machine of the user's lines with its jobs, pieces ready to
  shift, packs and colours. Filters: Ready, On floor, No SFG std, All machines; lines; search.
- **Job**: produced / shifted / ready / waiting for QC, then the entry: colour, Send To, and
  packs, pieces or kg (each fills the others from the SFG std and piece weight).
- **History**: entries of this shift or earlier, by job or one by one.
- **Report**: Day / Night totals by destination, person and machine.
- **Shift team**: supervisor and incharge per line, asked at the start of every shift.
- Person icon: shift team, check for update, log out.

A save is never sent twice: when Wi-Fi drops before the answer, the app asks the server
whether the entry is there, and locks the form until it knows.

## Server
`BASE_URL` in `app/build.gradle.kts` (default: the factory LOCAL server
`http://192.168.1.173:3001/`).

## Build
GitHub Actions (`android-shifting-apk.yml`) builds
a debug APK on every push and, on `main` with the signing secrets, a signed release
that is auto-published to `/qc-app/shifting/`. Phones check
`/qc-app/shifting/version.json` and self-update.

Local build (JDK 17 + Android SDK): `gradle assembleDebug` in this folder.

Tests: `gradle testDebugUnitTest` runs the whole app on the JVM against a made-up server
(`FakeJms`) and leaves pictures of the screens in `app/build/screens`.
