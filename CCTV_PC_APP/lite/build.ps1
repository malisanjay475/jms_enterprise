param([Parameter(Mandatory)][string]$Sdk, [string]$MakeNsis = "makensis.exe")
$ErrorActionPreference = "Stop"
Push-Location (Join-Path $PSScriptRoot "..")
try {
    New-Item -ItemType Directory -Force dist/lite/HCNetSDKCom | Out-Null
    foreach ($name in "HCNetSDK","HCCore","PlayCtrl","SuperRender","AudioRender","OpenAL32","YUVProcess","MP_Render","hpr","HWDecode") {
        Copy-Item -LiteralPath (Join-Path $Sdk "$name.dll") -Destination dist/lite
    }
    foreach ($name in "HCPreview","HCCoreDevCfg","SystemTransform") {
        Copy-Item -LiteralPath (Join-Path $Sdk "HCNetSDKCom/$name.dll") -Destination dist/lite/HCNetSDKCom
    }
    & "$env:windir/Microsoft.NET/Framework/v4.0.30319/csc.exe" /nologo /platform:x86 /target:winexe /optimize+ /win32icon:assets/icon.ico /r:System.Security.dll /r:System.Web.Extensions.dll /out:dist/lite/JMS-CCTV-Lite.exe .\lite\Viewer.cs
    if ($LASTEXITCODE) { throw "Lite compilation failed" }
    & $MakeNsis /V2 .\lite\Setup.nsi
    if ($LASTEXITCODE) { throw "Lite packaging failed" }
} finally { Pop-Location }
