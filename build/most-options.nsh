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
  System::Store s
  StrCpy $4 ${BST_UNCHECKED}
  ${If} ${FileExists} "${LINK}"
    System::Call 'ole32::CoInitialize(p 0) i .r0'
    ${If} $0 == 0
    ${OrIf} $0 == 1
      System::Call 'ole32::CoCreateInstance(g "{00021401-0000-0000-C000-000000000046}", p 0, i 1, g "{000214F9-0000-0000-C000-000000000046}", *p .r1) i .r0'
      ${If} $0 == 0
        System::Call '$1->0(g "{0000010B-0000-0000-C000-000000000046}", *p .r2) i .r0'
        ${If} $0 == 0
          System::Call '$2->5(w "${LINK}", i 0) i .r0'
          ${If} $0 == 0
            System::Call '$1->3(w .r3, i ${NSIS_MAX_STRLEN}, p 0, i 0) i .r0'
            ${If} $0 != 0
            ${OrIf} $3 != "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
              System::Call '$1->3(w .r3, i ${NSIS_MAX_STRLEN}, p 0, i 4) i .r0'
              StrCpy $5 $3 15
              ${If} $0 == 0
              ${AndIf} $5 == "%ProgramFiles%\"
                StrCpy $3 $3 "" 14
                StrCpy $3 "$PROGRAMFILES64$3"
              ${EndIf}
            ${EndIf}
            ${If} $0 == 0
            ${AndIf} $3 == "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
              StrCpy $4 ${BST_CHECKED}
            ${EndIf}
          ${EndIf}
          System::Call '$2->2()'
        ${EndIf}
        System::Call '$1->2()'
      ${EndIf}
      System::Call 'ole32::CoUninitialize()'
    ${EndIf}
  ${EndIf}
  System::Store 'p4 l'
  Pop ${OUT}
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
