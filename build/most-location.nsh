!include "nsDialogs.nsh"

Var MostRegisteredPath
Var MostLocationStatus

!ifndef BUILD_UNINSTALLER
  Var MostLocationField
!endif

!macro mostRunHelper ARGS
  InitPluginsDir
  ClearErrors
  File /oname=$PLUGINSDIR\installer-helper.exe "${PROJECT_DIR}\dist\installer-helper.exe"
  ${If} ${Errors}
    StrCpy $MostLocationStatus 5
  ${Else}
    nsExec::Exec '"$PLUGINSDIR\installer-helper.exe" ${ARGS}'
    Pop $MostLocationStatus
  ${EndIf}
!macroend

!macro defineMostLocationMessages
  LangString MostCloseBeforeChanging 1033 "Close Most and wait for the VPN to disconnect. Then select Retry."
  LangString MostCloseBeforeChanging 1049 "Закройте Most и дождитесь отключения VPN. Затем нажмите «Повторить»."
  LangString MostCannotCheckRunning 1033 "Setup could not check whether Most is running. Windows error: $0."
  LangString MostCannotCheckRunning 1049 "Мастер не смог проверить, запущен ли Most. Ошибка Windows: $0."
  LangString MostLocationInvalid 1033 "Choose a separate folder on an internal NTFS drive with a path up to 210 characters long."
  LangString MostLocationInvalid 1049 "Выберите отдельную папку на внутреннем диске NTFS с путём до 210 символов."
  LangString MostLocationUnsafe 1033 "Choose a folder protected from changes by standard users."
  LangString MostLocationUnsafe 1049 "Выберите папку, защищённую от изменений обычными пользователями Windows."
  LangString MostLocationNotEmpty 1033 "Choose a new or empty folder."
  LangString MostLocationNotEmpty 1049 "Выберите новую или пустую папку."
  LangString MostLocationFailed 1033 "Setup could not verify the installation folder."
  LangString MostLocationFailed 1049 "Мастер не смог проверить папку установки."
  LangString MostVersionNewer 1033 "A newer version of Most is already installed."
  LangString MostVersionNewer 1049 "На компьютере уже установлена более новая версия Most."
  LangString MostVersionUnknown 1033 "Setup could not determine the installed version of Most."
  LangString MostVersionUnknown 1049 "Мастер не смог определить установленную версию Most."
  LangString MostLocationTitle 1033 "Install Most"
  LangString MostLocationTitle 1049 "Установка Most"
  LangString MostLocationLabel 1033 "Installation folder"
  LangString MostLocationLabel 1049 "Папка установки"
  LangString MostLocationBrowse 1033 "Browse…"
  LangString MostLocationBrowse 1049 "Обзор…"
  LangString MostLocationUpgrade 1033 "Most will be installed in its current folder."
  LangString MostLocationUpgrade 1049 "Мастер установит Most в его текущую папку."
!macroend

!macro defineMostLocationResult PREFIX
  Function ${PREFIX}MostReportLocationResult
    ${If} $MostLocationStatus == 0
      Return
    ${EndIf}
    ${IfNot} ${Silent}
      ${Switch} $MostLocationStatus
        ${Case} 2
          MessageBox MB_OK|MB_ICONEXCLAMATION "$(MostLocationInvalid)"
          ${Break}
        ${Case} 3
          MessageBox MB_OK|MB_ICONEXCLAMATION "$(MostLocationUnsafe)"
          ${Break}
        ${Case} 4
          MessageBox MB_OK|MB_ICONEXCLAMATION "$(MostLocationNotEmpty)"
          ${Break}
        ${Default}
          MessageBox MB_OK|MB_ICONSTOP "$(MostLocationFailed)"
      ${EndSwitch}
    ${EndIf}
  FunctionEnd
!macroend

