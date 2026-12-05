; electron-builder's install section also checks HKCU. Most has only per-machine installs.
!macroundef uninstallOldVersion
!macro uninstallOldVersion ROOT_KEY
  !if "${ROOT_KEY}" == "SHELL_CONTEXT"
    Push "${ROOT_KEY}"
    Call uninstallOldVersion
  !endif
!macroend

!macroundef handleUninstallResult
!macro handleUninstallResult ROOT_KEY
  !if "${ROOT_KEY}" == "SHELL_CONTEXT"
    Push "${ROOT_KEY}"
    Call handleUninstallResult
  !endif
!macroend
