#!/usr/bin/env bash
set -euo pipefail
qa_root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$qa_root"
# Both paths contain only disposable evidence from this isolated emulator run.
# Remove previous runs so a missing screenshot/JSON cannot pass as fresh output.
rm -rf "$qa_root/artifacts/android-emulator"
qa_server_pid=""
qa_sampler_pid=""
qa_adb() {
  # A lost emulator must not hang the EXIT trap and hide the instrumentation
  # failure. Node is already required by this runner; no timeout binary needed.
  node --input-type=commonjs -e '
    const { spawnSync } = require("node:child_process");
    const result = spawnSync("adb", process.argv.slice(1), {
      stdio: "inherit", timeout: 10_000, killSignal: "SIGKILL",
    });
    if (result.error) console.error("Android QA device command failed:", result.error.code);
    process.exit(result.status ?? (result.error?.code === "ETIMEDOUT" ? 124 : 1));
  ' -- "$@"
}
wait_for_device_storage() {
  # sys.boot_completed can precede a responsive shell and mounted user storage.
  # Retry only this pre-test readiness probe, never instrumentation or playback.
  for ((qa_ready_attempt=1; qa_ready_attempt<=3; qa_ready_attempt++)); do
    if qa_adb shell 'test "$(getprop sys.boot_completed)" = 1 && test -d /sdcard && test -w /sdcard'; then
      return 0
    fi
    echo "Android QA storage not ready (attempt $qa_ready_attempt/3)." >&2
    sleep 1
  done
  echo "Android QA startup failed before instrumentation: storage unavailable." >&2
  return 1
}
collect_device_evidence() {
  local test_status=$?
  local evidence_status=0
  trap - EXIT
  if [[ -n "$qa_sampler_pid" ]]; then
    kill "$qa_sampler_pid" 2>/dev/null || true
    wait "$qa_sampler_pid" 2>/dev/null || true
  fi
  if mkdir -p "$qa_root/artifacts/android-emulator"; then
    qa_adb logcat -d HayKasaWebQA:D HayKasaMediaQA:D '*:S' > "$qa_root/artifacts/android-emulator/playback-diagnostics.log" 2>&1 || true
    qa_adb logcat -b main -b crash -d -t 300 AndroidRuntime:E libc:F '*:S' > "$qa_root/artifacts/android-emulator/crashes.log" 2>&1 || true
    qa_adb shell dumpsys activity services app.haykasa.android.debug > "$qa_root/artifacts/android-emulator/services.txt" 2>&1 || true
    if [[ "$test_status" -ne 0 ]]; then
      # Keep the focused window names only, so input failures can be separated
      # from a WebView assertion or a dialog that was never shown.
      qa_adb shell dumpsys window windows | grep -E 'mCurrentFocus=|mFocusedApp=' > "$qa_root/artifacts/android-emulator/window-focus.txt" || true
    fi
    qa_adb pull /sdcard/Download/haykasa-emulator-qa "$qa_root/artifacts/android-emulator/screenshots" || evidence_status=$?
  else
    evidence_status=1
  fi
  if [[ -n "$qa_server_pid" ]]; then kill "$qa_server_pid" 2>/dev/null || true; fi
  qa_adb reverse --remove tcp:3011 >/dev/null 2>&1 || true
  if [[ "$test_status" -eq 0 ]] && { [[ "$evidence_status" -ne 0 ]] || [[ ! -s "$qa_root/artifacts/android-emulator/screenshots/ui-tour.jsonl" ]] || { [[ "${HAYKASA_QA_SKIP_LIVE:-0}" != 1 ]] && [[ ! -s "$qa_root/artifacts/android-emulator/screenshots/live-playback.json" ]]; }; }; then
    echo "Android tests did not produce the required playback/tour evidence." >&2
    exit 1
  fi
  if [[ "$test_status" -eq 0 ]]; then
    node --input-type=commonjs -e '
      const fs = require("node:fs");
      try {
        if (process.env.HAYKASA_QA_SKIP_LIVE !== "1") JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        for (const line of fs.readFileSync(process.argv[2], "utf8").trim().split(/\r?\n/)) JSON.parse(line);
      } catch {
        console.error("Required Android playback/tour evidence is not valid JSON.");
        process.exit(1);
      }
    ' -- "$qa_root/artifacts/android-emulator/screenshots/live-playback.json" "$qa_root/artifacts/android-emulator/screenshots/ui-tour.jsonl"
  fi
  exit "$test_status"
}
trap collect_device_evidence EXIT
mkdir -p "$qa_root/artifacts/android-emulator"
node "$qa_root/docs/qa/android/host-sampler.mjs" > "$qa_root/artifacts/android-emulator/host-samples.jsonl" 2>&1 &
qa_sampler_pid=$!
wait_for_device_storage
# Back and dialog tests inject real input. Keep it on the unlocked test display.
qa_adb shell svc power stayon true
qa_adb shell input keyevent KEYCODE_WAKEUP
qa_adb shell wm dismiss-keyguard
wait_for_emulator_home() {
  # An Android 13 cold boot can leave a Pixel Launcher ANR over the test
  # activity. Wait for a responsive home window before injecting any keys.
  [[ "$(qa_adb shell getprop ro.kernel.qemu | tr -d '\r')" == 1 ]] || return 0
  local windows attempt stable=0 restarted=0
  qa_adb shell input keyevent KEYCODE_HOME
  for ((attempt=0; attempt<30; attempt++)); do
    windows=$(qa_adb shell dumpsys window)
    if grep -Eiq 'Application Not Responding: (com.google.android.apps.nexuslauncher|com.android.launcher3)' <<<"$windows"; then
      stable=0
      if [[ "$restarted" == 0 ]]; then
        echo "Restarting the unresponsive home launcher on the disposable emulator."
        if grep -Fq 'Application Not Responding: com.google.android.apps.nexuslauncher' <<<"$windows"; then
          qa_adb shell am force-stop com.google.android.apps.nexuslauncher
        else
          qa_adb shell am force-stop com.android.launcher3
        fi
        qa_adb shell input keyevent KEYCODE_HOME
        restarted=1
      fi
    elif grep -Eq 'mCurrentFocus=.*(nexuslauncher|launcher3|Launcher)' <<<"$windows"; then
      stable=$((stable + 1))
      if [[ "$stable" -ge 3 ]]; then return 0; fi
    else
      stable=0
    fi
    sleep 1
  done
  echo "Android emulator home window did not acquire focus before instrumentation." >&2
  return 1
}
qa_adb shell rm -rf /sdcard/Download/haykasa-emulator-qa
qa_adb logcat -b main -b crash -c
if [[ ! -f "$qa_root/.next/BUILD_ID" ]]; then
  echo "Build the current web source before running emulator QA (DISABLE_PWA=1 npm run build)." >&2
  exit 1
