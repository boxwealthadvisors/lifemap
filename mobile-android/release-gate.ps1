# Builds both outputs from one clean Git revision, then tests the actual private APK.
# No deployment. Final release report is written only when all parity tests pass.
param([string]$Python='python', [int]$QaPort=4434, [string]$ExpectedSignerSha1='f642c57ddd74b536def01c4c0bb8eefb81a4b5ea')
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Push-Location (Split-Path $PSScriptRoot -Parent)
$server=$null
$oldApi=$env:VITE_API_URL
$oldQa=$env:LIFEMAP_QA_API
$oldControl=$env:LIFEMAP_QA_CONTROL
try {
  if(git status --porcelain) { throw 'Release gate requires a clean committed checkout' }
  $revision=(git rev-parse HEAD).Trim()
  $version=[regex]::Match((Get-Content mobile-android/app/build.gradle -Raw),"versionName '([^']+)'").Groups[1].Value
  if(!$version){throw 'APK version missing'}
  $out="$HOME\Downloads\LifeMap-Android-QA"
  $apk="$out\LifeMap-$version-debug.apk"
  $short=$revision.Substring(0,12)
  $log="$out\LifeMap-$version-$short-parity.log"
  $report="$out\LifeMap-$version-$short-parity.json"
  # Refuse occupied test ports: this gate must own the isolated backend it checks against.
  foreach($port in @($QaPort,($QaPort+1))){
    $listener=[System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback,$port)
    try {$listener.Start()} finally {$listener.Stop()}
  }
  $env:VITE_API_URL='https://lifemaps-backend-yzb6.onrender.com/api'
  npm run build
  .\mobile-android\build.ps1 -Python $Python
  $signer=& "$out\sdk\build-tools\35.0.0\apksigner.bat" verify --print-certs $apk
  if(!($signer -match "SHA-1 digest: $ExpectedSignerSha1")){throw 'Wrong signing certificate: would break registered Android Google OAuth'}
  if((git rev-parse HEAD).Trim() -ne $revision -or (git status --porcelain)){throw 'Source revision changed during build'}
  $env:LIFEMAP_QA_API="http://127.0.0.1:$QaPort"
  $env:LIFEMAP_QA_CONTROL="http://127.0.0.1:$($QaPort+1)"
  $server=Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList @('mobile-android/qa/backend.mjs','backend',"$QaPort") -WindowStyle Hidden -PassThru -RedirectStandardOutput "$out\parity-api-$QaPort.stdout.log" -RedirectStandardError "$out\parity-api-$QaPort.stderr.log"
  $ready=$false
  for($i=0;$i -lt 60;$i++) {
    if($server.HasExited){throw 'Isolated QA server exited unexpectedly'}
    try {
      $null=Invoke-RestMethod "$env:LIFEMAP_QA_CONTROL/rows?table=financial_profile" -TimeoutSec 2
      $ready=$true;break
    } catch {Start-Sleep -Seconds 1}
  }
  if(!$ready){throw 'Isolated QA server did not start'}
  & $Python -X utf8 mobile-android/qa/parity.py dist $apk | Tee-Object -FilePath $log
  if($LASTEXITCODE -ne 0){throw 'APK parity tests failed'}
  if((git rev-parse HEAD).Trim() -ne $revision -or (git status --porcelain)){throw 'Source revision changed during QA'}
  $evidence=[ordered]@{
    version=$version;revision=$revision;passed=$true;signer_sha1=$ExpectedSignerSha1;
    apk_sha256=(Get-FileHash $apk).Hash;
    web_index_sha256=(Get-FileHash dist/index.html).Hash;
    web_assets=@(Get-ChildItem dist/assets -File | ForEach-Object { [ordered]@{file=$_.Name;sha256=(Get-FileHash $_.FullName).Hash} });
    completed_utc=[DateTime]::UtcNow.ToString('o');
    log=$log
  }
  $evidence | ConvertTo-Json -Depth 5 | Set-Content -Path $report -Encoding utf8
  Write-Output "PASS revision $revision, APK hash $($evidence.apk_sha256); see $report"
} finally {
  if($server -and !$server.HasExited){Stop-Process -Id $server.Id}
  $env:VITE_API_URL=$oldApi
  $env:LIFEMAP_QA_API=$oldQa
  $env:LIFEMAP_QA_CONTROL=$oldControl
  Pop-Location
}

