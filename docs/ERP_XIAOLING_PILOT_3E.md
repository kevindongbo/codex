# 东铂小灵 · 3E 测试站部署和现场验收

> 当前选择的是[已有 Nginx 的 ECS 同机试点](ERP_XIAOLING_ECS_3E.md)。请按该操作单执行，不要在正式服务器上用下述独立主机包占用 80、443。下文的团队题单和真机验收标准仍适用。

**2026-12-26，独立试点包已通过隔离演练。实际站点、两台真机和团队签收待测。** 现场记录保存在内部。请勿把真实站点、账号、客户资料、配置、备份或凭据放进公开仓库。

## 确认试用范围

负责人先确认测试域名和服务器、主账号、1–2 名试用成员、两个获准的相近规格、资料、复核人和时段。首轮只生成指令，不向模型或达人发送内容。没有指定测试站时，停在本地演练。

本包用于空白测试环境，沿用 ERP 的 Django、PostgreSQL、Caddy、登录及四套 Skill。页面显示试点标记和短版本号。试点后端放行登录、团队页面初始化所需的查询和小灵接口，拦截 ERP 管理、集成和业务写入请求。小灵仍需按角色授权。正式 ERP 不启用此配置。

- 在没有生产数据、凭据或存储挂载的专用主机上运行。核对 DNS、证书签发与续期、端口、来源限制和网络隔离，仅向获准参与者开放。绑定地址本身不限制访问来源。包内默认由 Caddy 终止 TLS，使用其他反向代理时先确认转发链路。
- 使用专用测试账号。包内不接真实邮箱和第三方服务。若试点要求额外身份验证，先按组织要求验证外层访问控制，保留原有站点的认证策略。
- 用 `PILOT-A`、`PILOT-B` 代表两个规格。只导入获准的脱敏资料。角色使用者能看到该角色命中的内容。预检勾选不会生成 SKU 访问名单。

## 1 · 核对发布包