fi
# The androidTest-only interceptor serves this exact compiled web source while
# preserving the APK's production origin. Non-live jobs also check the local
# NextAuth guest session. Live qualification still uses the deployed APIs.
NEXTAUTH_URL=https://heykasa.vercel.app NEXTAUTH_SECRET=isolated-android-qa-secret JWT_SECRET=isolated-android-qa-secret \
  node "$qa_root/node_modules/next/dist/bin/next" start --hostname 127.0.0.1 --port 3011 \
  > "$qa_root/artifacts/android-emulator/current-web-server.log" 2>&1 &
qa_server_pid=$!
qa_server_ready=0
for ((qa_attempt=0; qa_attempt<60; qa_attempt++)); do
  if curl --fail --silent --max-time 2 --output /dev/null http://127.0.0.1:3011/; then qa_server_ready=1; break; fi
  if ! kill -0 "$qa_server_pid" 2>/dev/null; then break; fi
  sleep 1
done
if [[ "$qa_server_ready" -ne 1 ]]; then echo "Current-source QA server did not start." >&2; exit 1; fi
qa_adb reverse tcp:3011 tcp:3011
qa_commit="${GITHUB_SHA:-$(git -C "$qa_root" rev-parse HEAD)}"
if [[ ! "$qa_commit" =~ ^[a-f0-9]{40}$ ]]; then echo "Invalid QA source commit." >&2; exit 1; fi
qa_instrumentation() {
  wait_for_emulator_home || return 1
  "$qa_root/android/gradlew" -p "$qa_root/android" --no-daemon \
    -Pandroid.testInstrumentationRunnerArguments.qaCurrentWeb=1 \
    -Pandroid.testInstrumentationRunnerArguments.qaSkipLive="${HAYKASA_QA_SKIP_LIVE:-0}" \
    -Pandroid.testInstrumentationRunnerArguments.qaCommit="$qa_commit" \
    connectedDebugAndroidTest
}
qa_adb logcat -c || true
if ! qa_instrumentation; then
  # Keep the device's crash buffer and fatal lines (stack traces only, from this isolated
  # emulator) as evidence, and print them so the cause is readable in the job log.
  qa_adb logcat -d -b crash > "$qa_root/artifacts/android-emulator/crash-logcat.txt" 2>&1 || true
  qa_adb logcat -d -t 2000 -s AndroidRuntime:E chromium:E libc:F DEBUG:F ActivityManager:W \
    > "$qa_root/artifacts/android-emulator/fatal-logcat.txt" 2>&1 || true
  echo "--- device crash log (last 150 lines, minidump omitted) ---" >&2
  grep -v "F crashpad:" "$qa_root/artifacts/android-emulator/crash-logcat.txt" | tail -n 150 >&2 || true
  # The Android 13 image ships an old system WebView (Chromium 109) whose renderer sometimes
  # segfaults in its own native code on the first page. That is Google's process, not the
  # app, so that one case gets a single retry. Any other failure fails the run at once.
  if grep -q ">>> com.google.android.webview:sandboxed_process" "$qa_root/artifacts/android-emulator/crash-logcat.txt" \
    && ! grep -q ">>> app.haykasa" "$qa_root/artifacts/android-emulator/crash-logcat.txt"; then
    echo "System WebView renderer crashed; retrying the instrumentation once." >&2
    qa_adb logcat -c || true
    qa_instrumentation
  else
    exit 1
  fi
fi
bash "$qa_root/docs/qa/android/run-native-compatibility.sh"
