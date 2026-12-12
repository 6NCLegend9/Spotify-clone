#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
catalog="HeyKasa/Resources/Catalog/Catalog.sqlite"
test -s "$catalog" || { echo "Export an iPhone catalog first."; exit 1; }
tmp=$(mktemp -d)
export XDG_DATA_HOME="$tmp/data"
ln -s "$PWD/$catalog" "$tmp/Catalog.sqlite"
# Use the same store code, with imports supplied by the Linux test target.
sed -e 's/^import SwiftUI$/import Foundation/' -e '/^import CryptoKit$/d' \
    HeyKasa/Core/MusicStore.swift > "$tmp/MusicStore.swift"
cat > "$tmp/module.modulemap" <<EOF
module SQLite3 [system] {
    header "$(pkg-config --variable=includedir sqlite3)/sqlite3.h"
    link "sqlite3"
    export *
}
EOF
swiftc -swift-version 5 -parse-as-library -I "$tmp" HeyKasa/Core/{Models,Queue,Catalog}.swift \
    "$tmp/MusicStore.swift" Tests/GuestChecks.swift -o "$tmp/GuestChecks"
"$tmp/GuestChecks"
