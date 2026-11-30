$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$frameworks = @(
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'),
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319')
)
$references = @('UIAutomationClient.dll', 'UIAutomationTypes.dll', 'WindowsBase.dll')
$framework = $frameworks | Where-Object {
    $candidate = $_
    (Test-Path -LiteralPath (Join-Path $candidate 'csc.exe')) -and
        -not ($references | Where-Object { -not (Test-Path -LiteralPath (Join-Path $candidate "WPF\$_")) })
} | Select-Object -First 1
if (-not $framework) { throw 'The .NET Framework 4 C# compiler and WPF UI Automation assemblies are required.' }

$build = Join-Path $project 'build\native'
New-Item -ItemType Directory -Path $build -Force | Out-Null
$csc = Join-Path $framework 'csc.exe'
$uia = $references | ForEach-Object { '/reference:' + (Join-Path $framework "WPF\$_") }

& $csc /nologo /warnaserror+ /optimize+ /platform:anycpu /target:exe ('/out:' + (Join-Path $build 'CompactConversation.exe')) @uia (Join-Path $project 'src\native\CompactConversation.cs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

& $csc /nologo /warnaserror+ /optimize+ /platform:anycpu /target:exe ('/out:' + (Join-Path $build 'HostTracker.exe')) /reference:System.Web.Extensions.dll @uia (Join-Path $project 'src\native\HostTracker.cs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $csc /nologo /warnaserror+ /optimize+ /platform:anycpu /target:winexe ('/out:' + (Join-Path $build 'HostLinkWatcher.exe')) (Join-Path $project 'src\native\HostLinkWatcher.cs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Output 'Built HostTracker.exe, HostLinkWatcher.exe and CompactConversation.exe'
