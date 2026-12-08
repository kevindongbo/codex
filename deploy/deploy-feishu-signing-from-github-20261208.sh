#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

app=/opt/dongbo/app
publication=c83ae78dedf56ce26640860dfa992d7644136216
base_tree=750d4a01e9deac1748b611f318cb176160eea002
tested_tree=ee7a527c79d6a148eafeb948f7c4388559cdf3d1
branch=refs/heads/codex/release-feishu-signing-attendance-bundle

fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ $EUID == 0 ]] || fail '请通过 sudo 运行。'
base=$(git -C "$app" rev-parse HEAD)
current_tree=$(git -C "$app" rev-parse "$base^{tree}")
if [[ "$current_tree" == "$tested_tree" ]]; then
  printf '服务器已切换到相同源码，请核对上次发布的健康检查结果。\n'
  exit 0
fi
[[ "$current_tree" == "$base_tree" ]] || fail "服务器当前版本 $base 与已验证基线不同，部署已停止。"
[[ -z "$(git -C "$app" status --porcelain --untracked-files=no)" ]] ||
  fail '服务器有未提交的已跟踪文件变更，部署已停止。'

work=$(mktemp -d /tmp/dongbo-feishu-signing.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
patch="$work/release.patch"
repo="$work/source"
bundle="$work/release.bundle"
release="$work/release.sh"

git -C "$app" show "$publication:deploy/feishu-signing-attendance-20261208.patch" > "$patch"
printf '%s  %s\n' 'eb52d61cc5c9fdbbe941404a6fa021f8e81093ab8adac7eafd204e5a5e11e478' "$patch" | sha256sum -c -
git init --quiet "$repo"
git -C "$repo" fetch --quiet --no-tags --update-shallow "$app" "$base"
git -C "$repo" read-tree "$base"
git -C "$repo" apply --cached --whitespace=nowarn "$patch"
tree=$(git -C "$repo" write-tree)
[[ "$tree" == "$tested_tree" ]] || fail '补丁还原结果与测试版本不符，部署已停止。'
target=$(git -C "$repo" -c user.name='ERP Release' -c user.email='erp-release@localhost' \
  commit-tree "$tree" -p "$base" -m 'Deploy Feishu signing and makeup attendance')
git -C "$repo" update-ref "$branch" "$target"
git -C "$repo" bundle create "$bundle" "$branch" "^$base"
git -C "$repo" show "$target:deploy/jacstar-wms-release.sh" > "$release"
DONGBO_RELEASE_BRANCH="$branch" DONGBO_RELEASE_BUNDLE="$bundle" bash "$release" "$target"
