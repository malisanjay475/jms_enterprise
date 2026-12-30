# JMS Store: native Android app

Phone app for the corrugated box store. Uses the same `/api/store/*` endpoints and rights as the
Store Stock web page (`BACKEND/PUBLIC/store_stock.html`).

## Screens
- **Login**: a factory server on its own Wi-Fi, or the main server. The main server asks for the phone's location.
- **Home**: scan, inward, outward, count, stock figures and what is below its minimum.
- **Scan**: as soon as a label is read, the item opens with its stock, the OR / JC of the label and its record.
  Typing the code works too. Labels printed before 1.309.0, with only the item code, still scan.
- **Inward / Outward / Stock count**: scan or search the items. The OR number is optional. An outward from a
  scanned label takes the order of that label.
- **Items** and **Entries**: search, filter, add an OR number, cancel.

A save is never booked twice: every line has its own id. When the answer does not arrive, the list is locked
and "Save again" asks the server with the same ids.

## Label printing
The phone does not print. Labels are printed on the Store Stock page on the PC.

## Build and publish
`.github/workflows/android-store-apk.yml` runs the tests and builds a debug APK on every push. On `main` it builds
the signed release and publishes it to `/qc-app/store/`; phones update themselves from `/qc-app/store/version.json`.
Never commit a keystore or password.

Local (JDK 17, Android SDK 34): `gradle testDebugUnitTest assembleDebug`. The tests run the whole app against a made-up
server and leave pictures of the screens in `app/build/screens`.