!macro defineMostLocation
  !insertmacro defineMostLocationMessages

  !ifdef BUILD_UNINSTALLER
    !insertmacro defineMostLocationResult un.

    Function un.MostUseRegisteredLocation
      ReadRegStr $MostRegisteredPath HKLM "${INSTALL_REGISTRY_KEY}" "InstallLocation"
      ${If} $MostRegisteredPath == ""
        StrCpy $MostLocationStatus 5
        Call un.MostReportLocationResult
        SetErrorLevel 2
        Quit
      ${EndIf}
      StrCpy $INSTDIR $MostRegisteredPath
    FunctionEnd

    Function un.MostCheckLocation
      !insertmacro mostRunHelper 'check installed "$INSTDIR"'
      Call un.MostReportLocationResult
      ${If} $MostLocationStatus != 0
        SetErrorLevel 2
        Quit
      ${EndIf}
    FunctionEnd
  !else
    !insertmacro defineMostLocationResult ""

    Function MostInitializeLocation
      ReadRegStr $MostRegisteredPath HKLM "${INSTALL_REGISTRY_KEY}" "InstallLocation"
      ${If} $MostRegisteredPath == ""
        StrCpy $INSTDIR "$PROGRAMFILES64\${APP_FILENAME}"
        Return
      ${EndIf}
      StrCpy $INSTDIR $MostRegisteredPath
      ReadRegStr $0 HKLM "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
      !insertmacro mostRunHelper 'compare "${VERSION}" "$0"'
      ${If} $MostLocationStatus == 0
        Return
      ${EndIf}
      ${IfNot} ${Silent}
        ${If} $MostLocationStatus == 9
          MessageBox MB_OK|MB_ICONEXCLAMATION "$(MostVersionNewer)"
        ${Else}
          MessageBox MB_OK|MB_ICONSTOP "$(MostVersionUnknown)"
        ${EndIf}
      ${EndIf}
      SetErrorLevel 2
      Quit
    FunctionEnd

    Function MostPrepareLocation
      ${If} $MostRegisteredPath == ""
        !insertmacro mostRunHelper 'prepare fresh "$INSTDIR"'
      ${Else}
        !insertmacro mostRunHelper 'check installed "$INSTDIR"'
      ${EndIf}
      Call MostReportLocationResult
      ${If} $MostLocationStatus != 0
        SetErrorLevel 2
        Quit
      ${EndIf}
    FunctionEnd

    Function MostInstallPage
      !insertmacro MUI_HEADER_TEXT "$(MostLocationTitle)" "$(MostLocationLabel)"
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}

      ${NSD_CreateLabel} 0 0 100% 12u "$(MostLocationLabel)"
      Pop $0
      ${NSD_CreateText} 0 16u 100% 14u "$INSTDIR"
      Pop $MostLocationField
      ${If} $MostRegisteredPath == ""
        ${NSD_CreateButton} 0 34u 72u 14u "$(MostLocationBrowse)"
        Pop $0
        ${NSD_OnClick} $0 MostBrowseLocation
      ${Else}
        SendMessage $MostLocationField ${EM_SETREADONLY} 1 0
        ${NSD_CreateLabel} 0 34u 100% 20u "$(MostLocationUpgrade)"
        Pop $0
      ${EndIf}
      GetDlgItem $0 $HWNDPARENT 1
      SendMessage $0 ${WM_SETTEXT} 0 "STR:$(^InstallBtn)"
      !insertmacro MOST_OPTIONS_SHOW
      nsDialogs::Show
    FunctionEnd

    Function MostBrowseLocation
      Pop $0
      ${NSD_GetText} $MostLocationField $0
      nsDialogs::SelectFolderDialog "$(MostLocationLabel)" "$0"
      Pop $0
      ${If} $0 != error
        ${NSD_SetText} $MostLocationField "$0"
      ${EndIf}
    FunctionEnd

    Function MostInstallPageLeave
      ${If} $MostRegisteredPath == ""
        ${NSD_GetText} $MostLocationField $INSTDIR
        !insertmacro mostRunHelper 'prepare fresh "$INSTDIR"'
      ${Else}
        !insertmacro mostRunHelper 'check installed "$INSTDIR"'
      ${EndIf}
      Call MostReportLocationResult
      ${If} $MostLocationStatus != 0
        Abort
      ${EndIf}
      !insertmacro MOST_OPTIONS_READ
    FunctionEnd
  !endif
!macroend
