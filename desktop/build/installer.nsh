; The app's program file was HayKasa.exe before the rename. The installer only knows how
; to close HeyKasa.exe, so close the old one here or setup stops with "cannot be closed".
!macro customInit
  nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM HayKasa.exe`
  Pop $0
  Sleep 500
!macroend
