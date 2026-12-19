#!/usr/bin/env bash
# Run on Linux with Node, Go, Python and a checkout (or extracted source zip).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p release
if [[ ! -d node_modules || "${CLEAN_FRONTEND:-0}" = 1 ]]; then npm ci; fi
npm run typecheck
npm test
npm run build
go mod download
go mod verify
go vet ./...
go test ./...
winres="${WINRES:-$(go env GOPATH)/bin/go-winres}"
if [[ ! -x "$winres" ]]; then
  GOBIN="$(pwd)/release" go install github.com/tc-hib/go-winres@v0.3.3
  winres="$(pwd)/release/go-winres"
fi
"$winres" simply --arch amd64,arm64 --out rsrc --icon build/icon.png --manifest gui \
  --product-version 1.1.3 --file-version 1.1.3 --file-description '鲸屿' \
  --product-name '鲸屿' --original-filename XiaoJing.exe

export CGO_ENABLED=0
for arch in amd64 arm64; do
  GOOS=windows GOARCH=$arch go vet ./...
  GOOS=windows GOARCH=$arch go build -trimpath -buildvcs=false -ldflags='-s -w -H=windowsgui' -o "release/XiaoJing-$arch.exe" .
  GOOS=linux GOARCH=$arch go build -trimpath -buildvcs=false -ldflags='-s -w' -o "release/xiaojing-$arch" .
done
cp release/xiaojing-amd64 release/xiaojing
python3 scripts/package.py "$@"
