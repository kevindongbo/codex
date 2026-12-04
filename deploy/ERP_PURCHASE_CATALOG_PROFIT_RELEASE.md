# 东铂 ERP 采购、商品与利润试算发布

这版将国内运单号放到采购 SKU 行，并在采购单保留国际合单号。商品可仅凭名称建档并启用。SKU 停用、恢复和满足条件时的删除只作用于选中项。商品列表的「测算」使用 ERP 中已保存的参数重新查询单个 SKU。本版使用现有数据库，无新增迁移和飞书依赖。

## 凭据

阿里云沿用 `dongbo-erp.service` 已配置的服务账户和 `EnvironmentFile`。检查程序读取同一组环境文件，由 systemd 加载。部署保留现有文件和 ERP 中已保存的集成配置。Django 签名密钥、数据库连接和 `INTEGRATION_ENCRYPTION_KEY` 须沿用当前值，才能继续使用原会话和解密已有集成凭据。DeepSeek、极风 WMS、邮件和其他第三方凭据继续由各自已配置的服务或 ERP 设置加载。需要补配时，由管理员在 ECS 原配置入口完成。GitHub 仓库只保存代码、配置名称和占位符。

## 手动检查与部署

在阿里云 ECS 的 Bash 中使用下面的命令。把 `REVIEWED_COMMIT_SHA` 换成交付时给出的完整 GitHub 提交号。命令先校验远端提交，再检查 Git 工作区、ERP 服务和 Nginx、数据库连接与迁移状态。执行到 `Preflight verified` 时，应用仍使用旧版本。

```bash
cd /opt/dongbo/app &&
branch=codex/release-erp-purchase-catalog-profit-20261203 &&
sha=REVIEWED_COMMIT_SHA &&
git fetch origin "$branch" &&
test "$(git rev-parse FETCH_HEAD)" = "$sha" &&
release=$(mktemp /tmp/dongbo-erp-release.XXXXXX) &&
git show "$sha:deploy/jacstar-wms-release.sh" > "$release" &&
sudo bash "$release" check "$sha"
```

预检通过后，在同一终端启动发布。脚本要求服务器当前为 `409ea7dc` 或本发布分支的后续兼容提交。脚本先验证 PostgreSQL 备份可读，再切换应用代码、重建静态文件、启动服务并从本机验证健康接口及页面文件。原先运行中的后台服务在网页验证通过后恢复。发布成功会打印 **Verified ERP release**、备份目录和回滚命令。

```bash
sudo bash "$release" "$sha"
```

业务验收覆盖同一国内单号下的多个 SKU、国际单号已存在时补填国内单号、仅凭名称建档、单 SKU 停用及恢复、从已保存参数重新测算。生产 SKU 若仍缺结果，请以该 SKU 最新接口返回的店铺及缺失项为准。

## 回滚

部署中途失败时脚本尝试恢复原提交。部署完成后，可用发布输出中的 `Rollback` 命令手动回滚。对应备份目录中的 `rollback.sh` 由 ECS 管理员通过 `sudo` 执行，并校验当前提交与该次发布记录相符。代码回退、页面重建和健康验证完成后，数据库继续保留发布前后产生的业务记录。

```bash
sudo bash /opt/dongbo/backups/jacstar-wms-实际后缀/rollback.sh rollback /opt/dongbo/backups/jacstar-wms-实际后缀
```
