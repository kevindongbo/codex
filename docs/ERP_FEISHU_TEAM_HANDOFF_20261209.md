# 东铂 ERP 飞书团队交接与优化方案

更新于 2026-12-09（北京时间）。

**优先做两件事。** 第一，用双人会签实测飞书能否在第一人签署、整项尚未关闭时推送变更，并立即将个人完成时间保存到 ERP。第二，把任务列表查询和飞书取数拆开，页面直接读上次成功的数据，后台按授权分批同步。根据会签实测结果决定是否需要生成个人子任务。

## 当前进度

| 项目 | 已知状态 |
| --- | --- |
| 成员签署进度 | 发布记录 `377eba4` 已有负责人总数、已签、未签、状态未返回等明细 |
| 账号连接 | 发布记录 `04ffa45` 已执行 `0046_feishu_task_connection`，随后界面出现连接状态和任务数量 |
| 会签、考勤首版 | Workbench 历史发布记录 `460f11e` 显示 `0048_feishu_task_signing_evidence` 迁移、备份校验和发布检查通过 |
| 会签时间、北京时间修复 | 上次交接记录显示生产从 `460f11e` 切到 `fa3c3c8`。本轮核对了 GitHub 上的补丁及发布脚本，生产当前版本和业务样本待现场复核 |
| 自动个人子任务 | 首版补丁包含预览命令、写入开关和定时器，实际授权、启用日期和运行结果待核对 |
| 日期区间 | 已用仓库里的北京时间函数复算 11 月自然月和跨月边界，共 5 个用例通过。任务页面的实际筛选和出勤图表仍需带数据验收 |

## 飞书接口与开源实现

