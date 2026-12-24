# 东铂小灵开发交接

**2026-12-24 阶段 2A 已完成，四个专业智能体可在指令模式分别运行。下次从阶段 2B 的模型接入与用量控制开始。**

开发分支为 `codex/xiaoling-phase1-20261224`。基线是 [规划合并提交 e5c7485](https://github.com/kevindongbo/codex/commit/e5c748512da5807d6aa6644df2f6a15d9010d05a)。参见[整体规划第 9 节](ERP_XIAOLING_INTEGRATION_PLAN_20261224.md#9-分阶段实施与验收)。本轮只在独立分支和测试数据库开发，未合并功能代码、未部署、未连接生产数据库。

| 检查点 | 交付内容 |
| --- | --- |
| `89d051c` | 确认主线、ERP 迁移 0024、构建入口和开发分支 |
| [阶段 1A · f44fc44](https://github.com/kevindongbo/codex/commit/f44fc446841558227e010cf87f6e47d44d9d579d) | Django 独立应用、权限、知识版本、指令、引用、个人历史及迁移 |
| [阶段 1B · 0894247](https://github.com/kevindongbo/codex/commit/0894247b37d74da6c93a16ea1cf522124d9007ab) | 团队版工作台和商品入口、静态文件映射、浏览器联调测试 |
| [阶段 2A 后端 · 77a88a7](https://github.com/kevindongbo/codex/commit/77a88a7c90afdadc4695e483df535d1bcce62f19) | 专业任务定义、分镜时间校验、合作条件和知识有效期 |
| [阶段 2A 页面与联调 · 5b03fb4](https://github.com/kevindongbo/codex/commit/5b03fb4cb46b7c1433f83eb764200118611c69f8) | 独立启用、参数表单、预览、历史恢复及四角色回归 |

## 下次从阶段 2B 继续

1. 先按项目规则读记忆索引和 ERP 主题。核对 `git status -sb`、`git branch --show-current`、`git log -5 --oneline`，查看远端开发分支的最新交接和提交。保留未提交的变动，新环境可按分支名检出独立副本。主分支尚无此功能，不能只检出主分支接续。
2. 在分支根目录复跑下文测试。阶段 2A 已具备四个专业角色，不需要重新创建角色、迁移或导入资料。已有库和成员授权要保留。
3. **阶段 2B 的第一项任务**是对照规划第 4、8、9 节，核对当前版本的 `AIProviderConfig`、`AIInvocationLog` 和旧的 `invoke_ai`。先写模拟调用测试，再为小灵增加独立的 Responses 适配器、每个 Skill 的配置与预算、调用记录和异常处理。保留旧业务调用路径和零模型调用的指令模式。
4. 重点复测 T08、T11 和 T14。验证模型请求只含获准字段和本库有效资料，超时或拒绝时不自动重发，重试前复核授权与知识版本。对话模式面向使用者展示发送范围与用量。真实服务联调使用获准的测试配置和脱敏样例。
5. 阶段 2C 再做 Skill 指令版本、跨角色交接预览与源版本校验。阶段 3 做实际团队试点。每一项完成后更新本文并提交，记录已通过用例、未验证项和下一步。

## 阶段 2A 操作与验收

团队版首次进入「小灵工作台」可选择任一内置智能体。已启用过标题文案的主账号可点「启用更多智能体」，也可在「智能体管理」逐个启用。每次创建一个新的 Skill 和空库，默认只有主账号可见。停用与重新启用保留原库。成员需单独授权。切换角色只保留当前选中的商品规格，清除上一角色的材料、选项和结果。

| 工作任务 | 操作样例 | 指令模式检查 |
| --- | --- | --- |
| 标题文案 `copywriting / product_title` | 选中本店 SKU 或填写商品卖点 | 准备三条不同角度的马来语标题指令，兼容阶段 1 的个人记录和请求编号 |
| 短视频脚本 `short-video / script` | 帆布包、15 秒、早高峰车站、自然马来语口播、无字幕 | 附上连续的 0–3、3–12、12–15 秒节奏建议，可继续细分，要求逐镜列出动作与拍摄检查项 |
| 达人运营 `creator-ops / creator_reply` | 选「回复理解」，填写 Nak，佣金留空，填入已过期的样品条件 | 提示有意愿，待核实佣金及样品政策，给出不承诺寄样的马来语参考回复。不会发送消息或发样 |
| 视频提示词 `video-prompt / shot_prompts` | 逐行填入下方分镜，设为 15 秒、9:16、无字幕、马来语口播，仅重做镜号 2 | 保留原时码、人物及产品约束。校验时间连续、总时长、重复镜号和指定镜号。缺少素材时提示补充 |

```text
01 | 0-3 | 女主在玄关拿起帆布包
02 | 3-15 | 镜头跟随她转身出门
```

- 此阶段只生成可复制指令和校验提示。表单里的目标工具仅用于说明格式。没有生成图片或视频，没有自动跨库传递脚本，也没有调用模型。
- 达人沟通提供筛选、首次邀约、回复理解、寄样跟进和发布跟进五种阶段。佣金或样品条件留空时标记待核实。已填写的条件未注明截止日期时视为本次有效，使用者需自行确认。知识模板中的数字不作为核准报价。口头描述中的有效期不会被自动识别，请把截止日填入日期栏。
- 知识条目可选填有效期，按马来西亚日期计至截止日当天。过期条目仍可在库中维护，检索时排除。历史指令引用过期资料或已过期的原合作条件时，详情、复制和采用均重新校验。系统无法撤回已经复制到外部的内容。
- 达人输入和知识条目会处理常见的电话、邮箱、账号和链接格式。不能保证识别所有个人信息，录入前仍需人工移除姓名、住址及其他隐私信息。

## 阶段 1 使用路径

- 使用团队版和已迁移的测试后端。主账号进入「小灵工作台」，点「启用标题文案」。本地静态模式、未授权成员看不到入口。
- 打开「知识库」，添加一条通用知识或限定到某个有效 SKU，保存草稿或直接发布。修改后只存草稿会保留旧发布版。可撤回、删除、恢复为草稿，恢复后须重新发布。
- 在商品中心选择启用的本店 SKU，点击「小灵写文案」。也可以直接在工作台填写材料。生成后可核对引用、复制指令、标记采用或从个人历史重试。删除或替换已引用知识后，旧记录隐藏失效指令，重新生成只查当前有效版本。
- 「智能体管理」支持主账号新建自定义智能体、启停，以及分别授予使用、维护草稿、发布与撤回权限。使用者能看到指令中命中的参考内容，授权前需确认这部分内容可以共享。
- 目前仅组装面向马来西亚市场的可复制指令。没有模型请求、对外发送或采购库存写入。删除知识是移入回收站，修订记录保留。对已复制到系统外的指令无法追溯撤回。

## 代码与接口

- 前端入口为 `index.html`、`app.js`、`xiaoling.js` 和 `xiaoling.css`，通过 `TeamGateway.request` 复用登录与组织。构建映射在 `scripts/build-site.mjs` 与 `docker-compose.yml`，团队站点需同步提供两个小灵静态文件和现有品牌图标。
- 后端为 `backend/apps/erp/xiaoling/`，在 `backend/config/settings.py` 和 `backend/apps/erp/urls.py` 注册。接口前缀为 `/api/xiaoling/`，见 [路由](../backend/apps/erp/xiaoling/urls.py) 和 [请求样例](../backend/apps/erp/xiaoling/tests.py)。
- `skills/` 创建和列出智能体，`skills/<code>/grants/` 管理授权，`skills/<code>/items/` 管理知识。条目写入使用版本号，`runs/` 使用请求编号去重。历史仅当前成员可见。检索只查当前库的发布版本，优先匹配 SKU，最多取五条。

- 新增 `tasks.py` 统一内置角色、任务名称、参数和表单定义。`briefs.py` 按任务检查与组合材料。`GET skills/` 的 `available` 只向主账号返回尚未创建的角色，`option_fields` 定义该角色的表单。主账号通过 `POST skills/` 提交内置 `code` 即可启用。
- `POST runs/` 保留 `skill`、`task`、`input`、`mode=prompt` 和 `request_id`。新增 `options` 对象按角色校验，不允许跨角色传参。个人历史详情会还原原选项，返回 `missing_fields`、`warnings` 和 `citations`。知识修订的 `valid_until` 取 `YYYY-MM-DD` 或 `null`，旧客户端编辑时省略该字段会保留原到期日。

## 已验证与复测

在仓库根目录使用开发配置及隔离 SQLite，安装项目所需 Python 依赖和 Node。不要加载生产环境配置。

```sh
python backend/manage.py check
python backend/manage.py makemigrations --check --dry-run
python backend/manage.py test apps.erp.xiaoling --noinput
python backend/manage.py test apps.erp --noinput
node --check app.js
node --check xiaoling.js
node scripts/build-site.mjs
node --test tests/*.test.mjs
node tests/xiaoling.browser.mjs
```

- 在隔离环境用 Python 3.12、Django 5.2 和 Node 24 复测。Django 系统检查通过，无待生成迁移。ERP 107 项测试通过，含小灵 16 项。两项旧集成测试依赖加密配置，验证时仅在测试进程内临时生成，未持久化。
- 前端 42 项通过。浏览器测试另需 Playwright 和 Chromium，可用 `XL_BROWSER` 指定本机 Edge 等兼容浏览器，用 `XL_PYTHON` 指定 Python。测试接入构建产物和 Django 内存数据库，以模拟登录身份和测试商品覆盖桌面和手机宽度。复制测试使用浏览器内的模拟剪贴板。错误时码的负面用例预期 HTTP 400。
- 已回归 T02、T03、T05、T09 的首期场景和旧标题记录，验证 T01、T11 的指令部分、T12 的缺佣金与过期样品、T13 的手填时码及单镜重做约束。四个库用相同关键词和不同测试标记确认隔离。跨账号、停用、角色单独授权、条目失效和历史重试均有测试。
- 未验证真实模型质量、计费、指令版本回退、跨角色自动交接、生产登录、多台真实设备、PostgreSQL 并发和文件导入。尚未迁入原小灵资料。浏览器联调与线上部署分开验收。

## 迁移和回退

`xiaoling.0001_workspace` 依赖 `erp.0024_alphashopconfig_analysis_provider`。本轮新增 `xiaoling.0002_knowledge_validity`，只给知识修订增加可空日期 `valid_until`，旧修订保留原内容且默认无截止日。未批量创建角色、回填资料或更改 ERP 业务表。

1. 在隔离 SQLite 的 0001 版本先建立原标题 Skill 和已发布资料，再依次应用 0002、回退到 0001、重新应用 0002。三步均检查原 Skill、发布指针与正文，结果通过。回退删除有效期列，重新迁移不会恢复原截止日期。
2. 如后续部署，先备份目标数据并验证恢复能力，查看 `python backend/manage.py migrate --plan`。在确认过的目标执行 `python backend/manage.py migrate xiaoling`，运行 `python backend/manage.py showmigrations xiaoling`，确认两个迁移均已应用，再同步发布匹配的前端及后端。旧的补货脚本不包含完整的小灵文件。
3. 正常回退优先停用受影响角色，保留数据表与迁移。旧代码不会检查有效期，不能重新开放已有时限规则的知识库。需回退到本轮前版本时，参考 [426915d](https://github.com/kevindongbo/codex/commit/426915d72968ddf502385bcb8261c36a550ce54d) 并冻结新增角色和相关入口，核对有时限的资料。
4. 如需验证反向迁移，先执行 `python backend/manage.py migrate xiaoling 0001 --plan`，确认数据已备份和依赖范围。仅在可丢弃日期的隔离测试库执行 `python backend/manage.py migrate xiaoling 0001`。回退到 `zero` 会删除全部小灵表，本轮无需执行。
