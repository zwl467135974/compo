# D1 re-save verdict — drive Photoshop via COM: open each PSB, save a PSD
# copy (composite embedded = Maximize Compatibility behavior), close.
# usage: powershell -File ps-resave.ps1 <in.psb> <out.psd>
param(
    [Parameter(Mandatory = $true)][string]$InPath,
    [Parameter(Mandatory = $true)][string]$OutPath
)
$ErrorActionPreference = 'Stop'
$app = New-Object -ComObject Photoshop.Application
$app.DisplayDialogs = 3  # psDisplayNoDialogs
Write-Output ("PS version: " + $app.Version)
$doc = $app.Open($InPath)
Write-Output ("opened: " + $doc.Name + " " + $doc.Width + "x" + $doc.Height)
$doc.SaveAs($OutPath)  # PSD defaults embed the composite
$doc.Close(2)  # psDoNotSaveChanges
Write-Output ("saved: " + $OutPath)
