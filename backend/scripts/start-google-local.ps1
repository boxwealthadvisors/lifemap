# Isolated local Google Sign-In. Does not read production DATABASE_URL and does not deploy.
param([int]$Port = 10000)
$ErrorActionPreference = 'Stop'
$envFile = Join-Path $PSScriptRoot '..\.env.google-local'
if (!(Test-Path $envFile)) { throw "Missing $envFile" }
Get-Content $envFile | ForEach-Object {
  if ($_ -match '^\s*#' -or $_ -notmatch '=') { return }
  $name, $value = $_.Split('=', 2)
  Set-Item -Path "Env:$($name.Trim())" -Value $value.Trim()
}
$env:PORT = "$Port"
$env:GOOGLE_TEST_CONTROL_PORT = "$($Port + 1)"
@(
  'DATABASE_URL','DB_HOST','DB_NAME','DB_USER','DB_PASSWORD','RENDER',
  'RESEND_API_KEY','SMTP_HOST','SMTP_PORT','SMTP_USER','SMTP_PASS','SMTP_FROM','SMTP_SECURE',
  'MAIL_FROM','OPENAI_API_KEY','LOG_ARCHIVE_WEBHOOK_URL','CLASSIFIER_SERVICE_URL',
  'JWT_SECRET','TOTP_ENC_KEY','GOOGLE_SIGNIN_TEST'
) | ForEach-Object { Remove-Item "Env:$_" -ErrorAction SilentlyContinue }
$env:HOST = '127.0.0.1'
Set-Location (Join-Path $PSScriptRoot '..\..')
node backend/scripts/local-google-test.mjs
