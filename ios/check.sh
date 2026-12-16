#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
node Tests/VideoPlayerChecks.mjs
xcrun --sdk macosx swiftc -parse-as-library -swift-version 5 \
    HeyKasa/Core/{Models,Queue}.swift Tests/CoreChecks.swift -o build/CoreChecks
./build/CoreChecks
xcrun --sdk macosx swiftc -parse-as-library -swift-version 5 \
    HeyKasa/Core/Models.swift HeyKasa/Player/{AudioSearch,OpusCAF,YouTubeAudio,StreamResolver}.swift Tests/StreamChecks.swift -o build/StreamChecks
./build/StreamChecks
catalog=HeyKasa/Resources/Catalog/Catalog.sqlite
if [[ -s "$catalog" ]]; then
    xcrun --sdk macosx swiftc -parse-as-library -swift-version 5 \
        HeyKasa/Core/{Models,Catalog}.swift Tests/CatalogChecks.swift -o build/CatalogChecks
    ./build/CatalogChecks "$catalog"
fi

# Use an isolated simulator so an existing installation and library are untouched.
read -r runtime device < <(xcrun simctl list devices available -j | python3 -c '
import json, sys
options = []
for os, devices in json.load(sys.stdin)["devices"].items():
    if ".iOS-" not in os:
        continue
    version = tuple(map(int, os.split(".iOS-")[-1].split("-")))
    for device in devices:
        if version >= (17,) and device["name"].startswith("iPhone") and device.get("deviceTypeIdentifier"):
            options.append((version, os, device["deviceTypeIdentifier"]))
if not options:
    sys.exit("Install an iOS 17 or later simulator with an iPhone device in Xcode.")
print(*max(options)[1:])
')
udid=$(xcrun simctl create "HeyKasa check $$" "$device" "$runtime")
cleanup() {
    xcrun simctl shutdown "$udid" || true
    xcrun simctl delete "$udid" || true
}
trap cleanup EXIT
xcrun simctl boot "$udid"

# Let the simulator migrate its data while Xcode builds the app.
xcodebuild -project HeyKasa.xcodeproj -scheme HeyKasa -configuration Debug \
    -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath "$PWD/build/DerivedData" CODE_SIGNING_ALLOWED=NO build
app="$PWD/build/DerivedData/Build/Products/Debug-iphonesimulator/HeyKasa.app"
if [[ -s "$catalog" ]]; then cmp "$catalog" "$app/Catalog/Catalog.sqlite"; fi
cmp HeyKasa/Resources/YouTubePlayer.html "$app/YouTubePlayer.html"
for file in ShipporiMinchoB1-Bold.ttf ZenKakuGothicNew-{Regular,Medium,Bold}.ttf Assets.car PrivacyInfo.xcprivacy; do
    test -s "$app/$file"
done
for n in 0 1 2; do
    test ! -e "$app/Sound$n.m4a"
    test ! -d "HeyKasa/Resources/Assets.xcassets/Cover$n.imageset"
done

xcrun simctl bootstatus "$udid" -b
xcrun simctl install "$udid" "$app"
bundle=app.heykasa.ios
launch=$(SIMCTL_CHILD_HEYKASA_API_ORIGIN=http://127.0.0.1:1 xcrun simctl launch "$udid" "$bundle")
echo "$launch"
pid=$(echo "$launch" | awk 'END { print $NF }')
sleep 5
kill -0 "$pid"
xcrun simctl io "$udid" screenshot "$PWD/build/Home.png"
echo "Saved an offline launch screenshot to ios/build/Home.png"
xcrun simctl terminate "$udid" "$bundle"

# CI does not have the private catalog. Use two public track records solely
# in the disposable simulator project so the feature card is actually present.
uiProject="$PWD/HeyKasa.xcodeproj"
if [[ ! -s "$catalog" ]]; then
    staging=$(mktemp -d "$PWD/build/taps.XXXXXXXX")
    cp -R HeyKasa HeyKasa.xcodeproj Tests "$staging/"
    uiProject="$staging/HeyKasa.xcodeproj"
    sqlite3 "$staging/$catalog" < Tests/TapFixture.sql
fi
xcodebuild test -project "$uiProject" -scheme HeyKasa -configuration Debug \
    -destination "platform=iOS Simulator,id=$udid" -parallel-testing-enabled NO \
    -derivedDataPath "$PWD/build/TapDerivedData" -only-testing:HeyKasaUITests
