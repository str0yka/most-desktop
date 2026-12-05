!include "${PROJECT_DIR}\build\most-location.nsh"
!include "${PROJECT_DIR}\build\most-options.nsh"
!include "${PROJECT_DIR}\build\most-uninstall-data.nsh"

!define MOST_RESTART_MANAGER_FILES_IN_USE 234

!macro defineMostProcessCheck PREFIX
  Function ${PREFIX}MostFilesInUse
    System::Store s
    System::Call '$SYSDIR\rstrtmgr.dll::RmStartSession(*i .r1, i 0, w .r2) i .r0'
    ${If} $0 == 0
      StrCpy $2 "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      StrCpy $3 "$INSTDIR\resources\tunnel\tunnel.exe"
      System::Call '*(&w${NSIS_MAX_STRLEN} r2) p .r2'
      System::Call '*(&w${NSIS_MAX_STRLEN} r3) p .r3'
      System::Call '*(p r2, p r3) p .r4'
      System::Call '$SYSDIR\rstrtmgr.dll::RmRegisterResources(i r1, i 2, p r4, i 0, p 0, i 0, p 0) i .r0'
      System::Free $4
      System::Free $3
      System::Free $2
      ${If} $0 == 0
        System::Call '$SYSDIR\rstrtmgr.dll::RmGetList(i r1, *i 0, *i 0, p 0, *i 0) i .r0'
      ${EndIf}
      System::Call '$SYSDIR\rstrtmgr.dll::RmEndSession(i r1) i'
    ${EndIf}
    System::Store 'p0 l'
  FunctionEnd

  Function ${PREFIX}RequireMostClosed
    Push $0
    Retry:
    Call ${PREFIX}MostFilesInUse
    Pop $0
    ${If} $0 == 0
      Pop $0
      Return
    ${EndIf}
    ${IfNot} ${Silent}
      ${If} $0 == ${MOST_RESTART_MANAGER_FILES_IN_USE}
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(MostCloseBeforeChanging)" IDRETRY Retry
      ${Else}
        MessageBox MB_OK|MB_ICONSTOP "$(MostCannotCheckRunning)"
      ${EndIf}
    ${EndIf}
    SetErrorLevel 2
    Quit
  FunctionEnd
!macroend

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    !insertmacro MOST_OPTIONS_DEFINE
  !endif
  !insertmacro defineMostLocation
  !ifdef BUILD_UNINSTALLER
    !insertmacro defineMostProcessCheck un.
    !insertmacro MOST_UNINSTALL_DATA_DEFINE
  !else
    !insertmacro defineMostProcessCheck ""
  !endif
!macroend

!macro customCheckAppRunning
  !ifdef BUILD_UNINSTALLER
    ${If} ${Silent}
      Call un.MostUseRegisteredLocation
    ${Else}
      Call un.MostCheckLocation
    ${EndIf}
    Call un.RequireMostClosed
  !else
    Call RequireMostClosed
    Call MostPrepareLocation
    !include "${PROJECT_DIR}\build\machine-upgrade.nsh"
  !endif
!macroend

!macro customWelcomePage
  Page custom MostInstallPage MostInstallPageLeave
!macroend

!macro customInit
  Call MostInitializeLocation
  !insertmacro MOST_OPTIONS_INIT
!macroend

!macro customUnInit
  Call un.MostUseRegisteredLocation
  Call un.MostCheckLocation
  !insertmacro MOST_UNINSTALL_DATA_INIT
!macroend

!macro customInstall
  !insertmacro MOST_OPTIONS_APPLY
!macroend

!macro customUnInstall
  !insertmacro MOST_OPTIONS_UNINSTALL
!macroend

!macro customFinishPage
  !insertmacro MOST_OPTIONS_FINISH
!macroend

!macro customUnWelcomePage
  !insertmacro MOST_UNINSTALL_DATA_PAGE
!macroend
