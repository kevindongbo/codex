# 飞书团队部署与回滚

本版从 ERP `c82daec` 接续。顶部的「飞书团队」下有「任务统计」与「考勤统计」，以任务统计为默认页。已有登录和团队成员权限负责访问控制。普通成员可看同团队明细。考勤报表导入和导出沿用 ERP 的「数据导入与导出」权限。考勤发布只开放给主账号和获单独授权的成员。现有选品数据和接口随原有页面保留，可通过原链接或回滚访问。

## 发布前配置

飞书配置优先取 systemd 加载的专用凭据，并兼容 `dongbo-erp.service` 已有的环境变量。使用下面的 `feishu` 模式时，脚本会复用已配置的值，在 ECS 终端隐藏输入缺失项。请使用原插件所用的飞书自建应用。任务来源可以粘贴带 `/base/` 和 `table=` 的「任务明细」直链，也可以分别填写两个标识。原 ERP `.env` 不需要改动。

| 环境变量 | 用途 |
| --- | --- |
| `FEISHU_APP_ID`、`FEISHU_APP_SECRET` | 原飞书应用凭据。任务、通讯录和考勤由这一应用的授权范围决定。 |
| `FEISHU_TASKSTATS_APP_TOKEN`、`FEISHU_TASKSTATS_TABLE_ID` | 「任务明细」数据表。已有 `BITABLE_APP_TOKEN` 可以代替任务用的 `FEISHU_TASKSTATS_APP_TOKEN`。 |
| `FEISHU_ATTENDANCE_BITABLE_APP_TOKEN`、`FEISHU_ATTENDANCE_TABLE_ID` | 考勤发布专用表的多维表格标识和数据表标识。未填时，发布请求会提示需要先配置目标表。 |

考勤发布表应已建立，须与任务明细表分开。字段为「姓名」「部门」「统计区间」「出勤天数」「缺勤天数」「工时」「出勤率」「缺卡」「补卡」「外出」「请假」「更新时间」。天数、工时、缺卡、补卡、外出和请假用数字列，其余用文本列。给飞书应用目标表的编辑权限和查看完整记录的权限。ERP 主账号可在成员权限中单独勾选「发布考勤到飞书」。

发布前界面会列出目标表、区间、人数和旧记录条数，确认后再次验证目标及待发布内容。服务器先写入新记录，收齐飞书确认后再删除已预览的旧记录。任一步结果不明确时，界面会说明需要核对的阶段。ERP 回滚只切回 ERP 代码，飞书端已经完成的发布仍需在飞书端核对。

飞书应用鉴权通过后，安装程序才会将同步所需配置写入 `/etc/dongbo-erp/feishu-team.json`，文件权限为 `0600`，由 systemd 的 `LoadCredential=` 交付给 ERP 服务。需要更换原凭据或任务来源时，在已部署版本上运行 `sudo /opt/dongbo/venv/bin/python /opt/dongbo/app/backend/apps/erp/feishu_settings.py reconfigure`，根据终端提示输入，再通过发布脚本重启并验收。考勤发布配置继续沿用原服务环境。

## 阿里云部署

从 GitHub 发布分支取已审核的完整提交号和 `deploy/jacstar-wms-release.sh`。在阿里云交互终端执行 `sudo bash "$release" feishu "$sha"`。该模式先做原发布预检，再补齐飞书配置并验证应用鉴权，然后备份、切换和重启。部署后检查运行中的 ERP 服务是否加载到配置。成功会打印 `Verified ERP release` 和回滚命令。应用鉴权不会读取任务、考勤或通讯录内容，数据可见范围仍需在授权 ERP 页面分别验收。

## 会签任务个人完成时间验收

由飞书工作清单所有者在飞书 API 调试台选择用户身份，调用 `POST /open-apis/task/v2/tasklists/{tasklist_guid}/add_members`。用应用 ID 指定 ERP 当前使用的对接应用，将角色设为 `viewer`。ERP 应用需要「查看任务信息」与「查看任务清单」的应用身份权限。`1470403` 表示调用身份缺少对应任务或清单的访问权限。

```json
{"members":[{"id":"ERP 应用的 App ID","type":"app","role":"viewer"}]}
```

把一项双人会签测试任务加入授权清单。先让一人在截止前点完成，再让另一人在截止后点完成。回到 ERP「飞书团队 → 任务统计」点刷新，打开两人的个人明细，确认各自显示点击完成的时间和对应状态。

## 旧离线包

使用交付的 `deploy-feishu-team.sh` 和 `dongbo-erp-feishu-team.bundle`。它们应放在同一个 ECS 目录。在 ECS 上先运行下列命令。实时健康检查、Git 基线、静态构建依赖与数据库迁移状态都通过后会显示 `Preflight verified`。这一步不会切换 ERP 版本。

```bash
sudo bash deploy-feishu-team.sh check
```

确认上线时执行正式命令。脚本会校验源码包，先验证数据库备份，再切换代码、重建页面和验证服务。这版无需数据库迁移。发布成功会显示 `Verified ERP release` 和对应 `Rollback` 命令。

```bash
sudo bash deploy-feishu-team.sh deploy
```

ERP 首页、模块静态脚本和健康地址在发布时核对。部署后的业务验收依次打开「任务统计」「考勤统计」，用授权账号确认读取，再由获授权人员选择一张测试表验证发布确认和覆盖。回滚时使用终端打印的 `Rollback` 命令，已有 ERP 业务数据不随代码回滚。