| 场景 | 查到的能力及东铂用法 |
| --- | --- |
| 原生会签 | Task v2 详情的 `assignee_related[].completed_at` 表示个人会签时间，顶层 `completed_at` 表示整项完成时间。飞书的任务更新接口可以设置整项完成时间。用于考核的个人签署读取详情并保存证据。 [飞书任务详情](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/task-v2/task/get) · [飞书官方 Python SDK](https://github.com/larksuite/oapi-sdk-python/blob/v2_main/lark_oapi/api/task/v2/model/task_assignee.py) · [Task v2 更新接口](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/task-v2/task/patch) |
| 任务发现 | 个人负责列表、相关任务、共享清单是不同入口。逐页使用返回的 `page_token`，以 `has_more` 判断读完。清单给应用可阅读权限后，可用应用身份验证清单任务和详情。员工 OAuth 连接读取各自获权范围。 [飞书任务权限](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/task-v2/task/overview) · [分页规则](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/task-v2/overview) · [官方 CLI 相关任务实现](https://github.com/larksuite/cli/blob/main/shortcuts/task/task_get_related_tasks.go) |
| 任务变更事件 | 官方 CLI 和 SDK 均有 `task.task.update_user_access_v2`。已查到创建、删除和完成状态变更等类型，事件提供任务 GUID、变更类型和事件标识。用户和应用身份各按授权覆盖范围收取，个人会签仍需查任务详情。 [官方 CLI 事件说明](https://github.com/larksuite/cli/blob/main/skills/lark-event/references/lark-event-task.md) · [官方 SDK 事件结构](https://github.com/larksuite/oapi-sdk-python/blob/v2_main/lark_oapi/api/task/v2/model/p2_task_task_update_user_access_v2.py) · [飞书事件投递规则](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide/event-subscriptions) |
| 考勤日结果与统计 | 日卡用 `attendance/v1/user_tasks/query` 的工作日、排班、打卡结果和时间。月度用 `user_stats_datas/query` 对账，疑难样本按需查打卡流水。现有 DeepSeek Harness 考勤插件已经验证员工 ID 类型、授权人员名单和未来排班过滤。第三方考勤项目按员工分批读统计，可借鉴分批方式。ERP 对账使用查询接口和现有统计视图，日级结算沿用 ERP 出勤口径。 [飞书考勤入口](https://www.feishu.cn/content/909840720720) · [原考勤插件架构](https://github.com/kevindongbo/deekpseek-FSZY/blob/main/attendance-board/ARCHITECTURE.md) · [第三方考勤统计代码](https://github.com/V0N/https---github.com-V0N-FeishuMCP/blob/main/app/service/attendance_service.py) |
| 事件接入与重试 | 第三方 FeishuNetSdk 区分考勤任务状态与飞书待办任务事件。ERP 也应分别处理考勤和任务。采用有限次数、带抖动的退避，并在同一层控制限流。收到飞书 HTTP 回调时先持久化并按平台要求在 3 秒内应答，后台再取详情。 [FeishuNetSdk 事件目录](https://github.com/vicenteyu/FeishuNetSdk/blob/main/EventCallbackList.md) · [AWS 重试实践](https://docs.aws.amazon.com/wellarchitected/2023-10-03/framework/rel_mitigate_interaction_failure_limit_retries.html) · [飞书错误码](https://open.feishu.cn/document/server-docs/api-call-guide/generic-error-code) |

## 任务同步与账号连接

### 先让任务页稳定返回

1. 复现 `/api/feishu-team/tasks/` 的失败请求。记录 ERP 状态码、飞书错误码和 Log ID、同步阶段、耗时及快照年龄。具体区分应用鉴权、用户授权、列表分页、详情、Node 进程超时。现有桥接层在请求里等待 Node 完成，上游慢时有旧快照回退，仍应验收冷启动及多账号并发。
2. 复用 Django、PostgreSQL 和现有 systemd 后台任务方式。先让后台按组织、应用和数据源串行接管同步。同一来源已经有任务在跑时，合并刷新请求。页面直接读取已保存的快照，点「刷新」触发同步并展示进行中、部分成功、授权失效或整体成功。
3. 台账、共享清单和各账号分别记录最后成功时间与覆盖情况。某个账号失败时保留该来源上次成功的记录并标记数据时间。授权撤销、解除连接或权限收回时，立即按当前权限隔离其来源。保留同步状态供内部审计。对失败来源保留可重试批次，等所有页成功后推进该来源的同步位置。
4. 用同一任务 GUID 合并不同来源，按平台更新时间合并任务内容，签署证据独立更新。列表完整读取后才确认某来源缺失，以区分任务删除、权限变动和分页中断。读取超时、临时网络错误适用退避。权限错误 `1470403` 引导核对任务或清单协作者，月配额错误 `99991403` 显示配额告警。根据租户额度和来源数量配置轮询频率，优先回查正在会签的任务与最近变更。 [飞书自建应用配额](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/platform-notices)

### 实测创建到入表的耗时

- 账号入口在「飞书团队 → 账号连接」。任务和考勤页可沿用此入口的状态和跳转。成员连接自己的飞书账号，ERP 主账号查看本组织已连接账号及覆盖状态。团队任务优先放入已授权的共享清单。个人任务分别验证创建者、负责人、关注人三种身份，分别测详情能否读到和列表能否列出。
- 用户授权沿用已有回调。报 `20029` 时检查回调 URL 的协议、域名和路径。长期同步使用获授权的 `offline_access`，同一连接串行刷新并原子保存新凭据与有效期。对授权失效的账号显示需重新连接。 [飞书用户授权](https://open.feishu.cn/document/sso/web-application-end-user-consent/webapp-incremental-authorization-access-guide) · [刷新凭据规则](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3)
- 在测试清单用至少 30 次创建或变更测量，覆盖工作时段、手动刷新、后台自动同步和页面关闭时的同步。按同一任务记录飞书发生时间、事件到达或轮询首次读到、ERP 写入、界面可见四个时间点，汇总 P50、P95 和漏单数。若试点的事件覆盖和配额允许，可先以自动入表 P95 不超过 2 分钟为验收目标，手动刷新单独记录。当前实际时延以现场数据为准。「最近成功读取」显示 ERP 读到数据的时间，「台账最近更新」显示台账数据时间，两者均按北京时间标注。

## 会签、或签与子任务

飞书历史样本出现多人在整项关闭时得到相同的秒值。现有补丁优先保留此前核实的早签时间。多人同秒可以真实发生，应结合来源、完成轮次和是在哪个阶段读到记录判断。重新打开任务后按新一轮记录当前状态，保留上一轮作追溯。

| 场景 | 团队与个人统计 |
| --- | --- |
| 会签，个人时间有证据 | 每个成员独立判定，完成时间等于截止时刻计按时。整项完成时间单列 |
| 会签，已过截止且可确认仍未签 | 个人计逾期，明细沿用「逾期完成 · 仍未完成」。后台保留「逾期未签」状态，汇总时可区分实际已签和仍待签 |
| 会签，成员签署状态或时间不完整 | 显示「个人时间未返回」或「待核实」。将状态已知、时间未知和状态未知分别留档，工资核算只采用证据明确的结果 |
| 单人及多人或签 | 按整项第一个有效完成时间判定。有可核实的实际完成者时显示该人。或签截止前一人完成，负责人共享按时结果。截止前没有人完成时，负责人成员分别计个人逾期，团队合计一项 |
| 无截止或全天截止 | 无截止任务按现有规则以创建日归属日期范围。全天截止用北京时间当天结束的边界 |

1. **验证事件覆盖。** 在测试应用用已授权的用户身份和应用身份订阅。创建两人会签，甲先签、乙后签。记录甲签后有无事件、详情能否读到甲的个人时间，以及整项结束后该值能否保留。再测同秒双签、撤销完成、改负责人、删除、断线重连和重复推送。公开 CLI 源码给出了订阅和事件结构，东铂租户的实际覆盖以该组测试为准。
2. **保存独立证据。** 事件按组织、应用、事件 ID 去重，再按任务 GUID 拉详情。沿用 `0048` 的个人证据表，保存个人完成时间、证据来源、采集时间和完成轮次。重跑同一事件不会重复记账。完成时间使用详情或确有独立证据的子任务，采集时间只用于核对时效。同一轮中保留已验证的早签记录。事件缺失时，用后台轮询补读同一任务。
3. **按实测决定是否启用子任务。** 如果原生会签详情及事件补读仍不足以支持考核，先用小范围新任务试点。配置 `FEISHU_TASK_SIGNING_PILOT_FROM`，由主账号重新授权任务写入，运行 `manage.py sync_feishu_task_signing` 预览。每个主任务及负责人生成一项个人子任务，复用现有固定 `client_token` 与原记录查重，超时后先查已有子任务。负责人变更时保留已经签署的证据，重新核对当前应签名单。全部应签人员已核实完成才关闭主任务。需要退出试点时停用定时器并收回试点写入权限，保留已生成的任务和签署记录。 [飞书创建子任务](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/task-v2/task-subtask/create)

## 考勤、日期区间与工资数据

- 全部报表以 `Asia/Shanghai` 划分自然日和自然月，接口以 `[开始日 00:00, 结束日次日 00:00)` 等价边界筛选。任务当前按截止日归属，缺截止时间再按创建日。回归「上月」应显示 11 月 1 日到 30 日，考勤趋势使用同一日期序列并截至当日。未覆盖的日期显示「未返回」或「未结算」，保留日期位置。
- 把排班归属日、平台打卡结果和实际打卡时间分别展示。任务时间按毫秒解析，打卡时间按接口字段的秒单位转换。当日结束后结算迟到和缺卡，跨夜班次等归属班次完结再结算。授权人员名单以考勤数据范围为准，未返回的成员记录进入复核。
- 获批「补时长专用」按有效工时核算，工时与获批补时区间合并去重，再与最低日工时比较。恰好达到门槛计正常，低于门槛提示「工时不足」。日卡片沿用专用审批的展示规则，保留审批证据供核对。补卡、外出、跨夜和补时重叠用不同真实样本验证。
- 工资草案保留现有全勤字段，按已核实的考勤与任务结果填报。对有待核实的账号、个人签署或审批行标注原因，按原工资模板复核后再锁定该月数据。保留考核月份、取数截至时间和规则版本，便于补数后只复算受影响的人员。

## 美国站摄像头利润试算

- TikTok Shop US 官方类目表列出安防摄像头路径 `Phones & Electronics → Cameras & Photography → Security Cameras & Systems`，该二级类目当前基础佣金为 **6%**。按商品实际叶类目 ID 与店铺结算单锁定规则和生效日期。基础费率按销售市场及类目配置，美东或美西仓的差异放在物流和调拨费用。官方费基包含买家支付的运费，按结算字段核对商家折扣与优惠活动，避免重复扣减。 [官方类目映射](https://seller-us.tiktok.com/university/essay?default_language=en&knowledge_id=4308706540554036) · [官方费率与费基](https://seller-us.tiktok.com/university/essay?knowledge_id=5988482086864682)
- 计算拆成平台费用、迈阿密到分仓的调拨摊销和分仓到买家的尾程。新泽西、加州科尔顿各维护邮编覆盖、距离、重量段、运价与生效日期。自动选就近可履约仓，允许手动切换，旁边显示另一仓的测算结果。实际调拨单和美国尾程价表仍待提供，以有效运价校验选仓与利润。
- 切换国家后按市场加载货币、类目费率、计费基数和物流模式。测试同一 SKU 在美东和美西用相同平台费率、不同运费，并确认切回马来西亚后恢复该市场的计算方式。

## 接手验收

| 优先级 | 操作 | 通过条件 |
| --- | --- | --- |
| P0 | 双人会签，甲截止前签，乙截止后签。另测甲签时错过一次刷新 | 甲早签时间保留，乙逾期，整项完成时间独立。接口无法还原时给出待核实状态 |
| P0 | 分别模拟上游超时、权限撤销、其中一个账号失败、分页第二页失败 | 有缓存时页面能读取适用的数据并标明时间。明确未同步来源，重试后可恢复。权限收回后无法继续查阅该来源 |
| P0 | 在不同时区浏览器查上月，验证北京时间 11 月 30 日 23:59 和 12 月 1 日 00:00，分别测试无记录、跨月、自定义区间 | 任务归属、考勤趋势和卡片日期一致。跨夜班次和当前日按口径显示 |
| P1 | 或签、同秒双签、成员变更、重开，点三次刷新和回放重复事件 | 团队汇总与个人按各自规则计算。来源去重，旧轮次可追溯 |
| P1 | 获批补时恰好达标、差一分钟、与打卡重叠、跨夜和缺一张卡 | 正常、工时不足、待结算符合口径，同一分钟只计一次 |
| P1 | 使用已授权共享清单，以及只有个人有访问权限的任务 | ERP 主账号能查看已连接账号的同步结果，任务可见性符合各账号与清单授权 |

## 代码、发布与回滚

| 位置 | 用途 |
| --- | --- |
| `feishu-team.js`、`feishu-team-task.js`、`feishu-team-attendance.js` | 北京时间、日期选择、任务和出勤界面 |
| `backend/apps/erp/feishu_team.py`、`feishu_task_oauth.py` | Django 接口、账号授权和同步边界 |
| `backend/apps/erp/feishu_node/tasks.mjs`、`task_signing.mjs`、`attendance.mjs`、`report_dates.mjs` | 任务证据、子任务、考勤与自然日函数 |
| `0048_feishu_task_signing_evidence`、`sync_feishu_task_signing` | 签署证据迁移和试点命令 |

- 实现与发布材料保存在 `codex/implement-feishu-signing-attendance-20261208`。按固定提交核对补丁与脚本，避免把文档提交当作生产发布版本。 [首版补丁](https://github.com/kevindongbo/codex/blob/c83ae78dedf56ce26640860dfa992d7644136216/deploy/feishu-signing-attendance-20261208.patch) · [首版部署脚本](https://github.com/kevindongbo/codex/blob/7be39651ffa58c0b369ebeb31056a64e30cba7c2/deploy/deploy-feishu-signing-from-github-20261208.sh) · [会签时间修复补丁](https://github.com/kevindongbo/codex/blob/fc54577692613fa8ee16b811b78628525185c97f/deploy/feishu-signature-clock-20261209.patch) · [会签时间修复部署脚本](https://github.com/kevindongbo/codex/blob/218919d8a92e4dba5763576af8cdad624d523eae/deploy/deploy-feishu-signature-clock-20261209.sh)
- 历史开发记录中，首版通过 141 项 Node 测试、18 项 Django 测试、浏览器回归和迁移检查。最新时间补丁通过 141 项 Node 测试及页面回归。服务器下载脚本曾遇到网络问题，已有通过 `git fetch origin` 和 `git show` 获取固定提交内脚本的成功记录。
- 后续若增加事件收件或同步状态表，先新增可兼容旧版本的迁移，上线前备份并验证恢复。启用后分别记录应用版本、服务检查和业务验收。如需回滚，先核对现场发布版本和备份，再用发布日志中的 `Rollback` 命令回滚代码与服务，保留已采集的签署证据。事件和后台同步可以分别停用，避免回滚过程中重复生成个人子任务。
