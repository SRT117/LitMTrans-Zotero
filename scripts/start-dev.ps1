[CmdletBinding()]
param(
    [ValidateSet("7", "8", "9", "10", "11")]
    [string]$ZoteroMajor = "11",
    [switch]$PrepareOnly,
    [switch]$Validate,
    [switch]$McpTestStub
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$env:npm_config_cache = Join-Path $projectRoot ".npm-cache"

# Resolve a pinned runtime and a version-specific profile/data pair. Zotero 7
# and 8 are restored from local ZIPs automatically if their updater replaced
# the extracted runtime with a newer major version.
$testVersion = & (Join-Path $PSScriptRoot "prepare-zotero-test-version.ps1") -Major $ZoteroMajor
$env:ZOTERO_PLUGIN_ZOTERO_BIN_PATH = $testVersion.BinaryPath
$env:ZOTERO_PLUGIN_PROFILE_PATH = $testVersion.ProfilePath
$env:ZOTERO_PLUGIN_DATA_DIR = $testVersion.DataPath

# 每个隔离测试库使用独立端口，不继承正式实例的连接地址。
$agentUserJs = Join-Path $testVersion.ProfilePath "user.js"
$agentUserPrefs = if (Test-Path -LiteralPath $agentUserJs) { Get-Content -LiteralPath $agentUserJs -Raw } else { "" }
$agentUserPrefs = [regex]::Replace($agentUserPrefs, '(?m)^user_pref\("extensions\.litmtrans\.agentPort",.*\r?\n?', '')
$agentTestPort = 19880 + [int]$ZoteroMajor
$agentUserPrefs += "`nuser_pref(`"extensions.litmtrans.agentPort`", $agentTestPort);`n"
$sharedParser = Join-Path $projectRoot ".zotero-dev\shared\babeldoc-parser"
if (Test-Path -LiteralPath (Join-Path $sharedParser "python-runtime.json") -PathType Leaf) {
    $agentUserPrefs = [regex]::Replace($agentUserPrefs, '(?m)^user_pref\("extensions\.litmtrans\.babelDocParserDir",.*\r?\n?', '')
    $parserPathJson = ConvertTo-Json -InputObject $sharedParser -Compress
    $agentUserPrefs += "user_pref(`"extensions.litmtrans.babelDocParserDir`", $parserPathJson);`n"
}
[System.IO.File]::WriteAllText($agentUserJs, $agentUserPrefs, [System.Text.UTF8Encoding]::new($false))

Write-Host "测试目标：Zotero $($testVersion.Version)" -ForegroundColor Green
Write-Host "程序：$($testVersion.BinaryPath)" -ForegroundColor DarkGray
Write-Host "Profile：$($testVersion.ProfilePath)" -ForegroundColor DarkGray
Write-Host "数据：$($testVersion.DataPath)" -ForegroundColor DarkGray

if ($PrepareOnly) {
    return
}

$testStubPrefPath = Join-Path $testVersion.ProfilePath "prefs.js"
$testStubPrefLine = 'user_pref("extensions.litmtrans.agentTestNetworkStub", true);'
$testStubPrefAdded = $false
if ($McpTestStub) {
    $prefText = if (Test-Path -LiteralPath $testStubPrefPath) { Get-Content -LiteralPath $testStubPrefPath -Raw } else { "" }
    if ($prefText -notmatch [regex]::Escape($testStubPrefLine)) {
        Add-Content -LiteralPath $testStubPrefPath -Value $testStubPrefLine -Encoding UTF8
        $testStubPrefAdded = $true
    }
}

# The scaffold otherwise uses taskkill /im zotero.exe on Ctrl+C, which can
# terminate a normal Zotero session. Scope cleanup to this task's isolated
# profile so task cancellation cannot leave an orphaned test Zotero behind.
if (-not $env:ZOTERO_PLUGIN_KILL_COMMAND) {
    $stopScript = Join-Path $PSScriptRoot "stop-isolated-zotero.ps1"
    $env:ZOTERO_PLUGIN_KILL_COMMAND = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$stopScript`" -ProfilePath `"$env:ZOTERO_PLUGIN_PROFILE_PATH`""
}

Push-Location $projectRoot
try {
    if ($Validate) {
        Write-Host "运行完整静态验证与单测..." -ForegroundColor Cyan
        & node "scripts/validate.js"
        if ($LASTEXITCODE -ne 0) { throw "静态验证失败，未启动Zotero。" }
    }

    Write-Host "同步测试插件 (dist/addon)..." -ForegroundColor Cyan
    & (Join-Path $PSScriptRoot "prepare-dev-addon.ps1") -ZoteroVersion $testVersion.Version

    Write-Host "启动隔离的Zotero测试库..." -ForegroundColor Cyan
    Write-Host "此窗口使用当前源码的构建结果；无需手动安装XPI。" -ForegroundColor DarkGray
    & (Join-Path $projectRoot "node_modules\.bin\zotero-plugin.cmd") serve
}
finally {
    if ($testStubPrefAdded -and (Test-Path -LiteralPath $testStubPrefPath)) {
        $prefText = Get-Content -LiteralPath $testStubPrefPath -Raw
        $cleaned = [regex]::Replace($prefText, "(?m)^" + [regex]::Escape($testStubPrefLine) + "\r?\n?", "")
        [System.IO.File]::WriteAllText($testStubPrefPath, $cleaned, [System.Text.UTF8Encoding]::new($false))
    }
    Pop-Location
}
