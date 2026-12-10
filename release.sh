#!/bin/sh
set -eu

# Publish the exact tagged revision through the same six builds and install
# tests as the PR. Docker still uses the existing image build and push.
if [ "$(git branch --show-current)" != main ]; then
  echo "Run the release from main." >&2
  exit 1
fi
tag=$(npm version patch)
docker compose build
git push --atomic origin HEAD:refs/heads/main "refs/tags/$tag"
gh workflow run rust-npm-release.yml --ref "$tag" -f version="${tag#v}" -f publish=true
docker compose push
