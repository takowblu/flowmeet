#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE_VERSION="24.24.0"
BUILD_DIR="${FLOWMEET_COMPANION_BUILD_DIR:-$ROOT_DIR/build/macos-companion}"
APP_PATH="${FLOWMEET_COMPANION_APP_PATH:-$BUILD_DIR/Flowmeet.app}"
SIGNING_IDENTITY="${FLOWMEET_CODESIGN_IDENTITY:-}"
NOTARY_PROFILE="${FLOWMEET_NOTARY_PROFILE:-}"
# SHA-256 values come from the signed Node.js v24.24.0 release checksums.
# https://nodejs.org/en/download/archive/v24.24.0

case "$(uname -m)" in
  x86_64)
    NODE_ARCH="x64"
    MACHO_ARCH="x86_64"
    NODE_SHA256="584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272"
    ;;
  arm64)
    NODE_ARCH="arm64"
    MACHO_ARCH="arm64"
    NODE_SHA256="a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14"
    ;;
  *)
    echo "Unsupported macOS architecture: $(uname -m)" >&2
    exit 1
    ;;
esac

if [[ -e "$APP_PATH" ]]; then
  echo "Refusing to replace existing app bundle: $APP_PATH" >&2
  exit 1
fi
if [[ -n "$SIGNING_IDENTITY" && -z "$NOTARY_PROFILE" ]] || [[ -z "$SIGNING_IDENTITY" && -n "$NOTARY_PROFILE" ]]; then
  echo "Set both FLOWMEET_CODESIGN_IDENTITY and FLOWMEET_NOTARY_PROFILE for a distributable build." >&2
  exit 1
fi
ZIP_PATH=""
if [[ -n "$SIGNING_IDENTITY" ]]; then
  ZIP_PATH="${FLOWMEET_COMPANION_ZIP_PATH:-$BUILD_DIR/Flowmeet-$NODE_ARCH.zip}"
  if [[ -e "$ZIP_PATH" ]]; then
    echo "Refusing to replace existing distribution archive: $ZIP_PATH" >&2
    exit 1
  fi
fi
if [[ -n "$SIGNING_IDENTITY" ]] && ! security find-identity -v -p codesigning \
  | grep -F "$SIGNING_IDENTITY" | grep -Fq 'Developer ID Application:'; then
  echo "FLOWMEET_CODESIGN_IDENTITY must identify an available Developer ID Application certificate." >&2
  exit 1
fi
if ! command -v swiftc >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1 || ! command -v cmake >/dev/null 2>&1; then
  echo "swiftc, curl, and cmake are required to package the macOS companion." >&2
  exit 1
fi

mkdir -p "$BUILD_DIR"
mkdir -p "$(dirname "$APP_PATH")"
WORK_DIR="$(mktemp -d "$BUILD_DIR/.package.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT
ARCHIVE="node-v$NODE_VERSION-darwin-$NODE_ARCH.tar.gz"
curl --fail --location --retry 3 "https://nodejs.org/dist/v$NODE_VERSION/$ARCHIVE" --output "$WORK_DIR/$ARCHIVE"
printf '%s  %s\n' "$NODE_SHA256" "$WORK_DIR/$ARCHIVE" | shasum -a 256 -c -

mkdir -p "$WORK_DIR/Flowmeet.app/Contents/MacOS" \
  "$WORK_DIR/Flowmeet.app/Contents/Resources/Runtime" \
  "$WORK_DIR/Flowmeet.app/Contents/Resources/Bin" \
  "$WORK_DIR/Flowmeet.app/Contents/Resources/app"
tar -xzf "$WORK_DIR/$ARCHIVE" -C "$WORK_DIR"
cp "$WORK_DIR/node-v$NODE_VERSION-darwin-$NODE_ARCH/bin/node" \
  "$WORK_DIR/Flowmeet.app/Contents/Resources/Runtime/node"
cp "$WORK_DIR/node-v$NODE_VERSION-darwin-$NODE_ARCH/LICENSE" \
  "$WORK_DIR/Flowmeet.app/Contents/Resources/Node-LICENSE.txt"
mkdir -p "$WORK_DIR/Flowmeet.app/Contents/Resources/app/lib" \
  "$WORK_DIR/Flowmeet.app/Contents/Resources/app/public"
