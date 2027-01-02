#!/bin/bash
# Usage: run.sh prepare
#        run.sh test <label> [suite...]   (every suite if none are named)
#
# Runs in a checkout of Hammerspoon 2, with the steps and xcodebuild flags of its own
# .github/workflows/test.yml. Results go to $RUNNER_TEMP/results/<label>.xcresult.
set -euo pipefail

results="$RUNNER_TEMP/results"
mkdir -p "$results"

xcode() { # action, then extra arguments
  local action="$1"
  shift
  xcodebuild "$action" \
    -scheme Development \
    -destination 'platform=macOS' \
    -skipPackagePluginValidation \
    "$@" \
    CODE_SIGN_IDENTITY="" \
    CODE_SIGNING_REQUIRED=NO \
    CODE_SIGNING_ALLOWED=NO
}

prepare() {
  sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
  xcodebuild -version
  sw_vers
  npm ci
  npm run docs:generate
  xcodebuild -resolvePackageDependencies -scheme Development

  # Same virtual displays as upstream: one on each side of the runner's only display
  swiftc -O -import-objc-header scripts/virtual-displays/CGVirtualDisplay.h \
    scripts/virtual-displays/virtual-displays.swift -o "$RUNNER_TEMP/virtual-displays"
  local ready="$RUNNER_TEMP/virtual-displays.ready"
  nohup "$RUNNER_TEMP/virtual-displays" 2 --ready-file "$ready" >"$RUNNER_TEMP/virtual-displays.log" 2>&1 &
  for _ in $(seq 30); do [[ -f "$ready" ]] && break; sleep 1; done
  cat "$RUNNER_TEMP/virtual-displays.log"
  [[ -f "$ready" ]] || { echo "::error::virtual displays weren't added"; exit 1; }
}

run_tests() {
  local label="$1" suite status=0
  shift
  local only=()
  for suite in "$@"; do only+=("-only-testing:Hammerspoon 2Tests/$suite"); done

  echo "::group::Build ($label)"
  xcode build-for-testing 2>&1 | tee "$results/$label-build.log"
  echo "::endgroup::"

  # Upstream's check on the build log. It can fail only when the app was compiled just now.
  npm run check:captures -- "$results/$label-build.log" && status=0 || status=$?
  echo "- check:captures ($label): exit $status" >>"$GITHUB_STEP_SUMMARY"

  status=0
  # ${only[@]+...}: bash 3.2 treats an empty array as unset
  TEST_RUNNER_CI=true xcode test \
    -parallel-testing-enabled NO \
    -resultBundlePath "$results/$label.xcresult" \
    ${only[@]+"${only[@]}"} 2>&1 | tee "$results/$label-test.log" || status=$?
  # A failing test isn't an error here: compare.mjs decides what was expected
  echo "xcodebuild test ($label): exit $status"
  [[ -d "$results/$label.xcresult" ]] || { echo "::error::no test results for $label"; exit 1; }
}

command="$1"
shift
case "$command" in
  prepare) prepare ;;
  test) run_tests "$@" ;;
  *) echo "unknown command: $command" >&2; exit 2 ;;
esac
