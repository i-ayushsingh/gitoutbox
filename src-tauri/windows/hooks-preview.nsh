; GitOutbox Preview NSIS installer/uninstaller hooks.
; Uses Preview-specific Run key so Production and Preview never collide.

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "GitOutbox Preview"
  ${If} $DeleteAppDataCheckboxState == 1
    DetailPrint "Removing GitOutbox Preview application data (repositories are untouched)."
  ${Else}
    DetailPrint "Preserving GitOutbox Preview application data in AppData."
  ${EndIf}
!macroend
