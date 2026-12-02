; PMF Ops installer additions. Two jobs:
;
;   customInit     removes the install an older build left, before anything
;                  of this one is written.
;   customInstall  puts the pmf-ops CLI on the current user's PATH.
;
; Deliberately HKCU only, never HKLM: this installer runs per-user
; (perMachine: false in electron-builder.yml), and writing to HKCU needs no
; admin rights.

; ---------------------------------------------------------------------------
; The older install
; ---------------------------------------------------------------------------
;
; Builds from before the rename installed under another installer GUID
; (LEGACY_NSIS_GUID in src/shared/legacyIdentity.ts) and into another folder,
; so to Windows they are a different program. Left alone, the old copy would
; stay installed beside this one, with its own shortcuts, its own entry in
; Installed apps, and its folder on PATH.
;
; So its own uninstaller is run, silently, the way electron-builder runs the
; previous version's on an upgrade: a copy from the plugins folder, with _?= so
; ExecWait really waits. Silent mode closes the old app if it is running.
;
; THE USER'S DATA STAYS. The uninstaller deletes %APPDATA% only when asked to
; with --delete-app-data, which is not passed, and /KEEP_APP_DATA says so again.
; PMF Ops moves that data to its own folder on its first launch
; (src/main/legacyMigration.ts).
;
; Before this installer creates its shortcuts, on purpose: the last build
; before this change already named its shortcuts PMF Ops, and its uninstaller
; deletes shortcuts by that name.

!define PMFOPS_LEGACY_GUID "ec05c313-b2b9-5200-bf8c-28da6e038679"
!define PMFOPS_LEGACY_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PMFOPS_LEGACY_GUID}"
!define PMFOPS_LEGACY_INSTALL_KEY "Software\${PMFOPS_LEGACY_GUID}"
!define PMFOPS_BIN "resources\app.asar.unpacked\bin"

!macro customInit
  ; $R0 the uninstall command, $R1 the old install folder, $R5 the uninstaller.
  ReadRegStr $R0 HKCU "${PMFOPS_LEGACY_UNINSTALL_KEY}" "UninstallString"
  ReadRegStr $R1 HKCU "${PMFOPS_LEGACY_INSTALL_KEY}" "InstallLocation"
  StrCmp $R0 "" pmfops_legacy_done
  StrCmp $R1 "" pmfops_legacy_done

  ; The command is "<path>" <args>: take the path from between the quotes.
  StrCpy $R2 $R0 1
  StrCmp $R2 '"' 0 pmfops_legacy_done
  StrCpy $R3 1
  pmfops_legacy_scan:
    StrCpy $R2 $R0 1 $R3
    StrCmp $R2 "" pmfops_legacy_done
    StrCmp $R2 '"' pmfops_legacy_found
    IntOp $R3 $R3 + 1
    Goto pmfops_legacy_scan
  pmfops_legacy_found:
    IntOp $R4 $R3 - 1
    StrCpy $R5 $R0 $R4 1
    IfFileExists "$R5" 0 pmfops_legacy_done

  ; Its folder off PATH first, while $R1 still names it.
  StrCpy $9 "$R1\${PMFOPS_BIN}"
  Call pmfopsRemoveFromPath

  InitPluginsDir
  CopyFiles /SILENT "$R5" "$PLUGINSDIR\old-uninstaller.exe"
  ClearErrors
  ExecWait '"$PLUGINSDIR\old-uninstaller.exe" /S /KEEP_APP_DATA /currentuser _?=$R1' $R6
  IfErrors 0 +2
    ExecWait '"$R5" /S /KEEP_APP_DATA /currentuser _?=$R1' $R6

  ; Run with _?=, the uninstaller does not delete itself. Then the folder,
  ; only if that leaves it empty: never a recursive delete of a path read from
  ; the registry.
  Delete "$R5"
  RMDir "$R1"
  pmfops_legacy_done:
!macroend

; Removes the folder in $9 from the user's PATH, if it is there. Clobbers
; $3 to $8.
;
; Wrapped in ";" on both sides, so one path being a prefix of another (C:\App
; vs C:\App2) cannot match, and the result is cut out with one of its two
; separators. Nothing is written unless the folder was found, and an empty
; result is written as empty.
!ifndef BUILD_UNINSTALLER
Function pmfopsRemoveFromPath
  ReadRegStr $8 HKCU "Environment" "Path"
  StrCpy $7 ";$8;"
  StrCpy $6 ";$9;"
  StrLen $5 $6
  StrCpy $4 0
  pmfops_rm_scan:
    StrCpy $3 $7 $5 $4
    StrCmp $3 "" pmfops_rm_done
    StrCmp $3 $6 pmfops_rm_found
    IntOp $4 $4 + 1
    Goto pmfops_rm_scan
  pmfops_rm_found:
    ; Before the match, then everything after it but its leading ";".
    StrCpy $3 $7 $4
    IntOp $4 $4 + $5
    IntOp $4 $4 - 1
    StrCpy $7 $7 "" $4
    StrCpy $7 "$3$7"
    ; Drop the ";" added at each end.
    StrCpy $7 $7 "" 1
    StrCpy $7 $7 -1
    WriteRegExpandStr HKCU "Environment" "Path" "$7"
    SendMessage 0xFFFF 0x001A 0 "STR:Environment" /TIMEOUT=5000
  pmfops_rm_done:
FunctionEnd
!endif

; ---------------------------------------------------------------------------
; The CLI on PATH
; ---------------------------------------------------------------------------
;
; Adds the pmf-ops CLI launcher's folder to the current user's PATH, so
; `pmf-ops claude`/`codex`/`run` work from any terminal right after
; installing. Without this, the CLI is bundled but unreachable, since nothing
; else registers it (see docs/AI-MCP.md).
;
; Deliberately does NOT remove the entry on uninstall: an uninstall leaves one
; stale, harmless entry pointing at a folder that no longer exists, and the
; next install of PMF Ops reuses it.
;
; A terminal window already open when you install will not see the new
; PATH. That is normal Windows behaviour for any environment-variable change,
; not specific to this script. Open a new one.

!macro customInstall
  ; asarUnpack (electron-builder.yml) puts bin/ under app.asar.unpacked, not
  ; under a plain "app" folder. That folder name only exists when asar
  ; packing is disabled entirely, which this build does not do.
  StrCpy $9 "$INSTDIR\${PMFOPS_BIN}"
  ReadRegStr $8 HKCU "Environment" "Path"

  ; Search for ";$9;" inside ";$8;" by sliding a window of the needle's
  ; length across the haystack.
  StrCpy $7 ";$8;"
  StrCpy $6 ";$9;"
  StrLen $5 $6
  StrCpy $4 0

  pmfops_path_scan:
    StrCpy $3 $7 $5 $4
    StrCmp $3 $6 pmfops_path_present
    StrCmp $3 "" pmfops_path_absent
    IntOp $4 $4 + 1
    Goto pmfops_path_scan

  pmfops_path_absent:
    StrCmp $8 "" pmfops_path_empty pmfops_path_append
    pmfops_path_empty:
      StrCpy $8 "$9"
      Goto pmfops_path_write
    pmfops_path_append:
      StrCpy $8 "$8;$9"
    pmfops_path_write:
      WriteRegExpandStr HKCU "Environment" "Path" "$8"
      ; HWND_BROADCAST = 0xFFFF, WM_SETTINGCHANGE = 0x001A, as raw values so
      ; this does not depend on WinMessages.nsh being included.
      SendMessage 0xFFFF 0x001A 0 "STR:Environment" /TIMEOUT=5000

  pmfops_path_present:
!macroend
