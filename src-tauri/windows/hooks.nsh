; GitOutbox (Production) NSIS installer/uninstaller hooks.
; - Removes ONLY GitOutbox's own HKCU Run autostart entry on uninstall.
; - Preserves user application data by default.
; - Tauri's built-in "Delete application data" checkbox handles opt-in removal
;   strictly for app-owned storage (%APPDATA%\app.gitoutbox.desktop and
;   %LOCALAPPDATA%\app.gitoutbox.desktop). Never touches Git repositories.

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "GitOutbox"
  ${If} $DeleteAppDataCheckboxState == 1
    DetailPrint "Removing GitOutbox application data (repositories are untouched)."
  ${Else}
    DetailPrint "Preserving GitOutbox application data in AppData."
  ${EndIf}
!macroend
