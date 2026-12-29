Unicode True
Name "JMS CCTV Lite"
OutFile "..\dist\JMS-CCTV-Lite-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\JMS CCTV Lite"
RequestExecutionLevel user
SetCompressor /SOLID lzma
Icon "..\assets\icon.ico"
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles
Section
  SetOutPath "$INSTDIR"
  File "..\dist\lite\JMS-CCTV-Lite.exe"
  File "..\dist\lite\*.dll"
  SetOutPath "$INSTDIR\HCNetSDKCom"
  File "..\dist\lite\HCNetSDKCom\*.dll"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\JMS CCTV Lite.lnk" "$INSTDIR\JMS-CCTV-Lite.exe"
  CreateShortcut "$SMPROGRAMS\JMS CCTV Lite.lnk" "$INSTDIR\JMS-CCTV-Lite.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\JMSCCTVLite" "DisplayName" "JMS CCTV Lite"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\JMSCCTVLite" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  IfSilent +2
  Exec '"$INSTDIR\JMS-CCTV-Lite.exe"'
SectionEnd
Section "Uninstall"
  Delete "$DESKTOP\JMS CCTV Lite.lnk"
  Delete "$SMPROGRAMS\JMS CCTV Lite.lnk"
  Delete "$INSTDIR\JMS-CCTV-Lite.exe"
  Delete "$INSTDIR\HCNetSDKCom\HCPreview.dll"
  Delete "$INSTDIR\HCNetSDKCom\HCCoreDevCfg.dll"
  Delete "$INSTDIR\HCNetSDKCom\SystemTransform.dll"
  RMDir "$INSTDIR\HCNetSDKCom"
  Delete "$INSTDIR\HCCore.dll"
  Delete "$INSTDIR\HCNetSDK.dll"
  Delete "$INSTDIR\PlayCtrl.dll"
  Delete "$INSTDIR\SuperRender.dll"
  Delete "$INSTDIR\AudioRender.dll"
  Delete "$INSTDIR\OpenAL32.dll"
  Delete "$INSTDIR\YUVProcess.dll"
  Delete "$INSTDIR\MP_Render.dll"
  Delete "$INSTDIR\hpr.dll"
  Delete "$INSTDIR\HWDecode.dll"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\JMSCCTVLite"
SectionEnd
