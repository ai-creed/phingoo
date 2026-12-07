#!/usr/bin/env bash
# Create the GitHub Release for <tag> if needed, then upload <files...>.
# The macOS job and both Windows matrix jobs run in parallel on the same tag
# and any of them may create the Release first, so a failed create is fine as
# long as the Release now exists; only then do we upload (with --clobber).
set -euo pipefail
tag="$1"
shift
if ! err=$(gh release create "$tag" --title "$tag" --notes "See CHANGELOG.md for release notes." 2>&1); then
  if ! gh release view "$tag" >/dev/null 2>&1; then
    echo "$err" >&2
    exit 1
  fi
  echo "release $tag already exists (created by another job); uploading"
fi
gh release upload "$tag" "$@" --clobber
