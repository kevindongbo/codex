# 飞书团队任务交付与考勤统计

## 任务交付

- 时间筛选有截止的任务按截止日，未设截止的按创建日。团队总数以任务去重，人员表以个人负责事项统计。看板和个人明细使用相同范围、截止时间和分类函数。历史区间看该批任务截至当前同步所取得的交付结果。
- 人员表重点显示按时完成、逾期完成、未完成逾期。点人数或数字下钻，展示任务名称、截止时间、本人的完成时间（有证据时）和逾期时长。其余待办、无截止及完成时间待核对放入个人明细的对应视图。
- 个人逾期由逾期完成和仍未完成逾期组成。按时率和逾期率用已能判定按时或逾期的事项作分母。团队整体逾期独立保留。成员本人按时完成的事项仍显示按时。
- 会签以飞书各执行者的完成时间为首选证据。会签整项已经按时完成时，可确认相关成员按时，但整项的完成时间不可作为本人的具体完成时间。或签完成归已确认的完成者；其余候选人解除该项共同待办。任务还在等待任何人完成时仍显示给负责人员处理。来源缺时间、缺归属或权限不足时标记待核对。保留原台账，无新增飞书写入。
- 全天任务按北京时间当天结束，有明确时刻按原时刻。缓存保留原始事实，查询时重新计算逾期。读取完成时间和台账最近更新分开展示。

## 考勤同步

- 本月从北京时间月初跟随到今天。手动区间和上月保持原日期。老版本留存的区间不能锁住本月默认值。页面重新打开、切回和跨日可自动同步，保留手动强制同步。
- 报表显示完整查询日历，并区分实际返回日期、来源未返回、今日进行中和已确认的休息日。返回的打卡结果以飞书工作日标识入账。无源信息的日期不计作缺勤。当天明细可查看，正式缺勤等统计待该日结束。
- 保留公司的工作日核算、最低工时、跨日截止规则及报表导入导出和发布权限。已返班次的应出勤时间按班次计，缺排班的估算要可辨。配对打卡计算区间，重合工时合并，分段班次之间的空档不算工时。飞书部分人员不可读、覆盖有缺口或同步失败应在页面明确显示。
- 基于已验证发布版本，在候选分支修改。用合成数据验收完成时间、会签和或签、日期更新、补卡请假、跨夜以及汇总与明细对账。避免生产台账读取和写入。

## 参考

- [Jira Service Management SLA 显示](https://support.atlassian.com/jira-service-management-cloud/docs/set-up-sla-format-display/)
- [Asana 人员、任务和报表](https://help.asana.com/s/article/universal-reporting?language=en_US)
- [ClickUp 完成和逾期待办报表](https://help.clickup.com/hc/en-us/articles/6312270515351-Table-cards)
- [monday.com 截止时间和个人待办](https://support.monday.com/hc/en-us/articles/360002646059-Deadline-Mode)
- [Linear 统计筛选](https://linear.app/docs/insights)
- [Microsoft Shifts 的班次和考勤](https://learn.microsoft.com/microsoft-365/frontline/shifts-for-teams-landing-page)
- [Odoo 考勤记录](https://www.odoo.com/documentation/17.0/applications/hr/attendances.html)
- [飞书任务功能](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/task-v2/task/overview)
- [飞书获取任务详情字段](https://feishu.fate.red/task-v2/task/get)
- [飞书打卡结果](https://open.feishu.cn/document/server-docs/attendance-v1/user_task/query)