候选版本为 [e2c0d52](https://github.com/kevindongbo/codex/commit/e2c0d52c24d14006276d07ee95910af0c76cb9bc)，交接文档另有提交。请在此提交的独立检出目录打包。需要 Python 3.12、PyYAML 6 和 Git。

```sh
git rev-parse HEAD
python scripts/prepare_xiaoling_pilot.py
python scripts/prepare_xiaoling_pilot.py --output xiaoling-pilot-e2c0d52.tgz
sha256sum xiaoling-pilot-e2c0d52.tgz
```

本次构建共 110 份文件，压缩包 SHA256 为 `3a669674968d169b1f257f1de2dc970101a2e47cc9a085d652424e83b9c2773a`。传输前后核对摘要。工具版本变化可能影响压缩字节，摘要不一致先查清来源。在测试主机的新目录解包，运行 `sha256sum -c SHA256SUMS` 并核对 `backend/xiaoling-pilot.rev` 完整提交。

[打包脚本](../scripts/prepare_xiaoling_pilot.py)只读 Git HEAD，忽略未提交内容，拒绝覆盖已有文件。它带上后端和迁移、前端、站点检查脚本和四份模拟 CSV，用空列表替换监控目标，从原有 Compose 生成试点专用 `compose.yaml`。包中没有数据库、用户媒体、实际服务配置或 Docker 镜像。构建、镜像拉取与运行情况需在目标主机验证。

## 2 · 部署前检查

使用干净的部署会话，确认 Docker 指向批准的测试主机。由服务器已有的安全配置渠道提供以下变量，不在项目内落地。以下为 Linux 示例，使用 `--env-file /dev/null` 避免默认读取工作目录配置。

| 变量 | 要求 |
| --- | --- |
| `XL_PILOT_HOST` | 单个小写测试域名，不加协议、路径、端口或通配符 |
| `XL_PILOT_BIND_IP` | 专用的本机 IPv4 地址，避免绑定所有网卡。核对 TCP 80、443 和 UDP 443 无冲突 |
| `XL_PILOT_DJANGO_SECRET` | 满足 Django 部署要求的独立测试配置，由服务器注入 |
| `XL_PILOT_DB_PASSWORD` | 仅用于测试库，由服务器注入，不复用生产值 |
| `XL_PILOT_HSTS_SECONDS` | 初次核对证书可用 `0`，确认可持续使用 HTTPS 并经批准后改为 `300`，仅本主机 |

在解包目录执行。先检查同名项目及卷，若存在先核对归属和备份。数据库和 API 不发布主机端口，仅 Caddy 同时加入入口网络。不要打印展开的 Compose 配置。

```sh
pilot_compose() {
  docker compose --env-file /dev/null -p dongbo-xiaoling-pilot -f ./compose.yaml "$@"
}
pilot_compose config --quiet
pilot_compose ps -a
docker volume ls --filter label=com.docker.compose.project=dongbo-xiaoling-pilot
```

确认目标正确、无冲突后再单独启动数据库。包中禁用了原入口的自动迁移。

```sh
pilot_compose up -d --wait db
pilot_compose build api
pilot_compose run --rm --no-deps api python manage.py check
pilot_compose run --rm --no-deps api python manage.py migrate --plan
pilot_compose run --rm --no-deps api python manage.py check --deploy --fail-level WARNING
```

最后一条需单独评审。本机测试中 `0` 对应 W004，`300` 对应 W005 和 W021，均非零退出。后两项涉及子域和预加载。记录实际输出及负责人决定，出现未评审项时暂停。不为消除警告启用子域和预加载。修改策略后同步更新 API 与 Caddy 容器，复核实际响应。

## 3 · 初始化专用试点库

先核实备份和恢复路径。首次只面向空库，旧库升级不要重复创建账号或运行初始化。3E 没有新增表结构。确认计划后应用原有迁移，并在主账号首次网页登录**之前**建立独立演练资料。

```sh
pilot_compose run --rm --no-deps api python manage.py migrate --noinput
pilot_compose run --rm --no-deps api python manage.py migrate --check
pilot_compose run --rm --no-deps api python manage.py showmigrations erp xiaoling
pilot_compose run --rm --no-deps api python manage.py collectstatic --noinput
pilot_compose run --rm --no-deps api python manage.py createsuperuser
pilot_compose run --rm --no-deps api python manage.py bootstrap_xiaoling_pilot --members 1
pilot_compose run --rm --no-deps api python manage.py check_xiaoling_pilot --stage before
```

- 核对 ERP 到 `0024`，小灵到 `0009_run_assessment`。初始化仅接受一个已建主账号、没有组织的试点库。主账号登录会初始化组织。若已登录或已有数据，先查明原因，保留原库，不清库重试。
- 默认示例为一个只读测试身份。获准两名参与者时在首次初始化时改为 `--members 2`。生成的 `pilot-01`、`pilot-02` 是合成代号，未设置可用密码，也没有 Skill 权限。由负责人通过受控终端交互执行 `pilot_compose run --rm --no-deps api python manage.py changepassword pilot-01`，只启用已批准的测试身份。不要在参数、日志、聊天或 Git 中传递凭据。每人独立登录，同一人可在两台设备上复测。
- 主账号复核脱敏资料并授权后才进入试用。测试副本已有数据时先停止试用写入，按已批准的备份流程保存试点库、媒体与程序版本，并在另一独立空库验证恢复。不得复用生产备份。

## 4 · 核验实际站点

完成主机访问控制和上述评审后才能执行。先确认 API 健康，再启动前端。由网络可达的验收机在同一版本的解包目录用 Node 24 执行最后一条，地址取已核准的专用测试域名。

```sh
pilot_compose up -d --wait api
pilot_compose up -d --wait caddy
pilot_compose ps
pilot_compose exec -T api python manage.py migrate --check
node scripts/check-xiaoling-site.mjs "https://$XL_PILOT_HOST" --pilot
```

1. 核对实际服务、镜像、提交、时钟、证书域名、有效期、信任链和续期路径。两台设备都不能有证书警告。确认 API 和数据库端口没有单独暴露。核查入口传入的原始协议，避免 HTTPS 循环跳转。不可关闭证书验证。
2. [只读工具](../scripts/check-xiaoling-site.mjs)不登录、不跟随跳转，不发送业务数据。期望 HTTP 根路径永久跳回同主机 HTTPS。HTTPS 下逐一比对首页、运行配置、ERP 样式、6 项工作台资源、缓存限制、禁止嵌入、内容类型和 300 秒的主机级 HSTS。初始 `0` 不能通过最终验收。
3. 核对 `/api/health/` 服务与数据库状态、`X-Xiaoling-Pilot` 完整版本和 `X-Xiaoling-Mode` 指令标记。匿名访问 `/api/auth/me/` 和 `/api/xiaoling/skills/` 均须返回 401，响应禁止缓存。外层网关需让已获准的验收机直接检查应用响应。发生网关拦截时保留控制策略并登记未核验项。
4. 暂不使用新包的旧站只允许用原有无 `--pilot` 的只读检查，不得标记本版通过。站点检查无法证明真人使用、数据质量或交易安全。

## 5 · 两台设备和首轮人员

先用[四库演练题](ERP_XIAOLING_PILOT_3C.md)检查导入、撤回与重复，再按其中的 32 题和业务任务做人工复核。使用选定的两个近似 SKU，不给普通成员开放编辑或发布权限。新增未见问题时先写期望命中和应为空的对照，再做检索，保留误命中与遗漏。

| 步骤 | 分工与验收标准 | 现场结果 |
| --- | --- | --- |
| 版本 | 负责人确认服务器和包一致。两台设备分别填写设备类别、浏览器、时间及短版本，禁止用同机两个窗口代替两台真机 | 待测 |
| 授权 | 主账号逐个启用四个角色、发布审核过的资料，只授予试用成员「使用」。未授权成员看不到受限内容 | 待测 |
| 同一成员 | 设备甲生成 A 的指令。乙独立登录同一成员，从个人历史读到相同引用。B 不应命中 A 的专属资料 | 待测 |
| 评分 | 乙先修改但不提交，甲保存另一评分。乙切回时保留输入、提示冲突，重载得到甲的结果，汇总只计一次 | 待测 |
| 切号 | 甲退出再登录另一未授权试用账号，输入、预览、历史和知识不残留。只有一个获准账号时另记此项待测 | 待测 |
| 失效 | 主账号撤回已引用资料。乙恢复焦点后重新检查，旧结果失效，新指令不再引入。主账号撤权后两个会话都不能读取旧记录 | 待测 |
| 结束 | 核对生成数、成员评分、零模型调用和业务单据，撤回临时资料、收回授权、退出两端并关闭访问。记录复核人和复测日期 | 待复核 |

在暂停其他操作时执行[只读核对](../backend/apps/erp/management/commands/check_xiaoling_pilot.py)，输出版本、时间和汇总，异常返回非零。`before` 只用于全新基线。已有发布资料且已授权时用 `during`，资料停用或撤回并收回授权后才用 `after`。

```sh
pilot_compose exec -T api python manage.py check_xiaoling_pilot --stage during
pilot_compose exec -T api python manage.py check_xiaoling_pilot --stage after
```

`failures` 应为空。只读检查覆盖默认账号和规格范围、当前授权和知识状态、模型配置与调用、采购、收货、库存流水、调拨、销售、发货和退货等八类表的记录数。总生成数含软删除，参与人数和评分仅统计可见的成员记录。检查不采集设备标识，也不会确认身份、自动授权、清理数据或批准上线。零次参与的空环境也可能满足收尾条件。人工记录每个角色的题数、引用匹配、遗漏、串用、无依据陈述、耗时、采用情况和待修问题。模型回答质量与实际账单在本轮记为未测。

## 6 · 暂停和回退

出现越权、错误引用失效资料、站点混版、模型请求、业务写入或意外外发，立即停止扩大范围。需要紧急阻断时先从外层关闭入口或执行 `pilot_compose stop caddy`。在受控通道保留脱敏证据、核对备份，收回临时权限。正常收尾先执行 `after`，然后执行 `pilot_compose stop`，确认外部入口关闭并依内部规则保管数据。不得删除存储卷。

3E 不需要反向迁移。首次试点无旧版本时保持停止。已有合格试点版本时，确认表结构兼容后从上一个已验证包同时恢复 API、试点限制及静态文件，重建对应版本并重新验收。需要恢复数据库时在另一套隔离环境恢复备份，核对迁移号、组织、授权及知识版本。不要以旧 ERP 通用包替换仍开放的试点站。HSTS 仍在缓存期时保持可用的 HTTPS 入口，由负责人按实际域名策略处理。

配置参考 [Compose 网络](https://docs.docker.com/reference/compose-file/networks/#internal)、[静默验证](https://docs.docker.com/reference/cli/docker/compose/config/)、[一次性命令](https://docs.docker.com/reference/cli/docker/compose/run/) 和 [Caddy 代理请求头](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#headers)。
