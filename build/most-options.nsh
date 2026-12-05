!include nsDialogs.nsh

!macro MOST_OPTIONS_DEFINE
  Var MostStartMenuChoice
  Var MostDesktopChoice
  Var MostStartMenuCheckbox
  Var MostDesktopCheckbox

  LangString MostStartMenuLabel ${LANG_ENGLISH} "Create a Start menu shortcut"
  LangString MostStartMenuLabel ${LANG_RUSSIAN} "Создать ярлык в меню «Пуск»"
  LangString MostDesktopLabel ${LANG_ENGLISH} "Create a desktop shortcut"
  LangString MostDesktopLabel ${LANG_RUSSIAN} "Создать ярлык на рабочем столе"
  LangString MostLaunchLabel ${LANG_ENGLISH} "Launch Most"
  LangString MostLaunchLabel ${LANG_RUSSIAN} "Запустить Most"

  ; electron-builder's assisted section otherwise honors --force-run in silent mode.
  !undef isForceRun
  !define isForceRun "0 == 1"

  Function MostLaunchFromFinish
    ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" ""
  FunctionEnd
!macroend

!macro MOST_OPTIONS_SHORTCUT_STATE LINK OUT
  StrCpy ${OUT} ${BST_UNCHECKED}
  ${If} ${FileExists} "${LINK}"
    !insertmacro mostRunHelper 'shortcut "${LINK}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
    ${If} $MostLocationStatus == 0
      StrCpy ${OUT} ${BST_CHECKED}
    ${EndIf}
  ${EndIf}
!macroend

!macro MOST_OPTIONS_INIT
  StrCpy $MostStartMenuChoice ${BST_CHECKED}
  StrCpy $MostDesktopChoice ${BST_UNCHECKED}
  ${If} $MostRegisteredPath != ""
    SetShellVarContext all
    !insertmacro setLinkVars
    !insertmacro MOST_OPTIONS_SHORTCUT_STATE "$newStartMenuLink" $MostStartMenuChoice
    !insertmacro MOST_OPTIONS_SHORTCUT_STATE "$newDesktopLink" $MostDesktopChoice
  ${EndIf}
!macroend

!macro MOST_OPTIONS_SHOW
  ${NSD_CreateCheckbox} 0 70u 100% 12u "$(MostStartMenuLabel)"
  Pop $MostStartMenuCheckbox
  ${NSD_SetState} $MostStartMenuCheckbox $MostStartMenuChoice

  ${NSD_CreateCheckbox} 0 88u 100% 12u "$(MostDesktopLabel)"
  Pop $MostDesktopCheckbox
  ${NSD_SetState} $MostDesktopCheckbox $MostDesktopChoice
!macroend

!macro MOST_OPTIONS_READ
  ${NSD_GetState} $MostStartMenuCheckbox $MostStartMenuChoice
  ${NSD_GetState} $MostDesktopCheckbox $MostDesktopChoice
!macroend

!macro MOST_OPTIONS_CREATE_SHORTCUT LINK
  ${IfNot} ${FileExists} "${LINK}"
    ClearErrors
    CreateShortCut "${LINK}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 "" "" "${APP_DESCRIPTION}"
    ${IfNot} ${Errors}
      WinShell::SetLnkAUMI "${LINK}" "${APP_ID}"
    ${EndIf}
    ClearErrors
  ${EndIf}
!macroend

!macro MOST_OPTIONS_REMOVE_SHORTCUT LINK
  Push $0
  !insertmacro MOST_OPTIONS_SHORTCUT_STATE "${LINK}" $0
  ${If} $0 == ${BST_CHECKED}
    WinShell::UninstShortcut "${LINK}"
    Delete "${LINK}"
  ${EndIf}
  Pop $0
!macroend

!macro MOST_OPTIONS_APPLY
  SetShellVarContext all
  ${If} $MostStartMenuChoice == ${BST_CHECKED}
    !insertmacro createMenuDirectory
    !insertmacro MOST_OPTIONS_CREATE_SHORTCUT "$newStartMenuLink"
  ${Else}
    !insertmacro MOST_OPTIONS_REMOVE_SHORTCUT "$newStartMenuLink"
  ${EndIf}
  ${If} $MostDesktopChoice == ${BST_CHECKED}
    !insertmacro MOST_OPTIONS_CREATE_SHORTCUT "$newDesktopLink"
  ${Else}
    !insertmacro MOST_OPTIONS_REMOVE_SHORTCUT "$newDesktopLink"
  ${EndIf}
!macroend

!macro MOST_OPTIONS_UNINSTALL
  ${IfNot} ${isKeepShortcuts}
    SetShellVarContext all
    !insertmacro MOST_OPTIONS_REMOVE_SHORTCUT "$newStartMenuLink"
    !insertmacro MOST_OPTIONS_REMOVE_SHORTCUT "$newDesktopLink"
  ${EndIf}
!macroend

!macro MOST_OPTIONS_FINISH
  !define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  !define MUI_FINISHPAGE_RUN_FUNCTION MostLaunchFromFinish
  !define MUI_FINISHPAGE_RUN_TEXT "$(MostLaunchLabel)"
  !define MUI_FINISHPAGE_RUN_NOTCHECKED
  !insertmacro MUI_PAGE_FINISH
!macroend
