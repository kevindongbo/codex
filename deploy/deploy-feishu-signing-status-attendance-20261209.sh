#!/usr/bin/env bash
set +x
set -Eeuo pipefail
umask 077

app=/opt/dongbo/app
base_tree=73a59f739fd4de399d88976977e09ba40f6bcdb5
tested_tree=93b8f3b5f5d7599594e7eb5b2644737475b9c2c0
branch=refs/heads/codex/release-feishu-signing-status-attendance-bundle

fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ $EUID == 0 ]] || fail '请通过 sudo 运行。'
[[ $# == 1 ]] || fail '请传入已审核的 GitHub 发布提交号。'
publication=$1
[[ "$publication" =~ ^[0-9a-f]{40}$ ]] || fail '请传入完整的 GitHub 发布提交号。'
base=$(git -C "$app" rev-parse HEAD)
current_tree=$(git -C "$app" rev-parse "$base^{tree}")
if [[ "$current_tree" == "$tested_tree" ]]; then
  printf 'ERP 已使用本版源码。请核对发布健康检查。\n'
  exit 0
fi
[[ "$current_tree" == "$base_tree" ]] || fail "服务器当前版本 $base 与已验证基线不同，部署已停止。"
[[ -z "$(git -C "$app" status --porcelain --untracked-files=no)" ]] ||
  fail '服务器有未提交的已跟踪文件变更，部署已停止。'

work=$(mktemp -d /tmp/dongbo-feishu-signing-status.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
patch="$work/release.patch"
repo="$work/source"
bundle="$work/release.bundle"
release="$work/release.sh"

git -C "$app" show "$publication:deploy/feishu-signing-status-attendance-20261209.patch" > "$patch"
printf '%s  %s\n' 'af54881a28c4878533960700782a0699b9202742ddaa666935b9ea12d42979b6' "$patch" | sha256sum -c -
git init --quiet "$repo"
git -C "$repo" fetch --quiet --no-tags --update-shallow "$app" "$base"
git -C "$repo" read-tree "$base"
git -C "$repo" apply --cached --whitespace=nowarn "$patch"
tree=$(git -C "$repo" write-tree)
[[ "$tree" == "$tested_tree" ]] || fail '补丁结果与已测试版本不符，部署已停止。'
target=$(git -C "$repo" -c user.name='ERP Release' -c user.email='erp-release@localhost' \
  commit-tree "$tree" -p "$base" -m 'Fix Feishu member signatures and makeup outing labels')
git -C "$repo" update-ref "$branch" "$target"
git -C "$repo" bundle create "$bundle" "$branch" "^$base"
git -C "$repo" show "$target:deploy/jacstar-wms-release.sh" > "$release"
DONGBO_RELEASE_BRANCH="$branch" DONGBO_RELEASE_BUNDLE="$bundle" bash "$release" "$target"
