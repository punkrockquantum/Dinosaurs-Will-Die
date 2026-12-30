#!/usr/bin/env bash
# Builds the executables in dist/ for every supported platform.
set -euo pipefail
cd "$(dirname "$0")"
name=multi-site-playbook
rm -rf build dist
mkdir -p build dist

compile() { # os arch output
  CGO_ENABLED=0 GOOS=$1 GOARCH=$2 go build -trimpath -buildvcs=false -ldflags='-s -w' -o "$3" .
}

compile windows amd64 "dist/$name-windows-x64.exe"
# Archives keep the executable permission that a plain download would lose.
for target in darwin/arm64/macos-apple-silicon darwin/amd64/macos-intel linux/amd64/linux-x64; do
  IFS=/ read -r os arch label <<<"$target"
  compile "$os" "$arch" "build/$name"
  tar -C build -czf "dist/$name-$label.tar.gz" "$name"
done
rm -rf build
(cd dist && sha256sum -- * > SHA256SUMS.txt)
