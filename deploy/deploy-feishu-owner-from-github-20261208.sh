#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

if [[ $EUID != 0 ]]; then
  echo 'Run this file with sudo.' >&2
  exit 1
fi
app=/opt/dongbo/app
base=377eba4c367304f9127be8ec82e234d58dfcf8f3
expected_tree=f600de36eb310c141776c4a2a7b04f8519a992d1
branch=refs/heads/codex/release-feishu-owner-oauth-patch
work=$(mktemp -d /tmp/dongbo-feishu-patch.XXXXXXXX)
patch="$work/release.patch"
bundle="$work/release.bundle"
release="$work/release.sh"
repo="$work/source"

curl --fail --silent --show-error --proto '=https' --max-time 30 \
  'https://raw.githubusercontent.com/kevindongbo/codex/88b60ab5579013108e0591cd3b2a2fa68a920d01/deploy/feishu-owner-oauth-20261208.patch' \
  --output "$patch"
printf '%s  %s\n' 'c6eb4dc0b6f3641c30682402281dc4766270dc104d9e572daf2e78cb3eca13a8' "$patch" | sha256sum -c -

git -C "$app" merge-base --is-ancestor HEAD "$base" || {
  echo 'Server ERP has changed since the reviewed Feishu release. No release applied.' >&2
  exit 1
}
git init --quiet "$repo"
git -C "$repo" fetch --quiet --no-tags --update-shallow "$app" "$base"
git -C "$repo" read-tree "$base"
git -C "$repo" apply --cached --unidiff-zero --whitespace=nowarn "$patch"
tree=$(git -C "$repo" write-tree)
[[ "$tree" == "$expected_tree" ]] || { echo 'Reconstructed source tree differs from the tested release.' >&2; exit 1; }
sha=$(git -C "$repo" -c user.name='ERP Release' -c user.email='erp-release@localhost' \
  commit-tree "$tree" -p "$base" -m 'Connect one Feishu account for team task statistics')
git -C "$repo" update-ref "$branch" "$sha"
git -C "$repo" bundle create "$bundle" "$branch" "^$base"
git -C "$repo" show "$sha:deploy/jacstar-wms-release.sh" > "$release"
DONGBO_RELEASE_BRANCH="$branch" DONGBO_RELEASE_BUNDLE="$bundle" bash "$release" "$@" "$sha"
