!macro customUnInstall
  ; Only manage the login entry pointing into this installation.
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "AntigravityContextWidgetLink"
  StrCpy $1 '"$INSTDIR\resources\native\HostLinkWatcher.exe" '
  StrLen $2 $1
  StrCpy $0 $0 $2
  ${If} $0 == $1
    ExecWait '"$INSTDIR\resources\native\HostLinkWatcher.exe" --stop'
    ${IfNot} ${isUpdated}
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "AntigravityContextWidgetLink"
    ${EndIf}
  ${EndIf}
!macroend
