#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
[[ $EUID == 0 ]]
app=/opt/dongbo/app
base=$(git -C "$app" rev-parse HEAD)
[[ "$(git -C "$app" rev-parse "$base^{tree}")" == f600de36eb310c141776c4a2a7b04f8519a992d1 ]] || { echo 'Unexpected ERP baseline; deployment stopped.' >&2; exit 1; }
work=$(mktemp -d /tmp/dongbo-feishu-members.XXXXXXXX)
repo="$work/source"
patch="$work/release.patch"
bundle="$work/release.bundle"
release="$work/release.sh"
branch=refs/heads/codex/feishu-member-connections
git -C "$app" show '68678c2a7d7201cf953d14c80c61eeef003061a6:deploy/feishu-member-connections-20261208.patch' > "$patch"
printf '%s  %s\n' 7d7284138628d11ae7c07b5f37df6961873e4ec99ccead2401fbe9fbe4c1acb9 "$patch" | sha256sum -c -
git init -q "$repo"
git -C "$repo" fetch -q --no-tags --update-shallow "$app" "$base"
git -C "$repo" read-tree "$base"
git -C "$repo" apply --cached --unidiff-zero --whitespace=nowarn "$patch"
tree=$(git -C "$repo" write-tree)
[[ "$tree" == 750d4a01e9deac1748b611f318cb176160eea002 ]]
sha=$(git -C "$repo" -c user.name='ERP Release' -c user.email=erp-release@localhost commit-tree "$tree" -p "$base" -m 'Update Feishu personal signing and account connections')
git -C "$repo" update-ref "$branch" "$sha"
git -C "$repo" bundle create "$bundle" "$branch" "^$base"
git -C "$repo" show "$sha:deploy/jacstar-wms-release.sh" > "$release"
DONGBO_RELEASE_BRANCH="$branch" DONGBO_RELEASE_BUNDLE="$bundle" bash "$release" "$@" "$sha"
