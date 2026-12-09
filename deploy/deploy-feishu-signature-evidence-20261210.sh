#!/usr/bin/env bash
set +x
set -Eeuo pipefail
umask 077

app=/opt/dongbo/app
release_branch=refs/heads/codex/release-feishu-signature-evidence-bundle
mode=()
base_tree=a4e19828028bb63fd9d622ffde7ce0897626d866
expected=737280ac25257161d731991f4caf31ff3172b38d
checksum=255ba2e709deaadafaae8903b97d4ac0679cf98e7a46b9baaa43330a5e0f7d70
patch_file=feishu-signature-evidence-20261210.patch

fail() { printf '%s\n' "$1" >&2; exit 1; }
if [[ "${1:-}" == check ]]; then
  mode=(check)
  shift
fi
[[ $# == 1 && $1 =~ ^[0-9a-f]{40}$ ]] || fail '请传入发布包的完整 GitHub 提交号。'
[[ $EUID == 0 ]] || fail '请通过 sudo 运行。'
publication=$1
base=$(git -C "$app" rev-parse HEAD)
current_tree=$(git -C "$app" rev-parse "$base^{tree}")

if [[ "$current_tree" == "$expected" ]]; then
  printf 'ERP 已使用本次修复源码，当前提交为 %s。\n' "$base"
  exit 0
fi
[[ "$current_tree" == "$base_tree" ]] || fail "生产版本 $base 与已验证基线不同，部署已停止。"
[[ -z "$(git -C "$app" status --porcelain --untracked-files=no)" ]] ||
  fail '服务器有未提交的已跟踪文件变更，部署已停止。'

work=$(mktemp -d /tmp/dongbo-feishu-signature-evidence.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
repo="$work/repo"
patch="$work/release.patch"
bundle="$work/release.bundle"
release="$work/release.sh"

git -C "$app" show "$publication:deploy/$patch_file" > "$patch"
printf '%s  %s\n' "$checksum" "$patch" | sha256sum -c -
git init -q "$repo"
git -C "$repo" fetch -q --no-tags --update-shallow "$app" "$base"
git -C "$repo" read-tree "$base"
git -C "$repo" apply --cached --check --whitespace=nowarn "$patch"
git -C "$repo" apply --cached --whitespace=nowarn "$patch"
tree=$(git -C "$repo" write-tree)
[[ "$tree" == "$expected" ]] || fail '补丁所得版本与已验证版本不同，部署已停止。'

target=$(git -C "$repo" -c user.name='ERP Release' -c user.email='erp-release@localhost' \
  commit-tree "$tree" -p "$base" -m 'Preserve Feishu Countersign evidence and verified Or-Sign operators')
git -C "$repo" update-ref "$release_branch" "$target"
git -C "$repo" bundle create "$bundle" "$release_branch" "^$base"
git -C "$repo" show "$target:deploy/jacstar-wms-release.sh" > "$release"
DONGBO_RELEASE_BRANCH="$release_branch" DONGBO_RELEASE_BUNDLE="$bundle" bash "$release" "${mode[@]}" "$target"
