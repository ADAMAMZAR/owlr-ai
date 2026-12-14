$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$owlrJob = Join-Path $env:OWLR_SESSION_DIR 'job.ps1'
function Write-OwlrEnd([int]$code) {
    [Console]::Write(([string][char]30 + $env:OWLR_FRAME_ID + ':' + $code + [char]31))
    [Console]::Out.Flush()
}
$owlrHostProcess = [Diagnostics.Process]::GetProcessById([int]$env:OWLR_HOST_PID)
$owlrGo = [System.Threading.EventWaitHandle]::OpenExisting('Local\owlr-' + $env:OWLR_FRAME_ID)
$owlrExited = [System.Threading.ManualResetEvent]::new($false)
$owlrExited.SafeWaitHandle = [Microsoft.Win32.SafeHandles.SafeWaitHandle]::new($owlrHostProcess.Handle, $false)
# Keep the array typed so WaitAny can reuse it without converting Object[].
[System.Threading.WaitHandle[]]$owlrWaitHandles = @($owlrGo, $owlrExited)
if ($env:OWLR_EXTRA_TAB) {
    try {
        $owlrProbe = [System.Threading.EventWaitHandle]::OpenExisting('Local\owlr-' + $env:OWLR_FRAME_ID + '-probe')
        $owlrWaitHandles = @($owlrGo, $owlrExited, $owlrProbe)
    } catch { }
}
Write-OwlrEnd 0
$owlrNativeCode = 0
while ($true) {
    $owlrSignal = [System.Threading.WaitHandle]::WaitAny($owlrWaitHandles)
    if ($owlrSignal -ne 0) {
        if ($owlrSignal -eq 1) { return }
        & {
            try {
                $token = [IO.File]::ReadAllText([IO.Path]::Combine($env:OWLR_SESSION_DIR, 'probe'))
                foreach ($job in (Microsoft.PowerShell.Core\Get-Job -ErrorAction Stop)) {
                    if ($job.State -notin 'Completed', 'Failed', 'Stopped') { return }
                }
                $ack = [System.Threading.EventWaitHandle]::OpenExisting('Local\owlr-' + $token)
                try { [void]$ack.Set() } finally { $ack.Dispose() }
            } catch { }
        }
        continue
    }
    $global:owlrJobStatus = $null
    $global:LASTEXITCODE = $owlrNativeCode
    try {
        . $owlrJob | Out-Default
        if ($null -eq $global:owlrJobStatus) { $global:owlrJobStatus = $LASTEXITCODE }
    } catch {
        [Console]::Error.WriteLine($_)
        $global:owlrJobStatus = 1
    }
    $owlrNativeCode = $global:LASTEXITCODE
    Write-OwlrEnd $global:owlrJobStatus
}
