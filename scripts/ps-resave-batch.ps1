# T20 owner-gate batch: re-save the whole corpus through ONE Photoshop COM
# session (per-file open -> PSD SaveAs -> close). Resume-safe: outputs that
# already exist are skipped. Failures log to resave-failures.txt and continue.
# usage: powershell -File ps-resave-batch.ps1 <corpusRoot> <outRoot>
param(
    [Parameter(Mandatory = $true)][string]$CorpusRoot,
    [Parameter(Mandatory = $true)][string]$OutRoot
)
$ErrorActionPreference = 'Continue'
$app = New-Object -ComObject Photoshop.Application
$app.DisplayDialogs = 3  # psDisplayNoDialogs
Write-Output ("PS version: " + $app.Version)

$files = Get-ChildItem -Path $CorpusRoot -Recurse -Include *.psd, *.psb | Sort-Object FullName
Write-Output ("files: " + $files.Count)

$failLog = Join-Path $OutRoot "resave-failures.txt"
$done = 0
$failed = 0
$i = 0
foreach ($f in $files) {
    $i++
    $rel = $f.FullName.Substring($CorpusRoot.Length).TrimStart('\', '/')
    $out = Join-Path $OutRoot ($rel -replace '\.psb$', '.psd')
    if (Test-Path $out) { $done++; continue }
    $outDir = Split-Path $out -Parent
    if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
    try {
        $doc = $app.Open($f.FullName)
        $doc.SaveAs($out)
        $doc.Close(2)  # psDoNotSaveChanges
        $done++
        if ($done % 20 -eq 0) { Write-Output ("progress: $done/" + $files.Count) }
    } catch {
        $failed++
        $msg = "$rel :: " + $_.Exception.Message
        Write-Output ("FAIL: " + $msg)
        Add-Content -Path $failLog -Value $msg
        try { if ($doc) { $doc.Close(2) } } catch {}
    }
}
Write-Output ("DONE: resaved $done / " + $files.Count + " (failed: $failed)")
if ($failed -gt 0) { Write-Output ("failures logged: " + $failLog) }
