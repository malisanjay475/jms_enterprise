# JMS CCTV Viewer for Windows

Run JMS-CCTV-Viewer-Setup.exe on Windows x64. The per-user installer adds desktop and Start menu shortcuts. Press S for Settings. Select your recorder brand, enter its address and port, and use a viewing-only account. Confirm the channel count and click Save. Double-click a tile for the main stream.

For Hikvision on port 8000, use JMS-CCTV-Viewer-Standalone-Setup.exe. This edition contains the five required 32-bit SDK libraries and runs independently of iVMS. The standard edition uses iVMS-4200 Lite under Program Files. The viewer uses the local SDK over TCP and passes video to FFmpeg over a pipe. On digital-only recorders starting at input 33, use camera numbers 1 through 32. Each active tile uses one recorder session. Four random loopback ports keep all 16 tiles streaming within Chromium connection limits. No inbound network access is required. Other ports use RTSP.

Use a private network or VPN. The recorder's client port may differ from its RTSP port. The viewer saves the password with Windows encryption under the current user's profile. In RTSP mode FFmpeg receives the RTSP URL as a process argument, so privileged local process inspection may reveal it. Keep credentials out of custom templates and use the placeholders.

## Development and release

Run npm ci, npm run hik and npm start in this directory. For generated video, set JMS_CCTV_TEST=1 in the development shell and use localhost with an empty username in an isolated test profile. Leave this variable unset for live video. The Hikvision helper requires the Windows .NET Framework 4.x x86 C# compiler at build time. Run npm run build:win for the installer in dist.

For a local standalone build after npm ci, run `node scripts/build-standalone.js "<x86 SDK directory>"`. Supply the folder containing HCNetSDK.dll and HCNetSDKCom. The installer goes in dist/standalone. Keep vendor libraries out of Git and the standard CI feed. Standalone installs require manual updates with another standalone installer to preserve SDK support. To revert, reinstall the standard edition with iVMS available.

The Windows workflow builds on changes to this app on main. Deploy the backend with the cctvpc feed before manually running Build JMS CCTV Viewer on main to publish. The workflow reuses QC_PUBLISH_USER and QC_PUBLISH_PASS. Increment version and versionCode together for every release. Verify /qc-app/cctvpc/version.json lists the installer size and SHA-256. Standard clients check at launch and every four hours. To roll back a published build, release the prior code with a higher versionCode. Uninstall a local copy through Windows Settings.

## JMS CCTV Lite for Windows

For a Hikvision recorder on port 8000, run JMS-CCTV-Lite-Setup.exe. This separate native Windows viewer uses one login per visible recorder and the bundled x86 SDK to play up to 16 channels directly. It needs Windows .NET Framework 4.5 or later. The full viewer remains available for RTSP, custom URLs and automatic page rotation.

Open NVRs and choose Add NVR. Give each recorder a name and enter its server address, port, login and channel range. Choose a recorder to view, edit or remove it, or choose All NVRs for a combined grid. Only the visible page streams. New profiles appear after the existing cameras.

Lite reads the original single-recorder settings as NVR 1. Saving profiles or layout writes the multi-recorder format. For a downgrade keep a backup of the original settings.json or re-enter one recorder in the older viewer. Passwords are protected by Windows for the current user. Lite keeps its own profile in %LOCALAPPDATA%\JMS CCTV Lite and leaves it in place when uninstalled. Changes to the other viewer do not sync. The live count tracks decoded frames every two seconds. After six consecutive missed samples Lite restarts that channel. Use Retry after a failed login.

Double-click a camera for its main stream. Double-click again or press Esc to return. Left and right arrows switch pages or cameras. F11 toggles full screen.

For a local build use PowerShell from CCTV_PC_APP with the 32-bit SDK and playback libraries and NSIS 3 installed. Run .\lite\build.ps1 -Sdk "<SDK folder>" -MakeNsis "<path to makensis.exe>". The output is dist\JMS-CCTV-Lite-Setup.exe. Lite is updated manually. Close the viewer before reinstalling. To roll back, close Lite and open JMS CCTV Viewer.