cp "$ROOT_DIR/server.js" "$ROOT_DIR/db.js" "$WORK_DIR/Flowmeet.app/Contents/Resources/app/"
cp -R "$ROOT_DIR/lib/." "$WORK_DIR/Flowmeet.app/Contents/Resources/app/lib/"
rsync -a "$ROOT_DIR/public/" \
  "$WORK_DIR/Flowmeet.app/Contents/Resources/app/public/"
cp "$ROOT_DIR/macos/FlowmeetApp/Info.plist" "$WORK_DIR/Flowmeet.app/Contents/Info.plist"
mkdir -p "$WORK_DIR/swift-module-cache"
swiftc -O -framework AppKit -framework Security -o "$WORK_DIR/Flowmeet.app/Contents/MacOS/Flowmeet" \
  -module-cache-path "$WORK_DIR/swift-module-cache" \
  "$ROOT_DIR/macos/FlowmeetApp/main.swift"

cmake -S "$ROOT_DIR/native/live-whisper" -B "$WORK_DIR/live-whisper-build" \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF
cmake --build "$WORK_DIR/live-whisper-build" --config Release --target flowmeet-whisper-live
cp "$WORK_DIR/live-whisper-build/flowmeet-whisper-live" \
  "$WORK_DIR/Flowmeet.app/Contents/Resources/Bin/flowmeet-whisper-live"
chmod 0755 "$WORK_DIR/Flowmeet.app/Contents/Resources/Bin/flowmeet-whisper-live"
"$WORK_DIR/Flowmeet.app/Contents/Resources/Bin/flowmeet-whisper-live" --protocol-version \
  | grep -qx 'flowmeet-whisper-framed-v1'

NODE_BUNDLE="$WORK_DIR/Flowmeet.app/Contents/Resources/Runtime/node"
test "$("$NODE_BUNDLE" --version)" = "v$NODE_VERSION"
for binary in "$NODE_BUNDLE" "$WORK_DIR/Flowmeet.app/Contents/MacOS/Flowmeet" \
  "$WORK_DIR/Flowmeet.app/Contents/Resources/Bin/flowmeet-whisper-live"; do
  lipo -archs "$binary" | tr ' ' '\n' | grep -Fxq "$MACHO_ARCH" || {
    echo "Packaged binary does not include expected architecture $MACHO_ARCH: $binary" >&2
    exit 1
  }
done
NODE_BUNDLE_SHA256="$(shasum -a 256 "$NODE_BUNDLE" | awk '{print $1}')"
cat > "$WORK_DIR/Flowmeet.app/Contents/Resources/runtime-manifest.json" <<MANIFEST
{
  "nodeVersion": "$NODE_VERSION",
  "architecture": "$NODE_ARCH",
  "archiveSha256": "$NODE_SHA256",
  "binarySha256": "$NODE_BUNDLE_SHA256"
}
MANIFEST

if [[ -n "$SIGNING_IDENTITY" ]]; then
  codesign --force --deep --options runtime --timestamp --sign "$SIGNING_IDENTITY" "$WORK_DIR/Flowmeet.app"
else
  codesign --force --deep --sign - "$WORK_DIR/Flowmeet.app"
fi
codesign --verify --deep --strict "$WORK_DIR/Flowmeet.app"
if [[ -n "$SIGNING_IDENTITY" ]]; then
  TEMP_ZIP="$WORK_DIR/Flowmeet-notarization.zip"
  ditto -c -k --keepParent "$WORK_DIR/Flowmeet.app" "$TEMP_ZIP"
  xcrun notarytool submit "$TEMP_ZIP" --keychain-profile "$NOTARY_PROFILE" --wait
  xcrun stapler staple "$WORK_DIR/Flowmeet.app"
  xcrun stapler validate "$WORK_DIR/Flowmeet.app"
  spctl --assess --type execute --verbose=2 "$WORK_DIR/Flowmeet.app"
fi
mv "$WORK_DIR/Flowmeet.app" "$APP_PATH"
if [[ -n "$SIGNING_IDENTITY" ]]; then
  mkdir -p "$(dirname "$ZIP_PATH")"
  ditto -c -k --keepParent "$APP_PATH" "$ZIP_PATH"
  echo "Created signed and notarized distribution: $ZIP_PATH"
else
  echo "Created development-only app bundle: $APP_PATH"
  echo "Ad-hoc signed. This is not a Developer ID signature and is not notarized."
fi
