#!/usr/bin/env bash
# Runs the phone flows on the CI emulator (issues 176, 177). The emulator reaches this machine's gateway and ntfy
# server on its own 127.0.0.1 (adb reverse), so the push endpoint the gateway gets is a loopback one.
set -euo pipefail

# Whatever happens, keep what the phone and the gateway said, for the failure report.
report() {
  adb logcat -d > logcat.txt 2>&1 || true
  curl -s -H "authorization: Bearer $GATEWAY_TOKEN" http://127.0.0.1:8788/api/v1/devices > devices.json || true
}
trap report EXIT

adb root
adb wait-for-device
adb reverse tcp:8788 tcp:8788
adb reverse tcp:2586 tcp:2586

# The distributor: the ntfy app, pointed at the ntfy server on this runner before it first starts.
adb install ntfy.apk
pkg=io.heckel.ntfy
uid=$(adb shell stat -c %u "/data/data/$pkg" | tr -d '\r')
prefs="/data/data/$pkg/shared_prefs"
adb shell mkdir -p "$prefs"
adb shell "printf '%s\n' \"<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\" '<map>' '<string name=\"DefaultBaseURL\">http://127.0.0.1:2586</string>' '</map>' > $prefs/MainPreferences.xml"
adb shell chown -R "$uid:$uid" "$prefs"
adb shell chmod 771 "$prefs"
adb shell chmod 660 "$prefs/MainPreferences.xml"
adb shell restorecon -R "/data/data/$pkg" || true
adb shell pm grant "$pkg" android.permission.POST_NOTIFICATIONS || true
# Its subscriber runs as a foreground service, which Android only lets start from the background for apps left out of
# battery optimization (as a person is asked to do in the ntfy app).
adb shell dumpsys deviceidle whitelist +"$pkg"
# A newly installed app gets no broadcasts until it has been opened once.
adb shell monkey -p "$pkg" -c android.intent.category.LAUNCHER 1
sleep 5
adb shell input keyevent KEYCODE_HOME

adb install mobile/android/app/build/outputs/apk/debug/app-debug.apk
# The permission dialog is the system's; the flow checks the notification, not the dialog.
adb shell pm grant com.smartyprompts.app android.permission.POST_NOTIFICATIONS
maestro test --debug-output maestro-debug \
  -e GATEWAY=http://127.0.0.1:8788 -e CODE="$CODE" -e TOKEN="$GATEWAY_TOKEN" \
  mobile/maestro/flows.yaml
