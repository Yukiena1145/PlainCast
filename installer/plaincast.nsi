Unicode true
SetCompressor /SOLID lzma

!define APPNAME "PlainCast"
!define APPVERSION "1.0.0"
!define PUBLISHER "PlainCast"
!define APPEXE "启动共享.cmd"

Name "${APPNAME}"
OutFile "PlainCast-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\PlainCast"
InstallDirRegKey HKCU "Software\PlainCast" "InstallDir"
RequestExecutionLevel user
Icon "plaincast.ico"
UninstallIcon "plaincast.ico"
ShowInstDetails show

!include "MUI2.nsh"

!define MUI_ABORTWARNING
!define MUI_ICON "plaincast.ico"
!define MUI_UNICON "plaincast.ico"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "plaincast.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APPEXE}"
!define MUI_FINISHPAGE_RUN_TEXT "启动 PlainCast"
!define MUI_FINISHPAGE_LINK "使用说明：双击黑窗口里的网址即可分享"
!define MUI_FINISHPAGE_LINK_LOCATION "https://example.invalid"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section "PlainCast 主程序（必需）" SecCore
  SectionIn RO
  SetOutPath "$INSTDIR"
  File /r "app\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\PlainCast" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PlainCast" "DisplayName" "PlainCast"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PlainCast" "DisplayIcon" "$INSTDIR\plaincast.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PlainCast" "DisplayVersion" "${APPVERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PlainCast" "Publisher" "${PUBLISHER}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PlainCast" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PlainCast" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PlainCast" "NoRepair" 1
SectionEnd

Section "创建桌面快捷方式" SecDesktop
  CreateShortCut "$DESKTOP\PlainCast.lnk" "$INSTDIR\${APPEXE}" "" "$INSTDIR\plaincast.ico" 0 SW_SHOWNORMAL "" "分享你的屏幕"
SectionEnd

Section "创建开始菜单项" SecStartMenu
  CreateDirectory "$SMPROGRAMS\PlainCast"
  CreateShortCut "$SMPROGRAMS\PlainCast\PlainCast.lnk" "$INSTDIR\${APPEXE}" "" "$INSTDIR\plaincast.ico" 0
  CreateShortCut "$SMPROGRAMS\PlainCast\卸载 PlainCast.lnk" "$INSTDIR\Uninstall.exe"
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\PlainCast.lnk"
  Delete "$SMPROGRAMS\PlainCast\PlainCast.lnk"
  Delete "$SMPROGRAMS\PlainCast\卸载 PlainCast.lnk"
  RMDir "$SMPROGRAMS\PlainCast"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PlainCast"
  DeleteRegKey HKCU "Software\PlainCast"
SectionEnd
