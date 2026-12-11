# Runs `tt prompt` from PowerShell, the way a prompt function would, and
# checks that the output, including the U+25B6 glyph, decodes correctly.
# If it doesn't, it retries with [Console]::OutputEncoding set to UTF-8,
# the fix TESTING.md P2 describes, and records whether that fixed it.
# Then it checks the `tt init powershell` setup: it adds the task to the
# prompt, keeps the old prompt, leaves $LASTEXITCODE alone, and does
# nothing more if it's loaded twice.
#
#   ./scripts/ci/check-prompt.ps1          # uses `tt` from PATH
#
# Needs bun, to write the test data. Uses temporary data and config folders.
# Keep this file ASCII-only: Windows PowerShell 5.1 reads .ps1 files
# without a BOM in the system ANSI code page.

$ErrorActionPreference = 'Stop'

$tmp = Join-Path ([IO.Path]::GetTempPath()) "tt-prompt-$([guid]::NewGuid())"
$env:TT_DATA_DIR = Join-Path $tmp 'data'
$env:TT_CONFIG_DIR = Join-Path $tmp 'config'
& bun (Join-Path $PSScriptRoot 'seed-prompt.ts') $env:TT_DATA_DIR
if ($LASTEXITCODE -ne 0) { throw "seeding the test data failed" }

$expected = "$([char]0x25B6) ABC-123 Fix login redirect 1:23"
$label = "PowerShell $($PSVersionTable.PSVersion) ($($PSVersionTable.PSEdition))"

function Write-Summary([string]$line) {
    Write-Host $line
    if ($env:GITHUB_STEP_SUMMARY) {
        # ASCII text only, so the encoding PowerShell writes with can't matter.
        Add-Content -Path $env:GITHUB_STEP_SUMMARY -Value $line -Encoding Ascii
    }
}

function Invoke-Prompt {
    $out = (& tt prompt) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw "tt prompt exited $LASTEXITCODE" }
    return $out
}

function Format-CodePoints([string]$s) {
    ($s.ToCharArray() | Select-Object -First 6 | ForEach-Object { 'U+{0:X4}' -f [int]$_ }) -join ' '
}

function Test-Init {
    Invoke-Expression ((& tt init powershell) -join "`n")
    Invoke-Expression ((& tt init powershell) -join "`n")
    $global:LASTEXITCODE = 7
    $got = prompt
    $code = $global:LASTEXITCODE
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
    if ($got -clike "$expected PS *" -and $got -notlike "*$expected*$expected*" -and $code -eq 7) {
        Write-Summary "- :white_check_mark: ``tt init powershell`` in ${label}: prompt correct, LASTEXITCODE kept"
        exit 0
    }
    Write-Host "prompt returned: $got (LASTEXITCODE $code)"
    Write-Summary "- :x: ``tt init powershell`` in ${label}: wrong prompt or LASTEXITCODE"
    exit 1
}

$encoding = [Console]::OutputEncoding
Write-Host "$label, OutputEncoding: $($encoding.WebName) (code page $($encoding.CodePage))"

$got = Invoke-Prompt
if ($got -ceq $expected) {
    Write-Summary "- :white_check_mark: ``tt prompt`` from ${label}: glyph correct with no fix (OutputEncoding $($encoding.WebName))"
    Test-Init
}

Write-Host "As is, the output starts with: $(Format-CodePoints $got)"
try {
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {
    Write-Summary "- :x: ``tt prompt`` from ${label}: glyph wrong (OutputEncoding $($encoding.WebName)), and setting OutputEncoding failed: $($_.Exception.Message)"
    exit 1
}

$got = Invoke-Prompt
if ($got -ceq $expected) {
    Write-Summary "- :warning: ``tt prompt`` from ${label}: glyph wrong with OutputEncoding $($encoding.WebName); **fixed** by setting ``[Console]::OutputEncoding`` to UTF-8"
    Test-Init
}

Write-Host "With UTF-8, the output starts with: $(Format-CodePoints $got)"
Write-Summary "- :x: ``tt prompt`` from ${label}: glyph wrong even with OutputEncoding UTF-8"
exit 1
