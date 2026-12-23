# 东铂小灵开发交接

**2026-12-24 已完成阶段 0 的工程核对、阶段 1A 后端和 1B 页面联调。下次从阶段 2A 开始。**

开发分支为 `codex/xiaoling-phase1-20261224`。基线是 [规划合并提交 e5c7485](https://github.com/kevindongbo/codex/commit/e5c748512da5807d6aa6644df2f6a15d9010d05a)。参见[整体规划第 9 节](ERP_XIAOLING_INTEGRATION_PLAN_20261224.md#9-分阶段实施与验收)。本轮只在独立分支和测试数据库开发，未合并功能代码、未部署、未连接生产数据库。

| 检查点 | 交付内容 |
| --- | --- |
| `89d051c` | 确认主线、ERP 迁移 0024、构建入口和开发分支 |
| [阶段 1A · f44fc44](https://github.com/kevindongbo/codex/commit/f44fc446841558227e010cf87f6e47d44d9d579d) | Django 独立应用、权限、知识版本、指令、引用、个人历史及迁移 |
| [阶段 1B · 0894247](https://github.com/kevindongbo/codex/commit/0894247b37d74da6c93a16ea1cf522124d9007ab) | 团队版工作台和商品入口、静态文件映射、浏览器联调测试 |

## 在哪里继续

1. 先按项目规则读记忆索引和 ERP 主题。核对 `git status -sb`、`git branch --show-current`、`git log -5 --oneline`。查看远端本分支的最新交接和提交。如本地有改动，先核对并保留，不能直接重置。新环境可按分支名检出独立副本。
2. 在分支根目录复跑下文测试。若后续已有新提交，以实际代码、测试和更新后的交接为准，避免重复迁移或重复导入。
3. **下一项为阶段 2A，先让另外三个专业角色在指令模式独立运行。** 将 `serializers.py` 的内置角色定义、`RunInput` 的任务校验与 `views.py` 的 `describe` 统一为同一份映射。保留现有 `copywriting / product_title`、自定义智能体和已发布资料。用主账号显式启用新角色，每个角色建立自己的 Skill、空库和授权。
4. 按规划第 2 节和任务结构补充 `short-video / script`、`creator-ops / creator_reply`、`video-prompt / shot_prompts` 的输入、模板及页面。用四个同词不同标记验证隔离，覆盖 T01、T11 的指令部分，以及 T12 的缺失条件。完成后更新本文并单独提交。
5. 后续阶段 2B 再接模型配置、预算、调用记录与故障回退。阶段 2C 处理指令版本及交接预览，补足对应验收项。阶段 3 才安排实际团队试点。每次中断前记录最后通过的用例和未完成项。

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

- Django 系统检查通过，迁移无遗漏。ERP 全套 97 项通过，含小灵 6 项。原 ERP 有两项集成测试依赖加密配置，本次仅在测试进程内临时生成并使用，未持久化。
- 前端 42 项通过。浏览器测试另需 Playwright 和 Chromium，可用 `XL_BROWSER` 指定本机 Edge 等兼容浏览器，用 `XL_PYTHON` 指定 Python。测试接入构建产物和 Django 内存数据库，用模拟登录身份和测试商品，不依赖线上服务。
- 通过 T02、T03、T05、T09 的首期场景，另测了修改冲突、错误 SKU、请求去重、授权撤销、桌面和手机宽度、切换账号及个人历史。现阶段直接查库，无异步索引。未验证生产登录、多台真实设备、PostgreSQL 并发、外部模型和文件导入。尚未迁入原小灵资料，未做运营方样本确认。

## 迁移和回退

`xiaoling.0001_workspace` 依赖 `erp.0024_alphashopconfig_analysis_provider`，使用独立表。已在空白测试库完成正向、回退、再次正向验证。

1. 变更前备份目标数据库，核对恢复能力和 `python backend/manage.py migrate --plan`。只在确认过的目标执行 `python backend/manage.py migrate xiaoling`，再用 `python backend/manage.py showmigrations xiaoling` 和工作台路径验证。
2. 有真实资料时优先停用角色并回退到兼容代码，保留表。不要使用旧的补货部署脚本单独发布此模块。
3. 反向迁移会移除小灵表。先检查 `python backend/manage.py migrate xiaoling zero --plan` 和依赖范围。仅在确认可以清空的隔离测试库执行 `python backend/manage.py migrate xiaoling zero`，再迁移并复测。
