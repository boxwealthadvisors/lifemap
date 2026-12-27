# Normal debug APK:  .\mobile-android\build.ps1
# Emulator QA APK:   .\mobile-android\build.ps1 -Qa   (separate package, local synthetic backend, never share it as the app)
param([switch]$Qa)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Push-Location $PSScriptRoot
try {
$version='0.7'
$q="$HOME\Downloads\LifeMap-Android-QA"
$studio='C:\Program Files\Android\Android Studio'
$j="$studio\jbr\bin"
$aapt="$q\sdk\build-tools\35.0.0\aapt2.exe"
$align="$q\sdk\build-tools\35.0.0\zipalign.exe"
$sig=(Get-Item "$HOME\.gradle\caches\modules-2\files-2.1\com.android.tools.build\apksig\7.4.2\*\apksig-7.4.2.jar" | Select-Object -First 1).FullName
$framework="$q\sdk\platforms\android-35\android.jar"
if($Qa){ $id='finance.lifemap.pocket.qa'; $origin='http://127.0.0.1:4410'; $flag='true'; $web='out/web-qa'; $o='out/apk-qa'; $apk="$q\LifeMap-$version-emulator-qa.apk" }
else { $id='finance.lifemap.pocket.debug'; $origin='https://lifemaps-backend-yzb6.onrender.com'; $flag='false'; $web='out/web'; $o='out/apk'; $apk="$q\LifeMap-$version-debug.apk" }
Set-Location ..
if($Qa){ node mobile-android/build-web.mjs --qa } else { node mobile-android/build-web.mjs }
Set-Location $PSScriptRoot
if(Test-Path $o){ Remove-Item -Recurse -Force $o }
New-Item -ItemType Directory -Force $o/res,$o/gen,$o/classes,$o/dex | Out-Null
Copy-Item -Recurse res/* $o/res
if($Qa){ Copy-Item -Recurse -Force qa/res/* $o/res; (Get-Content $o/res/values/app.xml -Raw).Replace('<string name="app_name">LifeMap</string>','') | Set-Content $o/res/values/app.xml }
Copy-Item ../src/assets/box-logo-mark.png $o/res/drawable/mark.png
Set-Content $o/gen/Config.java "package finance.lifemap.pocket; final class Config { static final boolean QA=$flag; static final String API_ORIGIN=`"$origin`"; }"
& $aapt compile --dir $o/res -o $o/res.zip
& $aapt link -I $framework --manifest AndroidManifest.xml --rename-manifest-package $id -o $o/unsigned.apk $o/res.zip
& "$j\javac.exe" --release 11 -cp $framework -d $o/classes MainActivity.java SessionVault.java $o/gen/Config.java
& "$j\jar.exe" cf $o/classes.jar -C $o/classes .
& "$j\java.exe" -cp "$studio\plugins\android\lib\r8.jar" com.android.tools.r8.D8 --release --min-api 26 --lib $framework --output $o/dex $o/classes.jar
& "$j\jar.exe" uf $o/unsigned.apk -C $o/dex classes.dex
python -c "import zipfile,pathlib,sys; z=zipfile.ZipFile(sys.argv[1],'a',zipfile.ZIP_DEFLATED); root=pathlib.Path(sys.argv[2]); [z.write(p,'assets/'+p.relative_to(root).as_posix()) for p in root.rglob('*') if p.is_file()]; z.close()" $o/unsigned.apk $web
$key="$q\local-debug.jks"
if(!(Test-Path $key)){
 & "$j\keytool.exe" -genkeypair -alias androiddebugkey -keystore $key -storepass android -keypass android -dname 'CN=Android Debug,O=Android,C=US' -keyalg RSA -keysize 2048 -validity 3650
}
& $align -f 4 $o/unsigned.apk $o/aligned.apk
& "$j\java.exe" -cp $sig DebugSign.java $key $o/aligned.apk $apk
& $align -c 4 $apk
& $aapt dump badging $apk | Select-String 'package:|^sdkVersion|targetSdkVersion|launchable-activity'
Get-FileHash $apk | Format-List
} finally { Pop-Location }
