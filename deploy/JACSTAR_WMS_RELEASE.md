# 极风 WMS 库存接入的阿里云发布说明

适用于当前东铂 ERP 的 Linux、PostgreSQL、systemd 和 Nginx 部署。仓库中的历史上线脚本将应用目录写为 `/opt/dongbo/app`，Python 写为 `/opt/dongbo/venv/bin/python`。正式执行前核对服务、域名和数据库。不同环境可以通过 `DONGBO_APP_DIR`、`DONGBO_PYTHON`、`DONGBO_SERVICE`、`DONGBO_DOMAIN`、`DONGBO_BACKUP_DIR` 和 `DONGBO_DB_NAME` 传入实际值。

脚本要求现有部署包含审计基线 `9abce183`，且能向前升级到本分支。它只执行库存新增表的迁移 `0041_wms_inventory`。如果服务器版本较旧、已有分歧或尚有其他迁移待执行，先核对版本历史和实际迁移状态，再制订升级路径。

## 1. 配置凭证

在服务器通过本机编辑器创建或维护 `/etc/dongbo/jfwms.env`，文件归 root 所有，权限 `0600`。敏感值由管理员填入服务器，保留 ERP 已在使用的 `INTEGRATION_ENCRYPTION_KEY`。若现有环境没有该变量，使用 Fernet 生成独立密钥并保存在服务器的受控配置。

```dotenv
JFWMS_BASE_URL=https://供应商正式请求域名
JFWMS_DOMAIN=授权参数指定的域名
JFWMS_CLIENT_ID=替换为实际应用ID
JFWMS_CLIENT_SECRET=替换为实际应用密钥
JFWMS_SYNC_INTERVAL_MINUTES=15
```

## 2. 执行发布

在阿里云服务器以管理员账户操作。先从实施分支取得发布脚本和完整提交 SHA，预留短暂停机窗口。脚本会检查版本、创建并检查数据库备份、更新代码、迁移、恢复已有服务并校验 Nginx 返回的静态资源。

```bash
cd /opt/dongbo/app
branch=codex/implement-jacstar-wms-inventory-20261201
git fetch origin "$branch"
sha=$(git rev-parse FETCH_HEAD)
release=$(mktemp /tmp/dongbo-wms-release.XXXXXX)
git show "$sha:deploy/jacstar-wms-release.sh" > "$release"
sudo bash "$release" "$sha"
```

保留输出中的备份目录。数据库迁移是新增结构，代码回退保留这些表和快照历史。生产数据库连接须为服务器上的 PostgreSQL，本脚本使用本机 `postgres` 账号执行迁移并授予应用角色所需的表权限。

## 3. 授权与验收

1. 在 ERP 切换到要映射的马来仓，打开「库存管理 → 极风 WMS 库存 → 连接与映射设置」。
2. 在极风 OMS 新取一次性口令，在 ERP 填写 OMS 邮箱和口令完成授权。读取授权仓库，选择 `JACSTAR` 并绑定当前 ERP 仓库。
3. 点击「同步库存」。后台约每分钟处理排队任务。已绑定仓库默认每 15 分钟刷新，最近成功时间和失败原因在库存页显示。
4. 搜索 `AI-BAG-JALUR-08`，用同一时间的极风仓库库存核对总量、可用、锁定和不良品。ERP 账面量继续在同一表中显示。对有空格或格式不同的编码，在映射设置中输入双方原始 SKU。
5. 如同步失败，查看服务日志中的批次和错误码。上线验收应记录提交、备份、服务状态、健康检查、真实 SKU 核对和一次失败恢复验证。

```bash
sudo systemctl status dongbo-erp.service dongbo-wms-inventory.timer
sudo journalctl -u dongbo-wms-inventory.service -n 80 --no-pager
```

## 4. 暂停或回滚

仅暂停同步时停止定时器与执行中的任务。继续同步时启用定时器即可。

```bash
sudo systemctl disable --now dongbo-wms-inventory.timer
sudo systemctl stop dongbo-wms-inventory.service
```

回退整次发布时，使用步骤 2 的短期脚本副本，以及脚本实际输出的对应备份目录。

```bash
sudo bash "$release" rollback /opt/dongbo/backups/jacstar-wms-实际后缀
```

脚本会校验当前与备份记录的提交一致，停用同步、切回旧版、重建静态资源并验证健康。库存快照表保留。首版只做库存同步和对账，因此无需冲回任何 ERP 库存流水。
