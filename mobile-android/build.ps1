# Normal debug APK:  .\mobile-android\build.ps1
# Emulator QA APK:   .\mobile-android\build.ps1 -Qa   (separate package, local synthetic backend, never share it as the app)
param([switch]$Qa)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Push-Location $PSScriptRoot
try {
$version='0.8'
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
if(!(Test-Path $key)){
 & "$j\keytool.exe" -genkeypair -alias androiddebugkey -keystore $key -storepass android -keypass android -dname 'CN=Android Debug,O=Android,C=US' -keyalg RSA -keysize 2048 -validity 3650
}
$sdkDir=($sdk -replace '\\','/')
Set-Content -Path local.properties -Value "sdk.dir=$sdkDir" -Encoding ascii
$env:JAVA_HOME=$studio+'\jbr'
$env:ANDROID_HOME=$sdk
$env:ANDROID_SDK_ROOT=$sdk
if(Test-Path '.\gradlew.bat'){ & .\gradlew.bat $task }
else { & $gradleBat -p $PSScriptRoot $task }
if(!(Test-Path $built)){ throw "Gradle did not produce $built" }
Copy-Item -Force $built $apk
& $apkSigner verify --print-certs $apk
& $aapt dump badging $apk | Select-String 'package:|^sdkVersion|targetSdkVersion|launchable-activity'
Get-FileHash $apk | Format-List
} finally { Pop-Location }
