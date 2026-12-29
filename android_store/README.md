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
- **Items** and **Entries**: search, filter, add an OR number, cancel, print labels.
- **Labels** and **Label printer**: see below.

A save is never booked twice: every line has its own id. When the answer does not arrive, the list is locked
and "Save again" asks the server with the same ids.

## Label printing
When the app is connected to a factory server that has a label printer (set once on the Store Stock page), the server
prints: phones and PCs share its line, and nothing is set on the phone. Otherwise the phone prints itself:

The phone draws the 150 x 100 mm label (`print/LabelArt.kt`, the same layout as `BACKEND/PUBLIC/assets/store-label.js`:
change both together) and sends it as TSPL to a TSC printer on the same Wi-Fi, port 9100. No computer is needed.
The label is turned by 90 degrees for a 100 mm wide roll. When labels run out, printing waits and goes on.
Before anything is sent the app asks the printer its name (SNMP) and its state: an office printer would print
our commands on paper, so it gets nothing. Any other printer can be used through Android printing. Printing over Bluetooth is not supported.

## Build and publish
`.github/workflows/android-store-apk.yml` runs the tests and builds a debug APK on every push. On `main` it builds
the signed release and publishes it to `/qc-app/store/`; phones update themselves from `/qc-app/store/version.json`.
Never commit a keystore or password.

Local (JDK 17, Android SDK 34): `gradle testDebugUnitTest assembleDebug`. The tests run the whole app against a made-up
server and printer and leave pictures of the screens in `app/build/screens`.
