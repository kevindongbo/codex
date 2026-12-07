# 飞书团队任务交付与考勤统计

## 任务交付

- 时间筛选有截止的任务按截止日，未设截止的按创建日。团队总数以任务去重，人员表以个人负责事项统计。看板和个人明细使用相同范围、截止时间和分类函数。历史区间看该批任务截至当前同步所取得的交付结果。
- 恢复趋势柱状图、按时率折线、人员排行和右侧个人明细。人员表显示已完成、按时完成、逾期完成、未完成及其中逾期。已完成的记录都能在「已完成」查看，缺个人时间时在单条明细里说明。点相应数字查看任务、截止时间、已记录的个人完成时间和逾期时长。
- 个人逾期由逾期完成和仍未完成逾期组成。按时率和逾期率用已能判定按时或逾期的事项作分母。团队整体逾期独立保留。成员本人按时完成的事项仍显示按时。
- 会签以飞书各执行者的完成时间为首选证据。会签整项按时完成可确认成员按时。团队晚交且缺个人时间时，成员按已知完成状态计入「已完成」。或签由团队追踪，个人成绩归可确认的完成人。任务报表以只读方式使用原台账。
- 团队汇总和个人筛选共用一份短期台账缓存。首次打开先显示台账汇总，随后限量补读个人完成时间，缺应用权限时暂停重复请求。
- 全天任务按北京时间当天结束，有明确时刻按原时刻。优先使用任务的全天标记，仅存有台账日期时沿用原台账的 UTC 零点约定。读取时间和台账最近更新分开展示。个人下钻沿用列表的统计时点。

## 考勤同步

- 任务和考勤的「本月」使用服务端的北京时间，从当月 1 日查到今天。手动区间保持原日期。考勤页面保持可见时自动同步，保留手动同步。
- 考勤表当天列直接展示已打的卡，空位留白。过去日期直接展示已打卡、已确认的休息和缺卡。确认应出勤、全天无有效打卡且当天及对应班次都结束后才计缺勤。来源无记录的日期保持独立。重复同步复用短期通讯录缓存，按小批次并行读取考勤数据。
- 公司工作日核算仍适用，周末的实打工时计入工时。应出勤工时按公司标准日和飞书班次时长估算。配对打卡计算工时，重合区间合并，分段班次的间隔不计入工时。已通过的外出和出差按覆盖班次计入，同一天请假按覆盖的班次比例扣减应出勤天数。飞书部分人员不可读、覆盖有缺口或同步失败在页面显示。报表导入、导出和发布走原权限。
- 考勤成员范围沿用应用直接授权的名单。飞书返回部门或用户组授权时，页面标明当前统计口径，部门和用户组不会自动展开。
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
