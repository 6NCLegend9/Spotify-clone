; The app's program file was HayKasa.exe before the rename. The installer only knows how
; to close HeyKasa.exe, so close the old one here or setup stops with "cannot be closed".
!macro customInit
  nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM HayKasa.exe`
  Pop $0
  Sleep 500
!macroend

; Versions before the rename left "HayKasa" shortcuts behind. They point at a program that no
; longer exists, and Windows then shows a blank taskbar icon for the running app.
!macro customInstall
  Delete "$SMPROGRAMS\HayKasa.lnk"
  Delete "$DESKTOP\HayKasa.lnk"
!macroend
