#requires -Version 7.2
[CmdletBinding()]
param([switch]$Apply)

$ErrorActionPreference = 'Stop'
function Get-ConfigRoot($variable, $fallback) {
    $value = [Environment]::GetEnvironmentVariable($variable)
    if (!$value) { $value = Join-Path ([Environment]::GetFolderPath('UserProfile')) $fallback }
    if (![IO.Path]::IsPathFullyQualified($value)) { throw "$variable must be an absolute path." }
    [IO.Path]::GetFullPath($value)
}

$binary = [IO.Path]::GetFullPath((Join-Path (Get-ConfigRoot 'CARGO_HOME' '.cargo') 'bin/owlr.exe'))
if ($Apply -and (Get-Process -Name owlr -ErrorAction SilentlyContinue | Where-Object Path -eq $binary)) {
    throw 'Close VS Code and OWLR terminal sessions before removing the CLI.'
}
if (!$Apply) { Write-Output 'Preview only. Run again with -Apply to remove the listed items.' }

function Remove-AgentHooks($file, $agent) {
    if (![IO.File]::Exists($file)) { return }
    if ((Get-Item -LiteralPath $file -Force).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
        throw "Review linked settings manually: $file"
    }
    $before = [IO.File]::ReadAllBytes($file)
    $text = [Text.Encoding]::UTF8.GetString($before).TrimStart([char]0xfeff)
    $config = [System.Text.Json.Nodes.JsonNode]::Parse($text)
    $hooks = $config['hooks']
    if ($null -eq $hooks) { return }
    if ($hooks -isnot [System.Text.Json.Nodes.JsonObject]) { throw "Invalid hooks object in $file" }
    $program = $binary.Replace('\','/')
    $commands = @('owlr', 'owlr.exe', $program, ('"' + $program + '"'), ("& '" + $program.Replace("'","''") + "'")) |
        ForEach-Object { "$_ hook --agent $agent --editor" }
    $removed = 0
    foreach ($event in 'SessionStart','SessionEnd','SubagentStart','SubagentStop','PostToolUse') {
        $groups = $hooks[$event]
        if ($null -eq $groups) { continue }
        if ($groups -isnot [System.Text.Json.Nodes.JsonArray]) { throw "Invalid $event in $file" }
        $originalGroupCount = $groups.Count
        for ($i = $groups.Count - 1; $i -ge 0; $i--) {
            $handlers = $groups[$i]['hooks']
            if ($handlers -isnot [System.Text.Json.Nodes.JsonArray]) { continue }
            $count = $handlers.Count
            for ($j = $count - 1; $j -ge 0; $j--) {
                $handler = $handlers[$j]
                if ($handler -is [System.Text.Json.Nodes.JsonObject] -and
                    [string]$handler['type'] -ceq 'command' -and $commands -contains [string]$handler['command']) {
                    $handlers.RemoveAt($j)
                    $removed++
                }
            }
            if ($count -gt 0 -and $handlers.Count -eq 0) { $groups.RemoveAt($i) }
        }
        if ($originalGroupCount -gt 0 -and $groups.Count -eq 0) { [void]$hooks.Remove($event) }
    }
    if (!$removed) { return }
    Write-Output "$agent - $removed OWLR hooks in $file"
    if (!$Apply) { return }
    $staged = Join-Path (Split-Path -Parent $file) ([IO.Path]::GetRandomFileName())
    $backup = "$file.owlr-backup-$([guid]::NewGuid().ToString('N'))"
    try {
        $options = [System.Text.Json.JsonSerializerOptions]::new()
        $options.WriteIndented = $true
        [IO.File]::WriteAllText($staged, $config.ToJsonString($options) + [Environment]::NewLine)
        if ([Convert]::ToBase64String($before) -cne [Convert]::ToBase64String([IO.File]::ReadAllBytes($file))) {
            throw "Settings changed during cleanup: $file"
        }
        [IO.File]::Replace($staged, $file, $backup)
        Write-Output "Original settings saved at $backup"
    } finally { [IO.File]::Delete($staged) }
}

function Remove-PackagedSkill($root, $name) {
    $skills = Join-Path $root 'skills'
    $dir = Join-Path $skills $name
    if (!(Test-Path -LiteralPath $dir)) { return }
    $file = Join-Path $dir 'SKILL.md'
    foreach ($path in @($skills,$dir,$file)) {
        $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
        if (!$item -or $item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
            Write-Output "Keeping custom or linked skill: $dir"
            return
        }
    }
    $hashes = if ($name -eq 'ide-use') {
        '3B6AE50D2E7AA74FF5280EC65A16321C4485F7E52AB1EFB9F46CAF0E643A1624'
    } elseif ($name -eq 'owlr-ai') {
        '070F462260B377A98C51310EC01F9CC1170D13A8D139BA84C814AA5F946767A9'
        '9B615C6C35F5AE7B5C909F18FE2C9940F870D07F33FC39CB00D0E8CD3390F439'
        '5AE2568ABF94EC4C496A1F1C25CCA5316637F2A472A6FABBFB8BFC64885A0188'
    } else {
        '44423E207657B8176A180EF2FD6D275143DF3E59243064170B839D0524DA1A36'
        '015928F26574EDE046085ED1E7CF07DD5E354A84346267114A70E4328852AE03'
    }
    $normalized = [IO.File]::ReadAllText($file).Replace("`r`n","`n")
    $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($normalized)))
    if (@(Get-ChildItem -LiteralPath $dir -Force).Count -ne 1 -or
        ($hashes -notcontains $hash -and $hashes -notcontains (Get-FileHash -LiteralPath $file).Hash)) {
        Write-Output "Keeping customized skill: $dir"
        return
    }
    Write-Output "Skill: $dir"
    if ($Apply) { [IO.File]::Delete($file); [IO.Directory]::Delete($dir) }
}

foreach ($profileInfo in @(
    @{ Agent='claude-code'; Root=(Get-ConfigRoot 'CLAUDE_CONFIG_DIR' '.claude'); File='settings.json' }
    @{ Agent='codex'; Root=(Get-ConfigRoot 'CODEX_HOME' '.codex'); File='hooks.json' }
)) {
    Remove-AgentHooks (Join-Path $profileInfo.Root $profileInfo.File) $profileInfo.Agent
    foreach ($name in 'ide-use','owlr-ai','owlr-workspace') { Remove-PackagedSkill $profileInfo.Root $name }
}
if ([IO.File]::Exists($binary)) {
    Write-Output "CLI: $binary"
    if ($Apply) { [IO.File]::Delete($binary) }
}
