# 东铂小灵开发交接

本文件跟随开发分支 `codex/xiaoling-phase1-20261224`。以 GitHub 上本分支最新提交为准。原始基线为 `e5c748512da5807d6aa6644df2f6a15d9010d05a`，见[整体规划](ERP_XIAOLING_INTEGRATION_PLAN_20261224.md)。本阶段不合并、不发布、不迁移线上数据库。

## 进度和下次入口

阶段 0 已核对主线和原 ERP 迁移 0024。阶段 1A 已接入独立 Django 应用 `apps.erp.xiaoling` 和 `/api/xiaoling/`。主账号在团队版显式创建 `copywriting` 后才启用，使用权限按成员与 Skill 单独分配。已实现独立库、草稿与发布、撤回与恢复、版本冲突、SKU 校验、指令生成与引用、个人历史和内部采用。指令模式不调用模型。仅用隔离副本和测试库。

下一步做阶段 1B。把现有商品行的 `apiProductId` 与 `skuId` 接入标题文案，增加工作台、知识管理、授权和个人历史页面。参考 `backend/apps/erp/xiaoling/tests.py` 的请求，前端走 TeamGateway.request。接口路径中的 Skill 标识使用 code。写完同步更新静态资源映射和测试。

## 测试与回退

- 本地测试环境使用开发配置与隔离 SQLite。运行 `python backend/manage.py check`、`python backend/manage.py makemigrations --check --dry-run`、`python backend/manage.py test apps.erp.xiaoling`。此前原项目测试在缺集成加密配置时有两项失败，使用仅在测试进程中生成的临时配置后原有 91 项通过。
- 先备份再用 `python backend/manage.py migrate --plan` 检查依赖，`python backend/manage.py migrate xiaoling` 只在确认过的环境执行。独立迁移 `xiaoling.0001_workspace` 已在空白测试库完成正向、反向、再次正向验证。已使用时优先停用入口并回退代码，保留表。反迁移会删除小灵表，须先备份验证并核对后续依赖，先运行 `python backend/manage.py migrate xiaoling zero --plan`，仅在确认可清除的测试库执行 `python backend/manage.py migrate xiaoling zero`。
- 前端基线通过 `node scripts/build-site.mjs` 和 `node --test tests/*.test.mjs` 共 41 项。

## 断点恢复

1. 阅读项目记忆索引和 ERP 主题，再检查本分支、工作树、最近提交和本文。若有未提交代码先核对差异，保留本地进度，不能用重置覆盖。工作区中同名开发目录可能是单独克隆。
2. 对照规划第 9 节，先复跑当前阶段测试，逐项记录通过、失败、未执行三种状态。只在前一项已经验证后继续，避免重复创建迁移或重复导入知识。
3. 本轮目标为阶段 0 和 1。额度刷新后按现有进度续做，阶段 2 接入短视频脚本、达人运营和视频提示词、获准模型、用量控制与交接。阶段 3 才涉及团队试点。不能根据默认分支推断生产版本。
