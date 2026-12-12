!macro AddImageMenu extension
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\${extension}\shell\KalDrishti.Workstation" "MUIVerb" "Analyse with KalDrishti"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\${extension}\shell\KalDrishti.Workstation" "Icon" "$INSTDIR\KalDrishti.exe"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\${extension}\shell\KalDrishti.Workstation" "ExtendedSubCommandsKey" "KalDrishti.Workstation.Menu"
!macroend

!macro RemoveImageMenu extension
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\${extension}\shell\KalDrishti.Workstation"
!macroend

!macro customInstall
  WriteRegStr HKCU "Software\Google\Chrome\NativeMessagingHosts\com.kaldrishti.images" "" "$INSTDIR\com.kaldrishti.images.json"
  WriteRegStr HKCU "Software\Microsoft\Edge\NativeMessagingHosts\com.kaldrishti.images" "" "$INSTDIR\com.kaldrishti.images.json"
  WriteRegStr HKCU "Software\Classes\KalDrishti.Workstation.Menu\shell\01Quick" "MUIVerb" "Quick analysis"
  WriteRegStr HKCU "Software\Classes\KalDrishti.Workstation.Menu\shell\01Quick" "MultiSelectModel" "Single"
  WriteRegStr HKCU "Software\Classes\KalDrishti.Workstation.Menu\shell\01Quick\command" "" '$\"$INSTDIR\KalDrishti.exe$\" --quick $\"%1$\"'
  WriteRegStr HKCU "Software\Classes\KalDrishti.Workstation.Menu\shell\02Case" "MUIVerb" "Forensic analysis"
  WriteRegStr HKCU "Software\Classes\KalDrishti.Workstation.Menu\shell\02Case" "MultiSelectModel" "Single"
  WriteRegStr HKCU "Software\Classes\KalDrishti.Workstation.Menu\shell\02Case\command" "" '$\"$INSTDIR\KalDrishti.exe$\" --case $\"%1$\"'
  !insertmacro AddImageMenu ".jpg"
  !insertmacro AddImageMenu ".jpeg"
  !insertmacro AddImageMenu ".png"
  !insertmacro AddImageMenu ".webp"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.kaldrishti.images"
  DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\com.kaldrishti.images"
  !insertmacro RemoveImageMenu ".jpg"
  !insertmacro RemoveImageMenu ".jpeg"
  !insertmacro RemoveImageMenu ".png"
  !insertmacro RemoveImageMenu ".webp"
  DeleteRegKey HKCU "Software\Classes\KalDrishti.Workstation.Menu"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
