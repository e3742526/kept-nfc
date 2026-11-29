#!/usr/bin/env bash
# Build a disposable simulator copy with a synthetic session against the loopback fixture.
# The copy supplies only session and optional capture setup. Use the usual build for app distribution.
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.."
fixture_build="${1:?Pass the packaged iOS web assets directory}"
fixture_out="${2:?Pass a benchmark output directory}"
fixture_lane="${3:?Pass before or after}"
fixture_ref="${4:-worktree}"
case "$fixture_lane" in before|after) ;; *) exit 2 ;; esac
mkdir -p "$fixture_out"
fixture_out=$(cd -- "$fixture_out" && pwd)
fixture_copy=$(mktemp -d "$fixture_out/project.XXXXXX")
rsync -a --exclude /App/App/public apps/ios/ios/ "$fixture_copy/ios/"
ln -s "$PWD/apps/ios/NativeStore" "$fixture_copy/NativeStore"
fixture_public="$fixture_copy/ios/App/App/public"
# Capacitor paths are relative to the bundled index, so each lane gets the matching assets.
mkdir -p "$fixture_public"
cp -R "$fixture_build/." "$fixture_public/"
fixture_swift="$fixture_copy/ios/App/App/KeptBridge.swift"
if [[ "$fixture_ref" != worktree ]]; then
  git show "$fixture_ref:apps/ios/ios/App/App/KeptBridge.swift" > "$fixture_swift"
fi
python3 - "$fixture_swift" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
source = path.read_text()
read = "    static func read() throws -> KeptConnection? {"
open_store = "        opened = store"
assert source.count(read) == 1 and source.count(open_store) == 1
source = source.replace(read, read + '''
        #if targetEnvironment(simulator)
        if ProcessInfo.processInfo.environment["KEPT_PHASE7B_SESSION"] == "1" {
            return KeptConnection(
                origin: URL(string: "http://127.0.0.1:43471")!,
                account: "01911111-1111-7111-8111-111111111111", epoch: "phase7b-fixture",
                cookie: "session=synthetic-phase7b", appleUser: nil
            )
        }
        #endif''')
source = source.replace(open_store, r'''
        #if targetEnvironment(simulator)
        if ProcessInfo.processInfo.environment["KEPT_PHASE7B_SEED_CAPTURE"] == "1" {
            let context = "http://127.0.0.1:43471|01911111-1111-7111-8111-111111111111|phase7b-fixture"
            let capture = "01911111-1111-7111-8111-111111111222"
            let file = "01911111-1111-7111-8111-111111111333"
            let location = "01911111-1111-7111-8111-111111111444"
            if try store.pending(context: context).isEmpty && store.completions(context: context)[capture] == nil {
                let data = Data("%PDF-1.7\nSynthetic Phase 7B document\n".utf8)
                try store.stage(context: context, draft: capture, file: file, offset: 0, data: data)
                let payload = #"{"name":"Phase 7B capture","locationId":"\#(location)","batchId":"\#(capture)"}"#
                _ = try store.commit(
                    context: context, id: capture, payload: payload,
                    takenAt: "2026-11-29T00:00:00Z",
                    files: [StagedOriginal(id: file, name: "fixture.pdf", mime: "application/pdf",
                                           role: "document", bytes: data.count)]
                )
            }
        }
        #endif
''' + open_store)
path.write_text(source)
PY
xcodebuild -project "$fixture_copy/ios/App/App.xcodeproj" -scheme App \
  -configuration Release -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$fixture_out/derived" ARCHS="$(uname -m)" CODE_SIGNING_ALLOWED=NO \
  PRODUCT_BUNDLE_IDENTIFIER="info.keptinventory.nfc.phase7b.$fixture_lane" build
