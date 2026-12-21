#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
mkdir -p dist-mac
export MACOSX_DEPLOYMENT_TARGET=14.0
xcrun swiftc -swift-version 5 -parse-as-library -typecheck macos/{Library,Images,Folders,Host}.swift
xcrun swiftc -swift-version 5 -parse-as-library macos/{Library,Images,Checks}.swift -o dist-mac/check
dist-mac/check
