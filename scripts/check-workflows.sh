#!/bin/sh
# Lint the GitHub workflows with the pinned actionlint. Downloads the release
# archive for this host once into node_modules/.cache, verifies it against
# scripts/toolchain.sha256, and runs it over .github/workflows.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
version=1.7.12
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) asset="actionlint_${version}_linux_amd64.tar.gz" ;;
  Linux-aarch64 | Linux-arm64) asset="actionlint_${version}_linux_arm64.tar.gz" ;;
  Darwin-arm64) asset="actionlint_${version}_darwin_arm64.tar.gz" ;;
  Darwin-x86_64) asset="actionlint_${version}_darwin_amd64.tar.gz" ;;
  *)
    echo "check-workflows: no pinned actionlint for $(uname -s)-$(uname -m)" >&2
    exit 1
    ;;
esac
cache="node_modules/.cache/actionlint/${version}"
mkdir -p "$cache"
if [ ! -x "$cache/actionlint" ]; then
  if [ ! -f "$cache/$asset" ]; then
    curl -fL --retry 3 --retry-delay 30 -o "$cache/$asset" \
      "https://github.com/rhysd/actionlint/releases/download/v${version}/${asset}"
  fi
  sh scripts/verify-toolchain.sh "$cache/$asset" "$asset"
  tar -xzf "$cache/$asset" -C "$cache"
fi
exec "$cache/actionlint" -no-color -shellcheck= .github/workflows/*.yml
