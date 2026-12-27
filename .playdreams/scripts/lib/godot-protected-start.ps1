# Builds the helper once (godot-protected-start.cs) and runs one command in it. Called by
# godot-protected-start.mjs only. A failure before the program starts is one [HELPER] line and code 8.
param([string]$Dll, [string]$Source, [string]$CmdFile, [int]$ParentPid, [string]$UserFolder)
$ErrorActionPreference = 'Stop'
try {
  if (-not (Test-Path -LiteralPath $Dll)) {
    $made = "$Dll.$PID.dll"
    Add-Type -OutputAssembly $made -TypeDefinition ([IO.File]::ReadAllText($Source))
    try { [IO.File]::Move($made, $Dll) }
    catch { if (-not (Test-Path -LiteralPath $Dll)) { throw }; [IO.File]::Delete($made) }
  }
  Add-Type -LiteralPath $Dll
  # Held for as long as this helper lives, and the program ends with it (godot-private-folder.mjs).
  $lock = [IO.File]::Open("$UserFolder.lock", 'Create', 'Write', 'None')
  $command = [IO.File]::ReadAllText($CmdFile)
  # Only now: PowerShell itself must not read anything from the folder that the program writes to.
  $env:APPDATA = $UserFolder
  exit [PlayDreamsProtectedStart]::Run($command, $ParentPid)
}
catch {
  $reason = $_.Exception
  while ($reason.InnerException) { $reason = $reason.InnerException }
  [Console]::Out.WriteLine('[HELPER] ' + (ConvertTo-Json @{ error = $reason.Message } -Compress))
  exit 8
}
