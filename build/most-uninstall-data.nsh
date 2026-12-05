!include nsDialogs.nsh

!macro MOST_UNINSTALL_DATA_INIT
  # electron-builder also reads this switch inside its uninstall section.
  # Reject it here, using the same parser, before that section can run.
  ${GetParameters} $R0
  ${GetOptions} $R0 "--delete-app-data" $R1
  ${IfNot} ${Errors}
    ${IfNot} ${Silent}
      MessageBox MB_OK|MB_ICONSTOP "$(mostDataSwitchUnsupported)"
    ${EndIf}
    SetErrorLevel 2
    Quit
  ${EndIf}
  ClearErrors

  ${IfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
  ${AndIf} ${UAC_IsInnerInstance}
    StrCpy $R0 ""
    !insertmacro UAC_AsUser_Call Function un.MostDataGetAccount ${UAC_SYNCREGISTERS}
    StrCpy $mostDataAccount $R0
  ${EndIf}
!macroend

!macro MOST_UNINSTALL_DATA_PAGE
  UninstPage custom un.MostDataShow un.MostDataLeave
!macroend

!macro MOST_UNINSTALL_DATA_DEFINE
  !ifdef DELETE_APP_DATA_ON_UNINSTALL
    !error "Most profile cleanup requires an explicit wizard opt-in"
  !endif
  # The electron-builder NSIS stub and its System plug-in use the x86 ABI.
  !if ${NSIS_PTR_SIZE} != 4
    !error "Most profile cleanup expects the x86 NSIS stub"
  !endif

  Var mostDataAccount
  Var mostDataCheckbox
  Var mostDataConfirmed

  LangString mostDataTitle ${LANG_ENGLISH} "Uninstall Most"
  LangString mostDataTitle ${LANG_RUSSIAN} "Удаление Most"
  LangString mostDataSubtitle ${LANG_ENGLISH} "Choose whether to keep your Most data"
  LangString mostDataSubtitle ${LANG_RUSSIAN} "Выберите, сохранить ли ваши данные Most"
  LangString mostDataAccountLabel ${LANG_ENGLISH} "Windows account$\r$\n$mostDataAccount"
  LangString mostDataAccountLabel ${LANG_RUSSIAN} "Учётная запись Windows$\r$\n$mostDataAccount"
  LangString mostDataChoice ${LANG_ENGLISH} "Delete my Most data"
  LangString mostDataChoice ${LANG_RUSSIAN} "Удалить мои данные Most"
  LangString mostDataContents ${LANG_ENGLISH} "This deletes your subscriptions, selected server, settings, and cache."
  LangString mostDataContents ${LANG_RUSSIAN} "Будут удалены ваши подписки, выбранный сервер, настройки и кэш."
  LangString mostDataUnknown ${LANG_ENGLISH} "Your data will be kept because the Windows account that started the uninstall could not be verified."
  LangString mostDataUnknown ${LANG_RUSSIAN} "Ваши данные будут сохранены, так как не удалось подтвердить, из какой учётной записи Windows запущено удаление."
  LangString mostDataSwitchUnsupported ${LANG_ENGLISH} "To delete your Most data, start the uninstall without --delete-app-data and select the option in the wizard."
  LangString mostDataSwitchUnsupported ${LANG_RUSSIAN} "Чтобы удалить данные Most, запустите удаление без --delete-app-data и выберите этот вариант в мастере."
  LangString mostDataProfileIncomplete ${LANG_ENGLISH} "Most could not fully delete your profile and settings (%APPDATA%\tunnel-vpn)."
  LangString mostDataProfileIncomplete ${LANG_RUSSIAN} "Не удалось полностью удалить профиль и настройки Most (%APPDATA%\tunnel-vpn)."
  LangString mostDataCacheIncomplete ${LANG_ENGLISH} "Most could not fully delete your cached updates (%LOCALAPPDATA%\tunnel-vpn-updater)."
  LangString mostDataCacheIncomplete ${LANG_RUSSIAN} "Не удалось полностью удалить кэш обновлений Most (%LOCALAPPDATA%\tunnel-vpn-updater)."

  Function un.MostDataShow
    ${If} ${isUpdated}
      Abort
    ${EndIf}

    !insertmacro MUI_HEADER_TEXT "$(mostDataTitle)" "$(mostDataSubtitle)"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    ${If} $mostDataAccount == ""
      ${NSD_CreateLabel} 0 0 100% 44u "$(mostDataUnknown)"
      Pop $0
    ${Else}
      ${NSD_CreateLabel} 0 0 100% 24u "$(mostDataAccountLabel)"
      Pop $0
      ${NSD_CreateCheckbox} 0 28u 100% 14u "$(mostDataChoice)"
      Pop $mostDataCheckbox
      ${NSD_Uncheck} $mostDataCheckbox
      ${NSD_CreateLabel} 0 48u 100% 32u "$(mostDataContents)"
      Pop $0
    ${EndIf}

    nsDialogs::Show
  FunctionEnd

  Function un.MostDataLeave
    StrCpy $mostDataConfirmed ${BST_UNCHECKED}
    ${If} $mostDataAccount != ""
      ${NSD_GetState} $mostDataCheckbox $mostDataConfirmed
    ${EndIf}
  FunctionEnd

  Function un.onUninstSuccess
    ${If} $mostDataConfirmed == ${BST_CHECKED}
    ${AndIf} $mostDataAccount != ""
    ${AndIfNot} ${Silent}
    ${AndIfNot} ${isUpdated}
    ${AndIf} ${UAC_IsInnerInstance}
      StrCpy $R0 ""
      StrCpy $R1 3
      StrCpy $R2 $mostDataAccount
      !insertmacro UAC_AsUser_Call Function un.MostDataCleanAsUser ${UAC_SYNCREGISTERS}

      IntOp $0 $R1 & 1
      IntOp $1 $R1 & 2
      StrCpy $2 ""
      ${If} $0 != 0
        StrCpy $2 "$(mostDataProfileIncomplete)"
      ${EndIf}
      ${If} $1 != 0
        ${If} $2 != ""
          StrCpy $2 "$2$\r$\n$\r$\n"
        ${EndIf}
        StrCpy $2 "$2$(mostDataCacheIncomplete)"
      ${EndIf}
      ${If} $2 != ""
        MessageBox MB_OK|MB_ICONEXCLAMATION "$2"
      ${EndIf}
    ${EndIf}
  FunctionEnd

  # Read the initiating interactive token in the outer process.
  Function un.MostDataGetAccount
    StrCpy $R0 ""
    ${If} ${UAC_IsAdmin}
      Return
    ${EndIf}
    System::Alloc 68
    Pop $0
    ${If} $0 P= 0
      Return
    ${EndIf}
    System::Call 'advapi32::CreateWellKnownSid(i 11, p 0, p r0, *i 68) i .r1'
    ${If} $1 != 0
      System::Call 'advapi32::CheckTokenMembership(p 0, p r0, *i .r1) i .r2'
      ${If} $2 != 0
      ${AndIf} $1 != 0
        System::Call 'secur32::GetUserNameExW(i 2, w .r1, *i ${NSIS_MAX_STRLEN}) i .r2'
        ${If} $2 != 0
          StrCpy $R0 $1
        ${EndIf}
      ${EndIf}
    ${EndIf}
    System::Free $0
  FunctionEnd

  Function un.MostDataCleanAsUser
    StrCpy $R1 3
    Call un.MostDataGetAccount
    StrCmpS $R0 $R2 0 done
    ${If} $R0 != ""
      StrCpy $0 "{3EB685DB-65F9-4CF6-A03A-E3EF65729F3D}" # FOLDERID_RoamingAppData
      StrCpy $1 "tunnel-vpn"
      Call un.MostDataCleanKnownFolder
      Pop $0
      ${If} $0 == 0
        IntOp $R1 $R1 & 2
      ${EndIf}

      StrCpy $0 "{F1B32785-6FBA-4FCF-9D55-7B8E7F157091}" # FOLDERID_LocalAppData
      StrCpy $1 "tunnel-vpn-updater"
      Call un.MostDataCleanKnownFolder
      Pop $0
      ${If} $0 == 0
        IntOp $R1 $R1 & 1
      ${EndIf}
    ${EndIf}
    done:
  FunctionEnd

  Function un.MostDataCleanKnownFolder
    System::Store s
    StrCpy $9 1
    StrCpy $R3 0
    System::Call 'shell32::SHGetKnownFolderPath(g r0, i 0x4000, p 0, *p .R3) i .r3'
    ${If} $3 == 0
    ${AndIf} $R3 P<> 0
      System::Call 'kernel32::lstrlenW(p R3) i .r3'
      ${If} $3 < ${NSIS_MAX_STRLEN}
        System::Call 'kernel32::lstrcpynW(w .r0, p R3, i ${NSIS_MAX_STRLEN}) p'
        Call un.MostDataCleanBase
        Pop $9
      ${EndIf}
    ${EndIf}
    ${If} $R3 P<> 0
      System::Call 'ole32::CoTaskMemFree(p R3)'
    ${EndIf}
    System::Store 'p9 l'
  FunctionEnd

  Function un.MostDataCleanBase
    System::Store s
    StrCpy $9 1
    StrCpy $R4 $1
    StrCpy $3 $0 4
    ${If} $3 == "\\?\"
      StrCpy $0 $0 "" 4
    ${EndIf}
    StrCpy $3 $0 3
    StrCpy $4 $3 2 1
    ${If} $4 != ":\"
      Goto done
    ${EndIf}
    System::Call 'kernel32::GetDriveTypeW(w r3) i .r4'
    ${If} $4 != 3 # DRIVE_FIXED
      Goto done
    ${EndIf}

    # OBJ_DONT_REPARSE rejects redirection on the way to the base.
    # Require the opened base itself to be a regular directory.
    StrCpy $0 "\??\$0"
    StrCpy $1 0
    StrCpy $2 0x100081 # SYNCHRONIZE | FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY
    StrCpy $3 0x1040 # OBJ_DONT_REPARSE | OBJ_CASE_INSENSITIVE
    Call un.MostDataOpenPath
    ${If} $5 = 0xC0000034 # STATUS_OBJECT_NAME_NOT_FOUND
    ${OrIf} $5 = 0xC000003A # STATUS_OBJECT_PATH_NOT_FOUND
      StrCpy $9 0
    ${ElseIf} $5 == 0
      System::Call 'kernel32::GetFileInformationByHandleEx(p r4, i 9, *l .r6, i 8) i .r7'
      IntOp $6 $6 & 0x410 # FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY
      ${If} $7 != 0
      ${AndIf} $6 = 0x10
        StrCpy $0 $R4
        StrCpy $1 $4
        StrCpy $2 1
        Call un.MostDataRemovePath
        Pop $9
      ${EndIf}
      System::Call 'kernel32::CloseHandle(p r4) i'
    ${EndIf}
    done:
    System::Store 'p9 l'
  FunctionEnd

  # Open $0 relative to $1, with access $2 and object attributes $3.
  # Return a handle in $4 and NTSTATUS in $5.
  Function un.MostDataOpenPath
    StrLen $6 $0
    IntOp $6 $6 * 2
    System::Call '*(&w${NSIS_MAX_STRLEN} r0) p .r7'
    System::Call '*(&i2 r6, &i2 r6, p r7) p .r8' # UNICODE_STRING
    System::Call '*(i 24, p r1, p r8, i r3, p 0, p 0) p .r6' # OBJECT_ATTRIBUTES
    # FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT
    System::Call 'ntdll::NtOpenFile(*p .r4, i r2, p r6, *l 0, i 3, i 0x200020) i .r5'
    System::Free $6
    System::Free $8
    System::Free $7
  FunctionEnd

  # Remove a single component relative to an open directory handle.
  Function un.MostDataRemovePath
    System::Store s
    Push $2 # Whether the root must be a directory.
    StrCpy $3 0x1000 # OBJ_DONT_REPARSE. Use the exact case of disk entry names.
    ${If} $2 == 1
      StrCpy $3 0x1040
    ${EndIf}
    StrCpy $2 0x110081 # DELETE | SYNCHRONIZE | FILE_READ_ATTRIBUTES | FILE_READ_DATA
    Call un.MostDataOpenPath
    Pop $2

    ${If} $5 = 0xC0000034 # STATUS_OBJECT_NAME_NOT_FOUND
    ${OrIf} $5 = 0xC000000F # STATUS_NO_SUCH_FILE
      StrCpy $9 0
    ${ElseIf} $5 != 0
      StrCpy $9 1
    ${Else}
      StrCpy $9 1
      System::Call 'kernel32::GetFileInformationByHandleEx(p r4, i 9, *l .r6, i 8) i .r7'
      IntOp $6 $6 & 0x410
      IntOp $3 $6 & 0x10
      ${If} $7 != 0
        ${If} $2 == 0
        ${OrIf} $3 = 0x10
          StrCpy $9 0
          ${If} $6 = 0x10 # Never enumerate a reparse point.
            Call un.MostDataRemoveChildren
            Pop $9
          ${EndIf}
          # FileDispositionInfoEx, DELETE | IGNORE_READONLY_ATTRIBUTE.
          System::Call 'kernel32::SetFileInformationByHandle(p r4, i 21, *i 0x11, i 4) i .r7'
          ${If} $7 == 0
            System::Call 'kernel32::SetFileInformationByHandle(p r4, i 4, *i 1, i 1) i .r7'
            ${If} $7 == 0
              StrCpy $9 1
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
      System::Call 'kernel32::CloseHandle(p r4) i'
    ${EndIf}
    System::Store 'p9 l'
  FunctionEnd

  Function un.MostDataRemoveChildren
    System::Store s
    StrCpy $9 0
    System::Alloc 1024
    Pop $5
    ${If} $5 P= 0
      StrCpy $9 1
    ${Else}
      ${Do}
        # FILE_NAMES_INFORMATION returns one name and its length, without NUL.
        System::Call 'ntdll::NtQueryDirectoryFile(p r4, p 0, p 0, p 0, *l 0, p r5, i 1024, i 12, i 1, p 0, i 0) i .r6'
        ${If} $6 = 0x80000006 # STATUS_NO_MORE_FILES
        ${OrIf} $6 = 0xC000000F # STATUS_NO_SUCH_FILE
          ${ExitDo}
        ${ElseIf} $6 != 0
          StrCpy $9 1
          ${ExitDo}
        ${EndIf}
        System::Call '*$5(i, i, i .r7)'
        IntOp $7 $7 / 2
        IntOp $8 $5 + 12
        IntOp $0 $7 * 2
        IntOp $0 $0 + $8
        System::Call '*$0(&i2 0)'
        System::Call '*$8(&w256 .r0)'
        ${If} $0 != "."
        ${AndIf} $0 != ".."
          StrCpy $1 $4
          StrCpy $2 0
          Call un.MostDataRemovePath
          Pop $7
          IntOp $9 $9 | $7
        ${EndIf}
      ${Loop}
      System::Free $5
    ${EndIf}
    System::Store 'p9 l'
  FunctionEnd
!macroend
