# Normal debug APK:  .\mobile-android\build.ps1
# Emulator QA APK:   .\mobile-android\build.ps1 -Qa   (separate package, local synthetic backend, never share it as the app)
param([switch]$Qa, [string]$Python='')
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Push-Location $PSScriptRoot
try {
$version=[regex]::Match((Get-Content app/build.gradle -Raw),"versionName '([^']+)'").Groups[1].Value
if(!$version){throw 'APK version missing'}
if(!$Python){$Python=if(Test-Path "$HOME\anaconda3\python.exe"){"$HOME\anaconda3\python.exe"}else{'python'}}
$q="$HOME\Downloads\LifeMap-Android-QA"
$studio='C:\Program Files\Android\Android Studio'
$j="$studio\jbr\bin"
$sdk="$q\sdk"
$apkSigner="$sdk\build-tools\35.0.0\apksigner.bat"
$aapt="$sdk\build-tools\35.0.0\aapt.exe"
$gradleBat=Get-ChildItem "$HOME\.gradle\wrapper\dists\gradle-8.10-bin" -Recurse -Filter gradle.bat -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
if(!(Test-Path '.\gradlew.bat') -and !$gradleBat){ throw 'Gradle 8.10 is required to build the Android app with Credential Manager libraries' }
if($Qa){ $id='finance.lifemap.pocket.qa'; $web='out/web-qa'; $task=':app:assembleQaDebug'; $built='app\build\outputs\apk\qa\debug\app-qa-debug.apk'; $apk="$q\LifeMap-$version-emulator-qa.apk" }
else { $id='finance.lifemap.pocket.debug'; $web='out/web'; $task=':app:assemblePreviewDebug'; $built='app\build\outputs\apk\preview\debug\app-preview-debug.apk'; $apk="$q\LifeMap-$version-debug.apk" }
Set-Location ..
if($Qa){ node mobile-android/build-web.mjs --qa } else { node mobile-android/build-web.mjs }
Set-Location $PSScriptRoot
if(!(Test-Path $web)){ throw "Web bundle missing: $web" }
$key="$q\local-debug.jks"
if(!(Test-Path $key)){throw 'Existing preview signing key missing; never silently replace a key registered for Google sign-in'}
$sdkDir=($sdk -replace '\\','/')
Set-Content -Path local.properties -Value "sdk.dir=$sdkDir" -Encoding ascii
$env:JAVA_HOME=$studio+'\jbr'
$env:ANDROID_HOME=$sdk
$env:ANDROID_SDK_ROOT=$sdk
if(Test-Path '.\gradlew.bat'){ & .\gradlew.bat ':app:clean' $task --rerun-tasks --no-build-cache }
else { & $gradleBat -p $PSScriptRoot ':app:clean' $task --rerun-tasks --no-build-cache }
if(!(Test-Path $built)){ throw "Gradle did not produce $built" }
# A launcher manifest alone is not enough: assert the actual native classes are defined in DEX.
& $Python -X utf8 qa/verify_apk.py $built
$cert=& $apkSigner verify --print-certs $built
$cert
$badging=& $aapt dump badging $built
if(!($badging -match [regex]::Escape("package: name='$id'")) -or !($badging -match [regex]::Escape("versionName='$version'"))){throw 'Unexpected package or version'}
if(!($badging -match "launchable-activity: name='finance.lifemap.pocket.MainActivity'")){throw 'Native launcher missing'}
$badging | Select-String 'package:|^sdkVersion|targetSdkVersion|launchable-activity'
Copy-Item -Force $built $apk
Get-FileHash $apk | Format-List
} finally { Pop-Location }
