#!/bin/sh
# Build the desktop downloads into desktop/dist, for all systems: desktop/build.sh [version]
set -eu
cd "$(dirname "$0")/.."
version=${1:-$(git describe --tags --always --dirty 2>/dev/null || echo dev)}
dist=desktop/dist
rm -rf "$dist"
mkdir -p "$dist"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

build() { # os arch output [linker flags]
    echo "$1 $2"
    CGO_ENABLED=0 GOOS=$1 GOARCH=$2 go build -trimpath -ldflags "-s -w -X main.version=$version ${4:-}" -o "$3" ./desktop
}

pack() { # name folder file
    # without the extra files that tar on macOS adds
    COPYFILE_DISABLE=1 tar -czf "$dist/heatlossjs-$1.tar.gz" -C "$2" "$3"
}

# windowsgui: without a console window
build windows amd64 "$dist/heatlossjs-windows.exe" "-H=windowsgui"

# In an archive, as a plain download would not be executable
for arch in amd64 arm64; do
    mkdir "$work/linux-$arch"
    build linux "$arch" "$work/linux-$arch/heatlossjs"
done
pack linux-x86_64 "$work/linux-amd64" heatlossjs
pack linux-arm64 "$work/linux-arm64" heatlossjs

# Numbers only, as macOS requires
number=$(echo "$version" | sed -n 's/^v\{0,1\}\([0-9][0-9.]*\).*/\1/p')
for arch in amd64 arm64; do
    app="$work/darwin-$arch/heatlossjs.app"
    mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
    build darwin "$arch" "$app/Contents/MacOS/heatlossjs"
    cp desktop/icon.icns "$app/Contents/Resources/icon.icns"
    sed "s/VERSION/${number:-0}/" desktop/Info.plist > "$app/Contents/Info.plist"
    if command -v codesign >/dev/null; then
        # No identity, but without this macOS calls a downloaded app damaged
        codesign --force --sign - "$app"
    else
        echo "  not signed: build on macOS for an app to give to others"
    fi
done
pack macos-intel "$work/darwin-amd64" heatlossjs.app
pack macos-apple-silicon "$work/darwin-arm64" heatlossjs.app
ls -lh "$dist"
