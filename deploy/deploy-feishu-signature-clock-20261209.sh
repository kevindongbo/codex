#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

app=/opt/dongbo/app
publication=fc54577692613fa8ee16b811b78628525185c97f
base_tree=ee7a527c79d6a148eafeb948f7c4388559cdf3d1
tested_tree=73a59f739fd4de399d88976977e09ba40f6bcdb5
branch=refs/heads/codex/release-feishu-signature-clock-bundle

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

work=$(mktemp -d /tmp/dongbo-feishu-signature-clock.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
patch="$work/release.patch"
repo="$work/source"
bundle="$work/release.bundle"
release="$work/release.sh"

git -C "$app" show "$publication:deploy/feishu-signature-clock-20261209.patch" > "$patch"
printf '%s  %s\n' '66e1b3b73e4ef9fcc5c6ab683795efcd770f444ad6a051a7d90bf2f104f61940' "$patch" | sha256sum -c -
git init --quiet "$repo"
git -C "$repo" fetch --quiet --no-tags --update-shallow "$app" "$base"
git -C "$repo" read-tree "$base"
git -C "$repo" apply --cached --whitespace=nowarn "$patch"
tree=$(git -C "$repo" write-tree)
[[ "$tree" == "$tested_tree" ]] || fail '补丁还原结果与测试版本不符，部署已停止。'
target=$(git -C "$repo" -c user.name='ERP Release' -c user.email='erp-release@localhost' \
  commit-tree "$tree" -p "$base" -m 'Deploy Feishu signature separation and Beijing clock')
git -C "$repo" update-ref "$branch" "$target"
git -C "$repo" bundle create "$bundle" "$branch" "^$base"
git -C "$repo" show "$target:deploy/jacstar-wms-release.sh" > "$release"
DONGBO_RELEASE_BRANCH="$branch" DONGBO_RELEASE_BUNDLE="$bundle" bash "$release" "$target"
