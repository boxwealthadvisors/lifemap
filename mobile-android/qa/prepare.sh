# Waits for an emulator, installs the QA APK and keeps the screen on.  prepare.sh <serial>
Q="$(cygpath -m ~/Downloads/LifeMap-Android-QA)"; A="$Q/sdk/platform-tools/adb.exe -s $1"
$A wait-for-device; until [ "$($A shell getprop sys.boot_completed | tr -d '\r')" = 1 ]; do sleep 2; done
until $A install -r "$Q/LifeMap-0.7-emulator-qa.apk" 2>&1 | grep -q Success; do sleep 3; done
$A shell 'svc power stayon true; settings put system screen_off_timeout 1800000; settings put secure show_ime_with_hard_keyboard 1; locksettings set-disabled true; input keyevent WAKEUP; wm dismiss-keyguard'
echo "$1 ready"
