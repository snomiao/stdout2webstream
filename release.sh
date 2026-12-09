#!/bin/sh
set -eu

# Publish the exact tagged revision through the same six builds and install
# tests as the PR. Docker still uses the existing image build and push.
tag=$(npm version patch)
docker compose build
git push origin "refs/tags/$tag"
gh workflow run rust-npm-release.yml --ref "$tag" -f version="${tag#v}" -f publish=true
docker compose push
