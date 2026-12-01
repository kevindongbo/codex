# 极风 WMS（JACSTAR）库存接入东铂 ERP

日期：2026-12-01（北京时间）

| 项目 | 内容 |
| --- | --- |
| 仓库 | `kevindongbo/codex` |
| 需求分支 | `codex/requirements-jacstar-wms-inventory-20261201` |
| 审计基线 | `9abce183`，来自 `origin/codex/implement-account-us-mx-camera-20261027` |
| 状态 | 需求初版，供确认和实施。已用真实 WMS API 验证样本，ERP 接入与部署待实施 |

- [开发需求、验收和部署交付要求](01_REQUIREMENTS.md)
- [后续开发交接](02_CODEX_PROMPT.md)

目标是让东铂 ERP 的库存列表能持续看到 JACSTAR 仓库的真实库存，按仓库与 SKU 对账。首次授权后由服务端续期。文档建议先上线外部库存和差异展示，并把差异入账设为可独立启用的功能。入账前需要明确实际库存口径、库存主系统和业务单据交接方式。

截至编写时，GitHub 默认分支 `main` 指向 `3353edaa`。它和审计基线有版本差异。实施前重新拉取远端并核对阿里云实际部署提交，用工单或交付记录注明发布基线。
