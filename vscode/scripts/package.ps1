<#
.SYNOPSIS
    Build the Marketplace packages: win32-x64 (CLI and installer bundled) and
    universal (no binaries; the CLI comes from cargo or PATH).
.PARAMETER Repo
    GitHub "owner/name". README images are relative to the repository root and
    are served from its main branch on the Marketplace page.
.PARAMETER Draft
    Package without a repository field, for local testing only.
#>
param([Parameter(Mandatory)][string]$Repo, [switch]$Draft)

$ErrorActionPreference = 'Stop'
$extension = Split-Path -Parent $PSScriptRoot
$root = Split-Path -Parent $extension
$bin = Join-Path $extension 'bin'
$dist = Join-Path $extension 'dist'
$version = (Get-Content (Join-Path $extension 'package.json') -Raw | ConvertFrom-Json).version
$vsce = @('--yes', '@vscode/vsce@4.1.1', 'package', '--no-dependencies', '--allow-star-activation',
    '--baseImagesUrl', "https://raw.githubusercontent.com/$Repo/main/",
    '--baseContentUrl', "https://github.com/$Repo/blob/main/")
if ($Draft) { $vsce += '--allow-missing-repository' }

New-Item -ItemType Directory -Force $dist | Out-Null
Remove-Item $bin -Recurse -Force -ErrorAction SilentlyContinue
Push-Location $extension
$originalBuild = $env:OWLR_BUILD
try {
    if (-not $originalBuild) { $env:OWLR_BUILD = 'test' }
    # The installer script builds the release CLI and wraps it; its last output line is the installer path.
    $installer = & (Join-Path $root 'installer/build-windows.ps1') | Select-Object -Last 1
    New-Item -ItemType Directory $bin | Out-Null
    Copy-Item $installer (Join-Path $bin 'owlr-setup.exe')
    Copy-Item (Join-Path $root 'target/x86_64-pc-windows-msvc/release/owlr.exe') (Join-Path $bin 'owlr.exe')
    & npx @vsce --target win32-x64 --out (Join-Path $dist "owlr-$version-win32-x64.vsix")
    if ($LASTEXITCODE) { throw 'win32-x64 package failed.' }

    Remove-Item $bin -Recurse -Force
    & npx @vsce --out (Join-Path $dist "owlr-$version.vsix")
    if ($LASTEXITCODE) { throw 'universal package failed.' }
}
finally {
    $env:OWLR_BUILD = $originalBuild
    Remove-Item $bin -Recurse -Force -ErrorAction SilentlyContinue
    Pop-Location
}
Get-ChildItem $dist -Filter "owlr-$version*.vsix" | Select-Object Name, @{ n = 'MB'; e = { [math]::Round($_.Length / 1MB, 2) } }
