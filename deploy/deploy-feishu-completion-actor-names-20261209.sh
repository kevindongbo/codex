#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

app=/opt/dongbo/app
release_branch=refs/heads/codex/release-feishu-completion-actor-names-bundle
mode=()

fail() { printf '%s\n' "$1" >&2; exit 1; }
if [[ "${1:-}" == check ]]; then
  mode=(check)
  shift
fi
[[ $# == 1 && $1 =~ ^[0-9a-f]{40}$ ]] || fail '请传入发布包完整的 GitHub 提交号。'
[[ $EUID == 0 ]] || fail '请通过 sudo 运行。'
publication=$1
base=$(git -C "$app" rev-parse HEAD)
base_tree=$(git -C "$app" rev-parse "$base^{tree}")

case "$base_tree" in
  93b8f3b5f5d7599594e7eb5b2644737475b9c2c0)
    patch_file=feishu-completion-actor-names-20261209.patch
    checksum=4ce47c6f9e6f4185f6c016999a1377a936afa22e6159daf108d87d259ef527db
    expected=a4e19828028bb63fd9d622ffde7ce0897626d866
    ;;
  73a59f739fd4de399d88976977e09ba40f6bcdb5)
    patch_file=feishu-completion-actor-names-clock-20261209.patch
    checksum=ef65c820bb1b1417c3f50b0a89d0e3a594490eb117237ba0c53ebdeda700ea67
    expected=b487ec8780fc325dd43c18f7140d03d0f9338114
    ;;
  a4e19828028bb63fd9d622ffde7ce0897626d866|b487ec8780fc325dd43c18f7140d03d0f9338114)
    printf 'ERP 已在本次源码版本，当前提交为 %s。\n' "$base"
    exit 0
    ;;
  *)
    fail "生产版本 $base 与已验证基线不同，部署已停止。"
    ;;
esac

changes=$(git -C "$app" status --porcelain --untracked-files=no)
[[ -z "$changes" ]] || fail '服务器有未提交的已跟踪文件变更，部署已停止。'
work=$(mktemp -d /tmp/dongbo-feishu-actor-names.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
repo="$work/source"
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
[[ "$tree" == "$expected" ]] || fail '补丁结果与已测试源码不符，部署已停止。'

target=$(git -C "$repo" -c user.name='ERP Release' -c user.email='erp-release@localhost' \
  commit-tree "$tree" -p "$base" -m 'Show verified Feishu completion operators and resolve member names')
git -C "$repo" update-ref "$release_branch" "$target"
git -C "$repo" bundle create "$bundle" "$release_branch" "^$base"
git -C "$repo" show "$target:deploy/jacstar-wms-release.sh" > "$release"
DONGBO_RELEASE_BRANCH="$release_branch" DONGBO_RELEASE_BUNDLE="$bundle" bash "$release" "${mode[@]}" "$target"
