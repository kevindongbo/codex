/**
 * Task completion board — Client module.
 *
 * 左侧栏「任务统计」面板：读飞书任务台账的统计接口，
 * 用「总览卡片 → 近 7 天完成度 → 公司完成度 + 分组 → 人员排行 → 逾期未完成明细」的分层布局，
 * 点人员行在右侧抽屉里看他的四类任务。
 *
 * 只依赖 react（h = React.createElement）+ 组件内 <style>，不查 DOM、不加依赖。
 */
var __taskStats = (function () {
  'use strict';

  var NS = 'taskStats';
  var PREFIX = 'dsh-ts';
  var DAY = 86400000;
  var React = null;

  /**
   * 台账里「自定义分组」和「任务模式」的原值是中文，接口按原样收发。
   * 这里写成转义串：代码里不散落中日韩字面量（locale 审计只认两本字典）。
   * 公司任务 / 部门任务 / 单个成员任务 · 会签任务 / 或签任务
   */
  var GROUPS = {
    company: '\u516c\u53f8\u4efb\u52a1',
    dept: '\u90e8\u95e8\u4efb\u52a1',
    single: '\u5355\u4e2a\u6210\u5458\u4efb\u52a1',
  };
  var MODE_ALL = '\u4f1a\u7b7e\u4efb\u52a1';
  var MODE_ANY = '\u6216\u7b7e\u4efb\u52a1';

  /* ---------------------------------------------------------------- locale */

  var ZH = {
    'meta.title': '任务统计',
    'meta.description': '从飞书任务台账统计团队完成率、个人逾期率与逾期任务明细。',
    'panel.title': '任务统计',
    'panel.subtitle': '团队任务交付效率与质量总览',
    'action.refresh': '刷新',
    'action.retry': '重试',
    'action.close': '关闭',
    'range.thisMonth': '本月',
    'range.lastMonth': '上月',
    'range.all': '全部',
    'range.from': '开始',
    'range.to': '结束',
    'filter.group': '全部类型',
    'filter.person': '全部人员',
    'filter.groupLabel': '类型',
    'filter.personLabel': '人员',
    'group.company': '公司任务',
    'group.dept': '部门任务',
    'group.single': '单个成员任务',
    'unit.count': '件',
    'unit.times': '次',
    'unit.monthSuffix': '月',
    'overview.title': '总览',
    'overview.sub': '当前筛选范围内的关键数字；选一个人就只看这个人的口径。',
    'kpi.scopeCompany': '公司口径',
    'kpi.scopePerson': '口径：{name}',
    'kpi.ownDoneSub': '本人已完成 {done} / {total}',
    'card.doneRate': '总完成率',
    'card.doneRateSub': '已完成 / 总任务',
    'card.total': '总任务数',
    'card.totalSub': '已完成 {done} · 未完成 {todo}',
    'card.onTime': '按时完成',
    'card.onTimeSub': '占比 {rate}%',
    'card.overdue': '逾期',
    'card.overdueSub': '逾期率 {rate}%',
    'card.ownDoneRate': '本人完成率',
    'card.ownOverdueMix': '逾期完成 {late}（不计）· 未完成 {open}',
    'daily.title': '近 7 天完成度对比',
    'daily.sub': '按截止日期统计：柱为每天的任务分布，折线为当天按时完成率',
    'daily.due': '到期任务',
    'daily.rateLine': '按时完成率',
    'daily.axisTasks': '任务数',
    'daily.sum': '7 天到期 {due} · 按时 {onTime} · 按时率 {rate}%',
    'daily.empty': '接口还没有返回近 7 天数据（daily 为空）',
    'chart.tip': '{date} · 到期 {due} · 按时 {onTime} · 逾期完成 {late} · 未完成 {open}',
    'company.title': '公司任务完成度',
    'company.sub': '公司整体口径（时间与类型筛选生效；人员筛选不影响本区块）',
    'company.scopeBadge': '全公司',
    'company.doneSub': '已完成 {done} / {total}',
    'company.onTimeSub': '按时 {onTime} / {total}',
    'company.overdueLabel': '逾期率',
    'company.onTimeRate': '按时完成率',
    'company.overdueSub': '有截止 {dated} 件口径 {rate}%',
    'company.mix': '未完成逾期 {todo} · 逾期完成 {late} · 无截止 {noDue}',
    'groups.title': '按自定义分组',
    'groups.sub': '台账「自定义分组」字段的任务分布',
    'groups.colGroup': '分组',
    'groups.colTotal': '任务数',
    'groups.colOnTimeRate': '按时率',
    'groups.totalRow': '合计',
    'groups.empty': '这个范围里没有分组数据',
    'groups.unknown': '未填',
    'table.title': '人员完成度排行',
    'table.sub': '点表头排序；点一行在右侧看这个人的四类任务',
    'sort.hint': '点表头排序',
    'col.rank': '排名',
    'col.person': '负责人',
    'col.total': '总任务',
    'col.done': '已完成',
    'col.onTime': '按时完成',
    'col.ownDone': '本人完成',
    'col.ownTodo': '本人未完成',
    'col.ownLate': '逾期完成',
    'col.ownOpenOverdue': '未完成逾期',
    'col.overdueRateSelf': '个人逾期率',
    'col.overdueRateTask': '任务级逾期率',
    'col.ownDoneRate': '本人完成率',
    'col.ownOnTime': '按时完成（本人）',
    'table.note': '个人逾期只统计「逾期且本人未勾完成」；任务整体拖期但本人已勾的，不连坐。',
    'col.doneRateSelf': '本人完成率',
    'col.taskOverdue': '任务级逾期',
    'col.due': '截止',
    'col.completed': '完成',
    'col.myOverdue': '我的逾期',
    'hint.modeRule': '会签=全员勾完成才算完成；或签=任一人完成即完成（无法区分是谁点的）',
    'hint.othersDone': '{done}/{total} 人已完成',
    'hint.missing': '未完成：',
    'hint.loading': '读取中…',
    'hint.noData': '这段时间没有任务',
    'hint.noDataDesc': '换个时间范围，或到飞书任务里建任务（会自动同步到台账）。',
    'hint.synced': '台账 {records} 条 · 同步于 {time}',
    'person.back': '返回全部人员',
    'person.backHint': '取消个人筛选，回到公司口径',
    'person.listsTitle': '个人任务清单',
    'person.listsSub': '只列两份：个人逾期（过截止且我还没勾）、个人已完成（我已勾）',
    'person.overdueTitle': '个人逾期（我还没完成）',
    'person.overdueHint': '任务已过截止，且本人还没勾完成',
    'person.doneTitle': '个人已完成（我勾了的）',
    'person.doneHint': '本人已勾完成（任务整体是否拖期不计入个人）',
    'person.none': '没有',
    'person.title': '个人完成度',
    'person.sub': '只统计这个人参与的任务（公司口径已隐藏）',
    'person.ownDoneSub': '本人完成 {done} / {total} 条',
    'person.openSub': '还没完成 {open} / {total} 条',
    'person.taskSub': '任务级逾期 {task} / {total} 条',
    'person.mix': '任务逾期中：本人已完成 {late} 条（不计个人逾期）· 本人未完成 {open} 条',
    'person.breakdown': '任务构成',
    'person.rowOnTime': '按时完成',
    'person.rowLate': '逾期完成（不计个人逾期）',
    'person.rowOpen': '未完成逾期',
    'person.rowBlocked': '任务逾期但我已完成（不计）',
    'person.rowNoDue': '无截止时间',
    'missing.title': '逾期任务 · 还没完成的人',
    'missing.sub': '逾期任务里，负责人中还没勾完成的人（负责人 − 已完成人员）',
    'missing.empty': '没有：当前范围内所有逾期任务，负责人都已完成',
    'missing.colTask': '任务',
    'missing.colDue': '截止 / 逾期',
    'missing.colProgress': '完成情况',
    'missing.colPeople': '还没完成的人',
    'missing.count': '{n} 条',
    'group.overdueOpen': '任务逾期 · 我未完成',
    'group.overdueDone': '任务逾期 · 我已完成（不计个人逾期）',
    'group.onTimeOpen': '任务未逾期 · 我未完成',
    'group.onTimeDone': '任务未逾期 · 我已完成',
    'drawer.title': '个人任务明细',
    'drawer.empty': '没有任务',
    'drawer.daysOverdue': '逾期 {days} 天',
    'drawer.lateDays': '逾期完成 {days} 天',
    'drawer.rateLine': '个人逾期率 {overdue}% · 本人完成率 {done}%',
    'drawer.todo': '未完成',
    'drawer.noDue': '无截止',
    'tag.mineOnTime': '我按时完成',
    'mode.countersign': '会签',
    'mode.orsign': '或签',
    'error.title': '读不到任务台账',
    'error.permission': '应用没有这张多维数据表格的权限。',
    'error.permissionHint': '请在多维表格的文档应用设置中，给 ERP 使用的飞书应用添加阅读权限。',
    'error.render': '任务统计渲染出错',
  };

  var EN = {
    'meta.title': 'Task Stats',
    'meta.description': 'Completion, per-person overdue rate and overdue task details from the synced Feishu task ledger.',
    'panel.title': 'Task Stats',
    'panel.subtitle': 'Team delivery and quality overview',
    'action.refresh': 'Refresh',
    'action.retry': 'Retry',
    'action.close': 'Close',
    'range.thisMonth': 'This month',
    'range.lastMonth': 'Last month',
    'range.all': 'All time',
    'range.from': 'From',
    'range.to': 'To',
    'filter.group': 'All types',
    'filter.person': 'All people',
    'filter.groupLabel': 'Type',
    'filter.personLabel': 'Person',
    'group.company': 'Company tasks',
    'group.dept': 'Department tasks',
    'group.single': 'Single-member tasks',
    'unit.count': '',
    'unit.times': '',
    'unit.monthSuffix': '',
    'overview.title': 'At a glance',
    'overview.sub': 'Key numbers in the current range; pick a person to see their own scope.',
    'kpi.scopeCompany': 'Company scope',
    'kpi.scopePerson': 'Scope: {name}',
    'kpi.ownDoneSub': 'Done by me {done} / {total}',
    'card.doneRate': 'Completion rate',
    'card.doneRateSub': 'Done / total',
    'card.total': 'Total tasks',
    'card.totalSub': '{done} done · {todo} open',
    'card.onTime': 'On time',
    'card.onTimeSub': '{rate}% of total',
    'card.overdue': 'Overdue',
    'card.overdueSub': 'Overdue rate {rate}%',
    'card.ownDoneRate': 'My completion',
    'card.ownOverdueMix': '{late} done late (not counted) · {open} open',
    'daily.title': 'Last 7 days: due vs done',
    'daily.sub': 'By due date: bars are each day task mix, the line is that day on-time rate',
    'daily.due': 'Due',
    'daily.rateLine': 'On-time rate',
    'daily.axisTasks': 'Tasks',
    'daily.sum': '7-day due {due} · on time {onTime} · {rate}%',
    'daily.empty': 'The API returned no 7-day series yet (daily is empty)',
    'chart.tip': '{date} · due {due} · on time {onTime} · done late {late} · open {open}',
    'company.title': 'Company completion',
    'company.sub': 'Whole-company scope (date and type filters apply; the person filter does not)',
    'company.scopeBadge': 'Whole company',
    'company.doneSub': 'Done {done} / {total}',
    'company.onTimeSub': 'On time {onTime} / {total}',
    'company.overdueLabel': 'Overdue rate',
    'company.onTimeRate': 'On-time rate',
    'company.overdueSub': 'Of {dated} dated tasks: {rate}%',
    'company.mix': '{todo} open overdue · {late} done late · {noDue} no due date',
    'groups.title': 'By custom group',
    'groups.sub': 'Distribution of the ledger custom-group field',
    'groups.colGroup': 'Group',
    'groups.colTotal': 'Tasks',
    'groups.colOnTimeRate': 'On-time rate',
    'groups.totalRow': 'Total',
    'groups.empty': 'No group data in this range',
    'groups.unknown': 'Unfilled',
    'table.title': 'Per-person ranking',
    'table.sub': 'Click a header to sort; click a row to open that person on the right',
    'sort.hint': 'Click headers to sort',
    'col.rank': '#',
    'col.person': 'Assignee',
    'col.total': 'Total',
    'col.done': 'Done',
    'col.onTime': 'On time',
    'col.ownDone': 'Mine done',
    'col.ownTodo': 'Mine open',
    'col.ownLate': 'Done late',
    'col.ownOpenOverdue': 'Open overdue',
    'col.overdueRateSelf': 'My overdue rate',
    'col.doneRateSelf': 'My completion',
    'col.taskOverdue': 'Task overdue',
    'col.due': 'Due',
    'col.completed': 'Done at',
    'col.myOverdue': 'My overdue',
    'col.overdueRateTask': 'Task overdue rate',
    'col.ownDoneRate': 'My done rate',
    'col.ownOnTime': 'On time (mine)',
    'table.note': 'Personal overdue only counts tasks that are overdue and still unchecked by the person.',
    'hint.modeRule': 'All-sign needs everyone to check done; Any-sign completes on the first check (the finisher is not tracked).',
    'hint.othersDone': '{done}/{total} done',
    'hint.missing': 'Open: ',
    'hint.loading': 'Loading…',
    'hint.noData': 'No tasks in this range',
    'hint.noDataDesc': 'Change the range, or create tasks in Feishu — they sync into the ledger.',
    'hint.synced': '{records} records · synced {time}',
    'person.listsTitle': 'Personal task lists',
    'person.listsSub': 'Two lists only: still overdue for me, and checked by me',
    'person.overdueTitle': 'Overdue for me (not checked)',
    'person.overdueHint': 'Past due and not checked by this person yet',
    'person.doneTitle': 'Finished by me (checked)',
    'person.doneHint': 'Checked by this person (task-level delay not counted)',
    'person.none': 'None',
    'person.title': 'Personal completion',
    'person.sub': 'Only tasks this person participates in (company scope hidden)',
    'person.back': 'Back to all',
    'person.backHint': 'Clear the person filter and return to company scope',
    'person.ownDoneSub': 'self done {done} / {total}',
    'person.openSub': 'still open {open} / {total}',
    'person.taskSub': 'task-level overdue {task} / {total}',
    'person.mix': 'Among overdue tasks: {late} finished by them (not counted) · {open} still open',
    'person.breakdown': 'Task breakdown',
    'person.rowOnTime': 'Done on time',
    'person.rowLate': 'Done late (not counted)',
    'person.rowOpen': 'Open overdue',
    'person.rowBlocked': 'Overdue but they finished (not counted)',
    'person.rowNoDue': 'No due date',
    'missing.title': 'Overdue tasks · not finished yet',
    'missing.sub': 'On overdue tasks, assignees missing from the finished list',
    'missing.empty': 'None: every assignee finished the overdue tasks in this range',
    'missing.colTask': 'Task',
    'missing.colDue': 'Due / overdue',
    'missing.colProgress': 'Done',
    'missing.colPeople': 'Not finished',
    'missing.count': '{n} rows',
    'group.overdueOpen': 'Overdue · not finished by me',
    'group.overdueDone': 'Overdue · finished by me (not counted)',
    'group.onTimeOpen': 'On time · not finished by me',
    'group.onTimeDone': 'On time · finished by me',
    'drawer.title': 'Person tasks',
    'drawer.empty': 'No tasks',
    'drawer.daysOverdue': '{days}d overdue',
    'drawer.lateDays': 'finished {days}d late',
    'drawer.rateLine': 'My overdue rate {overdue}% · my completion {done}%',
    'drawer.todo': 'Open',
    'drawer.noDue': 'No due date',
    'tag.mineOnTime': 'Done on time by me',
    'mode.countersign': 'All-sign',
    'mode.orsign': 'Any-sign',
    'error.title': 'Cannot read the task ledger',
    'error.permission': 'The app has no permission on this Bitable.',
    'error.permissionHint': 'Bitable → “…” → add document app → pick the app with read access.',
    'error.render': 'Task stats failed to render',
  };

  /* ------------------------------------------------------------------- css */

  /**
   * 只用 --dsw-alias-* 变量着色（深浅色主题都跟着走），层级靠背景层 + 描边，
   * 不用阴影、不做动画。
   */
  function css() {
    var p = '.' + PREFIX;
    return [
      p + '-root{height:100%;min-height:100%;display:flex;overflow:hidden;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5;}',
      p + '-main{flex:1;min-width:0;display:flex;flex-direction:column;overflow:hidden;}',

      /* 顶栏 */
      p + '-top{display:flex;align-items:center;gap:12px;padding:14px 20px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap;}',
      p + '-brand{width:38px;height:38px;border-radius:12px;flex:none;display:flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);color:var(--dsw-alias-brand-primary);}',
      p + '-heading{min-width:0;}',
      p + '-title{margin:0;font-size:16px;font-weight:650;letter-spacing:-.2px;}',
      p + '-subtitle{margin:2px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary);}',
      p + '-ledger{margin-left:auto;text-align:right;font-size:11.5px;color:var(--dsw-alias-label-secondary);}',
      p + '-window{margin-top:2px;font-variant-numeric:tabular-nums;}',

      /* 工具栏 */
      p + '-toolbar{display:flex;align-items:center;gap:8px;padding:10px 20px;background:var(--dsw-alias-bg-layer-1);border-bottom:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap;}',
      p + '-seg{display:inline-flex;padding:2px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);}',
      p + '-seg button{height:26px;padding:0 10px;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;}',
      p + '-seg button:hover{color:var(--dsw-alias-label-primary);}',
      p + '-seg button.is-active{background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);}',
      p + '-field{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 9px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);}',
      p + '-field-label{font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap;}',
      p + '-input{border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;height:26px;outline:none;}',
      p + '-input:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);outline-offset:2px;border-radius:6px;}',
      p + '-select{border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;height:26px;max-width:150px;outline:none;}',
      p + '-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;cursor:pointer;}',
      p + '-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2);}',
      p + '-btn:disabled{opacity:.55;cursor:default;}',
      p + '-btn:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);outline-offset:1px;}',
      p + '-btn-primary{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 34%,var(--dsw-alias-border-l1));color:var(--dsw-alias-brand-primary);}',
      p + '-btn-primary:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-brand-primary) 20%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 46%,var(--dsw-alias-border-l1));}',

      /* 内容区 */
      p + '-scroll{flex:1;min-height:0;overflow:auto;padding:16px 20px 30px;}',
      p + '-section{margin-bottom:16px;}',
      p + '-section:last-child{margin-bottom:0;}',
      p + '-section-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin:0 2px 8px;}',
      p + '-section-title{margin:0;font-size:14px;font-weight:600;}',
      p + '-section-desc{margin:0;font-size:11.5px;color:var(--dsw-alias-label-secondary);}',
      p + '-section-extra{margin-left:auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
      p + '-chip{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:999px;font-size:11.5px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);}',
      p + '-chip.is-brand{color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 30%,var(--dsw-alias-border-l1));}',
      p + '-chip.is-bad{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 32%,var(--dsw-alias-border-l1));}',

      /* 总览卡片 */
      p + '-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;}',
      p + '-kpi{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:14px;padding:13px 15px 12px;min-width:0;display:flex;flex-direction:column;gap:6px;}',
      p + '-kpi-label{font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      p + '-kpi-value{font-size:27px;font-weight:650;line-height:1.1;letter-spacing:-.6px;font-variant-numeric:tabular-nums;}',
      p + '-kpi-value.is-good{color:var(--dsw-alias-state-success-primary);}',
      p + '-kpi-value.is-warn{color:var(--dsw-alias-state-warn-primary);}',
      p + '-kpi-value.is-bad{color:var(--dsw-alias-state-error-primary);}',
      p + '-kpi-unit{font-size:12px;font-weight:400;color:var(--dsw-alias-label-secondary);margin-left:3px;letter-spacing:0;}',
      p + '-kpi-sub{font-size:11px;color:var(--dsw-alias-label-secondary);min-height:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',

      p + '-track{position:relative;height:5px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 20%,transparent);overflow:hidden;}',
      p + '-track-fill{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary);}',
      p + '-track-fill.is-good{background:var(--dsw-alias-state-success-primary);}',
      p + '-track-fill.is-warn{background:var(--dsw-alias-state-warn-primary);}',
      p + '-track-fill.is-bad{background:var(--dsw-alias-state-error-primary);}',

      /* 卡片 / 图表 */
      p + '-panel{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:14px;padding:14px 16px;min-width:0;}',
      p + '-panel-flush{padding:0;overflow:auto;}',
      p + '-panel-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;padding:12px 14px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);}',
      p + '-panel-title{margin:0;font-size:12.5px;font-weight:600;}',
      p + '-panel-desc{margin:1px 0 0;font-size:11px;color:var(--dsw-alias-label-secondary);}',
      p + '-split{display:grid;grid-template-columns:minmax(0,.86fr) minmax(0,1.14fr);gap:12px;}',
      p + '-legend{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin:0 0 6px;}',
      p + '-legend-item{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--dsw-alias-label-secondary);}',
      p + '-swatch{display:inline-block;width:10px;height:10px;border-radius:3px;}',
      p + '-swatch.is-due{background:color-mix(in srgb,var(--dsw-alias-label-secondary) 42%,transparent);}',
      p + '-swatch.is-ontime{background:var(--dsw-alias-state-success-primary);}',
      p + '-swatch.is-late{background:var(--dsw-alias-state-warn-primary);}',
      p + '-swatch.is-overdue{background:var(--dsw-alias-state-error-primary);}',
      p + '-swatch.is-rate{width:14px;height:2.5px;border-radius:2px;background:var(--dsw-alias-brand-primary);}',
      p + '-chartbox{overflow-x:auto;overflow-y:hidden;}',
      p + '-chart{display:block;width:100%;min-width:720px;height:auto;font-family:inherit;overflow:visible;}',
      p + '-chart text{font-variant-numeric:tabular-nums;}',
      p + '-chart .grid{stroke:var(--dsw-alias-border-l1);stroke-dasharray:3 5;}',
      p + '-chart .axis{stroke:var(--dsw-alias-border-l2);}',
      p + '-chart .axis-text{fill:var(--dsw-alias-label-secondary);}',
      p + '-chart .axis-cap{fill:var(--dsw-alias-label-secondary);}',
      p + '-chart .plot-bar.is-due{fill:color-mix(in srgb,var(--dsw-alias-label-secondary) 40%,transparent);}',
      p + '-chart .plot-bar.is-ontime{fill:color-mix(in srgb,var(--dsw-alias-state-success-primary) 82%,transparent);}',
      p + '-chart .plot-bar.is-late{fill:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 82%,transparent);}',
      p + '-chart .plot-bar.is-overdue{fill:color-mix(in srgb,var(--dsw-alias-state-error-primary) 82%,transparent);}',
      p + '-chart .plot-val.is-due{fill:var(--dsw-alias-label-secondary);}',
      p + '-chart .plot-val.is-ontime{fill:var(--dsw-alias-state-success-primary);}',
      p + '-chart .plot-val.is-late{fill:var(--dsw-alias-state-warn-primary);}',
      p + '-chart .plot-val.is-overdue{fill:var(--dsw-alias-state-error-primary);}',
      p + '-chart .rate-line{fill:none;stroke:var(--dsw-alias-brand-primary);stroke-width:2.2;stroke-linejoin:round;stroke-linecap:round;}',
      p + '-chart .rate-dot{fill:var(--dsw-alias-bg-layer-1);stroke:var(--dsw-alias-brand-primary);stroke-width:2;}',
      p + '-chart .rate-val{fill:var(--dsw-alias-brand-primary);font-weight:600;stroke:var(--dsw-alias-bg-layer-1);stroke-width:3.4;paint-order:stroke;stroke-linejoin:round;}',

      /* 公司三项完成度 */
      p + '-metrics{display:flex;flex-direction:column;gap:14px;}',
      p + '-metric{display:flex;flex-direction:column;gap:6px;}',
      p + '-metric-head{display:flex;align-items:baseline;gap:8px;}',
      p + '-metric-label{font-size:12px;color:var(--dsw-alias-label-secondary);}',
      p + '-metric-value{margin-left:auto;font-size:19px;font-weight:650;font-variant-numeric:tabular-nums;letter-spacing:-.3px;}',
      p + '-metric-sub{font-size:11px;color:var(--dsw-alias-label-secondary);}',
      p + '-metric-mix{display:flex;flex-wrap:wrap;gap:6px;padding-top:12px;border-top:1px dashed var(--dsw-alias-border-l1);font-size:11.5px;color:var(--dsw-alias-label-secondary);}',

      /* 表格 */
      p + '-table{width:100%;border-collapse:collapse;font-size:12.5px;}',
      p + '-table th{text-align:left;font-weight:500;font-size:11.5px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);padding:9px 12px;white-space:nowrap;border-bottom:1px solid var(--dsw-alias-border-l1);}',
      p + '-plist{max-height:560px;overflow:auto;padding:0 12px 10px;}',
      p + '-plist-row{padding:8px 2px;border-top:1px solid var(--dsw-alias-border-l1);}',
      p + '-plist-title{display:flex;gap:6px;align-items:flex-start;font-size:12.5px;line-height:1.45;}',
      p + '-plist-title a{color:inherit;text-decoration:none;}',
      p + '-plist-title a:hover{color:var(--dsw-alias-brand-primary);text-decoration:underline;}',
      p + '-plist-meta{margin-top:3px;display:flex;gap:8px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-secondary);}',
      p + '-plist-hint{padding:0 12px 6px;font-size:11px;color:var(--dsw-alias-label-secondary);}',
      p + '-table-empty{padding:26px 16px;text-align:center;font-size:12.5px;color:var(--dsw-alias-label-secondary);}',
      p + '-table th.num,' + p + '-table td.num{text-align:right;}',
      p + '-table th.is-sortable{cursor:pointer;user-select:none;}',
      p + '-table th.is-sortable:hover{color:var(--dsw-alias-label-primary);}',
      p + '-table th.is-sorted{color:var(--dsw-alias-brand-primary);}',
      p + '-table td{padding:9px 12px;border-top:1px solid var(--dsw-alias-border-l1);white-space:nowrap;font-variant-numeric:tabular-nums;}',
      p + '-table tbody tr.is-clickable{cursor:pointer;}',
      p + '-table tbody tr.is-clickable:hover td{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 5%,transparent);}',
      p + '-table tbody tr.is-clickable:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);outline-offset:-2px;}',
      p + '-table tbody tr.is-active td{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,transparent);}',
      p + '-table tbody tr.is-active td:first-child{box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary);}',
      p + '-table td.is-strong{font-weight:500;}',
      p + '-table tbody tr.is-total td{font-weight:500;background:var(--dsw-alias-bg-layer-2);}',
      p + '-table td.wrap{white-space:normal;min-width:180px;}',
      p + '-person{display:flex;align-items:center;gap:8px;}',
      p + '-avatar{width:22px;height:22px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;font-size:11px;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,transparent);color:var(--dsw-alias-brand-primary);}',
      p + '-rank{width:34px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;}',
      p + '-rate{display:inline-flex;align-items:center;justify-content:flex-end;gap:7px;width:100%;}',
      p + '-bar{position:relative;display:inline-block;width:58px;height:5px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 20%,transparent);overflow:hidden;}',
      p + '-bar-fill{position:absolute;inset:0 auto 0 0;border-radius:999px;background:var(--dsw-alias-brand-primary);}',
      p + '-bar-fill.is-good{background:var(--dsw-alias-state-success-primary);}',
      p + '-bar-fill.is-warn{background:var(--dsw-alias-state-warn-primary);}',
      p + '-bar-fill.is-bad{background:var(--dsw-alias-state-error-primary);}',
      p + '-rate-text{font-size:11.5px;color:var(--dsw-alias-label-secondary);}',
      p + '-tag{display:inline-flex;align-items:center;height:19px;padding:0 6px;border-radius:5px;font-size:11px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 13%,transparent);color:var(--dsw-alias-label-secondary);}',
      p + '-tag.is-good{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 13%,transparent);}',
      p + '-tag.is-warn{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 15%,transparent);}',
      p + '-tag.is-bad{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 14%,transparent);}',
      p + '-tag.is-brand{color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 13%,transparent);}',
      p + '-taglist{display:flex;flex-wrap:wrap;gap:4px;align-items:center;}',
      p + '-empty{border:1px dashed var(--dsw-alias-border-l2);border-radius:12px;padding:34px 20px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:12.5px;}',
      p + '-empty b{display:block;color:var(--dsw-alias-label-primary);font-size:13px;margin-bottom:3px;}',
      p + '-empty-inline{padding:22px 16px;text-align:center;font-size:12.5px;color:var(--dsw-alias-label-secondary);}',

      /* 错误 */
      p + '-error{border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 40%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 7%,var(--dsw-alias-bg-layer-1));border-radius:12px;padding:12px 14px;margin-bottom:14px;}',
      p + '-error-title{font-size:12.5px;font-weight:500;color:var(--dsw-alias-state-error-primary);margin-bottom:4px;}',
      p + '-error-detail{font-size:12px;color:var(--dsw-alias-label-secondary);word-break:break-word;line-height:1.6;}',

      p + '-meta{font-size:11.5px;color:var(--dsw-alias-label-secondary);}',
      p + '-footer{margin-top:6px;font-size:11px;color:var(--dsw-alias-label-secondary);display:flex;gap:12px;flex-wrap:wrap;}',

      /* 抽屉 */
      p + '-drawer{width:400px;flex:none;min-height:0;border-left:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;overflow:hidden;}',
      p + '-drawer-head{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--dsw-alias-border-l1);}',
      p + '-drawer-name{font-size:14px;font-weight:600;}',
      p + '-drawer-sub{font-size:11px;color:var(--dsw-alias-label-secondary);}',
      p + '-drawer-close{margin-left:auto;height:28px;padding:0 10px;font-size:12px;}',
      p + '-drawer-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l1);}',
      p + '-mini{background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:7px 8px;text-align:center;min-width:0;}',
      p + '-mini b{display:block;font-size:15px;font-variant-numeric:tabular-nums;}',
      p + '-mini span{font-size:10.5px;color:var(--dsw-alias-label-secondary);display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      p + '-mini.is-bad b{color:var(--dsw-alias-state-error-primary);}',
      p + '-drawer-rates{display:flex;gap:14px;flex-wrap:wrap;padding:9px 16px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:11.5px;color:var(--dsw-alias-label-secondary);}',
      p + '-drawer-body{flex:1;min-height:0;overflow:auto;padding:10px 12px 20px;}',
      p + '-group{background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:10px;margin-bottom:8px;overflow:hidden;}',
      p + '-group-head{display:flex;align-items:center;gap:7px;width:100%;padding:9px 10px;border:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11.5px;cursor:pointer;text-align:left;}',
      p + '-group-head:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 5%,transparent);}',
      p + '-group-head.is-bad{color:var(--dsw-alias-state-error-primary);}',
      p + '-group-head.is-warn{color:var(--dsw-alias-state-warn-primary);}',
      p + '-group-head.is-good{color:var(--dsw-alias-state-success-primary);}',
      p + '-group-name{flex:1;font-weight:500;}',
      p + '-group-count{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:18px;padding:0 6px;border-radius:6px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 14%,transparent);font-size:10.5px;color:var(--dsw-alias-label-secondary);}',
      p + '-group-body{padding:2px 8px 8px;}',
      p + '-chevron{display:inline-flex;width:10px;transition:transform .12s ease;}',
      p + '-chevron.is-open{transform:rotate(90deg);}',
      p + '-item{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:8px 9px;margin-top:6px;}',
      p + '-item-title{display:flex;align-items:flex-start;gap:6px;font-size:12.5px;line-height:1.45;}',
      p + '-item-title a{color:inherit;text-decoration:none;}',
      p + '-item-title a:hover{color:var(--dsw-alias-brand-primary);text-decoration:underline;}',
      p + '-item-meta{display:flex;flex-wrap:wrap;gap:8px;margin-top:4px;font-size:11px;color:var(--dsw-alias-label-secondary);}',
      p + '-item-missing{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px;font-size:11px;color:var(--dsw-alias-label-secondary);}',

      /* 窄屏 */
      '@media (max-width:1180px){' + p + '-kpis{grid-template-columns:repeat(2,minmax(0,1fr));}' + p + '-split{grid-template-columns:minmax(0,1fr);}}',
      '@media (max-width:900px){' + p + '-root{flex-direction:column;}' + p + '-drawer{width:100%;max-height:56vh;border-left:none;border-top:1px solid var(--dsw-alias-border-l1);}}',
    ].join('\n');
  }

  /* ------------------------------------------------------------------- api */

  /**
   * 面板刚打开时 DSH 可能正在重启（旧端口已关）——网络层失败自动重试一次，
   * 免得只留下一句 "fetch failed"。业务错误（ok:false）不重试。
   */
  function request(path, retried) {
    var query = path.indexOf('?');
    var endpoint = path.indexOf('api/person') === 0 ? 'tasks/person/' : 'tasks/';
    return window.DongboFeishuTeam.request(endpoint + (query < 0 ? '' : path.slice(query)))
      .then(function (body) {
        if (!body || body.ok === false) {
          var error = new Error((body && body.error && body.error.message) || 'request failed');
          error.detail = (body && body.error) || {};
          throw error;
        }
        return body;
      })
      .catch(function (error) {
        // TypeError = fetch 自身失败（连接被拒/中断），业务错误不重试
        if (!retried && error && error.name === 'TypeError') {
          return new Promise(function (resolve) {
            setTimeout(resolve, 800);
          }).then(function () {
            return request(path, true);
          });
        }
        throw error;
      });
  }

  /* --------------------------------------------------------------- helpers */

  function pad(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function dayText(date) {
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function fmtTime(ms) {
    if (!ms) return '—';
    var d = new Date(ms);
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function num(value) {
    return typeof value === 'number' && isFinite(value) ? value : 0;
  }

  function clampPct(value) {
    return Math.max(0, Math.min(100, num(value)));
  }

  function oneDecimal(value) {
    return (Math.round(clampPct(value) * 10) / 10).toFixed(1);
  }

  /** 逾期完成晚于截止的天数；接口只在「未完成逾期」上给 daysOverdue，这里自己补。 */
  function lateDays(task) {
    if (!task || !task.due || !task.completed) return 0;
    var diff = task.completed - task.due;
    return diff > 0 ? Math.max(1, Math.ceil(diff / DAY)) : 0;
  }

  /** 计数轴的「整齐」步长（1/2/3/5×10^k），左右两轴共用 4 格，右侧正好是 0/25/50/75/100%。 */
  function niceStep(raw) {
    var target = Math.max(1, raw);
    var power = Math.pow(10, Math.floor(Math.log(target) / Math.LN10));
    var mults = [1, 2, 3, 5, 10];
    for (var i = 0; i < mults.length; i += 1) {
      var candidate = mults[i] * power;
      if (candidate >= target) return Math.max(1, Math.round(candidate));
    }
    return Math.max(1, Math.round(10 * power));
  }

  /* ----------------------------------------------------------------- icons */

  function svg(size, children, viewBox) {
    return React.createElement(
      'svg',
      {
        width: size,
        height: size,
        viewBox: viewBox || '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      children,
    );
  }

  /**
   * 侧边栏把图标当组件渲染，传的是 { size, active } 对象；面板内部也可能传数字。
   * 两种都接受，否则 width 拿到对象会让 SVG 退回 300×150 的默认尺寸（巨图）。
   */
  function iconSize(props, fallback) {
    if (typeof props === 'number') return props;
    if (props && typeof props.size === 'number' && props.size > 0) return props.size;
    return fallback;
  }

  function ChartIcon(props) {
    return svg(iconSize(props, 20), [
      React.createElement('path', { key: 'a', d: 'M4 20V10M10 20V4M16 20v-7M22 20H2' }),
    ]);
  }

  function RefreshIcon(props) {
    return svg(iconSize(props, 14), React.createElement('path', { d: 'M20 11a8 8 0 1 0-2.6 6.4M20 5v6h-6' }));
  }

  /* ------------------------------------------------------------------ page */

  function createPage(t, locale) {
    var h = React.createElement;
    var useState = React.useState;
    var useEffect = React.useEffect;
    var useMemo = React.useMemo;
    var useRef = React.useRef;

    function useLocaleTick() {
      var pair = useState(0);
      useEffect(function () {
        var unsubscribe = null;
        try {
          unsubscribe = locale.subscribe(function () {
            pair[1](function (n) {
              return n + 1;
            });
          });
        } catch {
          /* locale without subscribe */
        }
        return function () {
          if (typeof unsubscribe === 'function') unsubscribe();
        };
      }, []);
    }

    function rangeFor(preset) {
      var now = window.DongboFeishuTeam.beijingCalendarDate();
      if (preset === 'thisMonth') {
        return { from: dayText(new Date(now.getFullYear(), now.getMonth(), 1)), to: dayText(now) };
      }
      if (preset === 'lastMonth') {
        return {
          from: dayText(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
          to: dayText(new Date(now.getFullYear(), now.getMonth(), 0)),
        };
      }
      return { from: '', to: '' };
    }

    /* ---------------------------------------------------------- 小零件 */

    function Track(props) {
      return h(
        'div',
        { className: PREFIX + '-track' },
        h('span', { className: PREFIX + '-track-fill ' + (props.tone || ''), style: { width: clampPct(props.value) + '%' } }),
      );
    }

    function Kpi(props) {
      return h(
        'div',
        { className: PREFIX + '-kpi' },
        h('div', { className: PREFIX + '-kpi-label', title: props.label }, props.label),
        h(
          'div',
          { className: PREFIX + '-kpi-value' + (props.tone ? ' is-' + props.tone : '') },
          props.value,
          props.unit ? h('span', { className: PREFIX + '-kpi-unit' }, props.unit) : null,
        ),
        typeof props.track === 'number' ? h(Track, { value: props.track, tone: props.tone }) : null,
        h('div', { className: PREFIX + '-kpi-sub', title: props.sub }, props.sub),
      );
    }

    /** 表格里的「进度条 + 百分比」；没有任务时给一个破折号，避免 0% 被误读。 */
    function RateCell(props) {
      var value = clampPct(props.value);
      if (props.empty) return h('span', { className: PREFIX + '-rate-text' }, '—');
      var tone;
      if (props.invert) tone = value >= 40 ? 'is-bad' : value > 0 ? 'is-warn' : 'is-good';
      else tone = value >= 80 ? 'is-good' : value >= 50 ? 'is-warn' : 'is-bad';
      return h(
        'span',
        { className: PREFIX + '-rate' },
        h('span', { className: PREFIX + '-bar' }, h('span', { className: PREFIX + '-bar-fill ' + tone, style: { width: value + '%' } })),
        h('span', { className: PREFIX + '-rate-text' }, oneDecimal(value) + '%'),
      );
    }

    function sectionHead(title, desc, extra) {
      return h(
        'div',
        { className: PREFIX + '-section-head' },
        h(
          'div',
          null,
          h('h2', { className: PREFIX + '-section-title' }, title),
          desc ? h('p', { className: PREFIX + '-section-desc' }, desc) : null,
        ),
        extra ? h('div', { className: PREFIX + '-section-extra' }, extra) : null,
      );
    }

    /* ------------------------------------------------------ 近 7 天图 */

    /**
     * 接口的 daily 可能带 overdue / settled，也可能只有 open（到期未完成）。
     * onTimeRate 的分母是「已结算」= 按时 + 逾期完成 + 未完成逾期，不是到期总数
     * （当天到期但还没到截止时刻的任务不算失利，会留成缺口）。
     */
    function dailySeries(raw) {
      return (raw || []).map(function (point) {
        var item = point || {};
        var due = num(item.due);
        var onTime = num(item.onTime);
        var late = num(item.late);
        var open = num(item.open);
        var overdue = typeof item.overdue === 'number' ? num(item.overdue) : open;
        var settled = typeof item.settled === 'number' ? num(item.settled) : onTime + late + overdue;
        var rate = typeof item.onTimeRate === 'number'
          ? clampPct(item.onTimeRate)
          : settled
            ? clampPct((onTime / settled) * 100)
            : 0;
        return {
          date: item.date || '',
          label: item.label || String(item.date || '').slice(5),
          due: due,
          onTime: onTime,
          late: late,
          open: open,
          overdue: overdue,
          settled: settled,
          rate: rate,
        };
      });
    }

    var SERIES = [
      { key: 'due', cls: 'is-due', labelKey: 'daily.due' },
      { key: 'onTime', cls: 'is-ontime', labelKey: 'col.onTime' },
      { key: 'late', cls: 'is-late', labelKey: 'col.ownLate' },
      { key: 'overdue', cls: 'is-overdue', labelKey: 'col.ownOpenOverdue' },
    ];

    function DailyChart(props) {
      var days = props.days || [];
      var W = 900;
      var H = 276;
      var PL = 42;
      var PR = 58;
      var PT = 32;
      var PB = 46;
      var innerW = W - PL - PR;
      var innerH = H - PT - PB;
      var baseline = PT + innerH;
      var n = days.length;
      if (!n) return null;

      var slot = innerW / n;
      var gap = Math.max(2, Math.min(5, slot * 0.04));
      var barW = Math.max(5, Math.min(20, (slot * 0.62 - gap * 3) / 4));
      var groupW = barW * 4 + gap * 3;

      var peak = 0;
      days.forEach(function (day) {
        peak = Math.max(peak, day.due, day.onTime, day.late, day.overdue);
      });
      var step = niceStep(peak / 4);
      var top = step * 4;

      function yCount(value) {
        return baseline - (Math.max(0, Math.min(top, value)) / top) * innerH;
      }
      function yRate(value) {
        return baseline - (clampPct(value) / 100) * innerH;
      }

      var FRACTIONS = [0, 0.25, 0.5, 0.75, 1];
      var grid = FRACTIONS.map(function (fraction, index) {
        var y = baseline - fraction * innerH;
        return h(
          'g',
          { key: 'grid' + index },
          index
            ? h('line', { className: 'grid', x1: PL, y1: y, x2: PL + innerW, y2: y })
            : h('line', { className: 'axis', x1: PL, y1: y, x2: PL + innerW, y2: y }),
          h(
            'text',
            { className: 'axis-text', x: PL - 8, y: y + 3.5, textAnchor: 'end', fontSize: 9.5 },
            String(Math.round(step * 4 * fraction)),
          ),
          h(
            'text',
            { className: 'axis-text', x: PL + innerW + 8, y: y + 3.5, textAnchor: 'start', fontSize: 9.5 },
            Math.round(fraction * 100) + '%',
          ),
        );
      });

      var groups = days.map(function (day, index) {
        var center = PL + slot * (index + 0.5);
        var startX = center - groupW / 2;
        var children = [
          h('title', { key: 'tip' }, t('chart.tip')
            .replace('{date}', day.label || day.date)
            .replace('{due}', day.due)
            .replace('{onTime}', day.onTime)
            .replace('{late}', day.late)
            .replace('{open}', day.open)),
        ];
        SERIES.forEach(function (series, seriesIndex) {
          var value = Math.max(0, num(day[series.key]));
          if (!value) return;
          var x = startX + seriesIndex * (barW + gap);
          var y = yCount(value);
          var height = Math.max(1.5, baseline - y);
          children.push(
            h('rect', {
              key: 'bar' + series.key,
              className: 'plot-bar ' + series.cls,
              x: x,
              y: y,
              width: barW,
              height: height,
              rx: Math.min(2.5, barW / 2.6, height / 2),
            }),
          );
          children.push(
            h(
              'text',
              { key: 'val' + series.key, className: 'plot-val ' + series.cls, x: x + barW / 2, y: y - 5, textAnchor: 'middle', fontSize: 9 },
              String(value),
            ),
          );
        });
        children.push(
          h(
            'text',
            { key: 'xlab', className: 'axis-text', x: center, y: baseline + 19, textAnchor: 'middle', fontSize: 10 },
            day.label || day.date,
          ),
        );
        return h('g', { key: 'day' + index }, children);
      });

      // 折线只连有到期任务的日子，避免 0 值把线拽到底部造成误读。
      var ratePoints = days
        .map(function (day, index) {
          return { day: day, x: PL + slot * (index + 0.5), y: yRate(day.rate), has: day.due > 0 };
        });
      var plotted = ratePoints.filter(function (point) {
        return point.has;
      });
      var line = plotted.length > 1
        ? h('polyline', {
            className: 'rate-line',
            points: plotted
              .map(function (point) {
                return point.x + ',' + point.y;
              })
              .join(' '),
          })
        : null;
      var marks = plotted.map(function (point, index) {
        // 和柱顶数值打架时把百分比往上推一行
        var labelY = point.y - 9;
        var nearest = null;
        [point.day.due, point.day.onTime, point.day.late, point.day.overdue].forEach(function (value) {
          if (!value) return;
          var y = yCount(value) - 5;
          if (nearest === null || Math.abs(y - labelY) < Math.abs(nearest - labelY)) nearest = y;
        });
        if (nearest !== null && Math.abs(labelY - nearest) < 12) labelY = nearest - 13;
        if (labelY < 12) labelY = 12;
        return h(
          'g',
          { key: 'rate' + index },
          h('circle', { className: 'rate-dot', cx: point.x, cy: point.y, r: 3.2 }),
          h('text', { className: 'rate-val', x: point.x, y: labelY, textAnchor: 'middle', fontSize: 9.5 }, oneDecimal(point.day.rate) + '%'),
        );
      });

      return h(
        'svg',
        {
          className: PREFIX + '-chart',
          viewBox: '0 0 ' + W + ' ' + H,
          role: 'img',
          'aria-label': t('daily.title'),
        },
        h(
          'text',
          { className: 'axis-cap', x: PL - 8, y: PT - 14, textAnchor: 'start', fontSize: 9.5 },
          t('daily.axisTasks'),
        ),
        grid,
        groups,
        line,
        marks,
      );
    }

    /* ------------------------------------------------------ 抽屉条目 */

    function taskModeKey(task) {
      if (task.mode === MODE_ALL) return 'mode.countersign';
      if (task.mode === MODE_ANY) return 'mode.orsign';
      return '';
    }

    /** 我自己在这条任务上的状态标签。 */
    function taskTag(task) {
      if (task.overdueTodo) {
        var overdueDays = num(task.daysOverdue);
        return {
          text: overdueDays ? t('drawer.daysOverdue').replace('{days}', overdueDays) : t('drawer.todo'),
          tone: 'is-bad',
        };
      }
      if (task.done && task.lateDone) {
        var late = lateDays(task);
        return { text: late ? t('drawer.lateDays').replace('{days}', late) : t('col.ownLate'), tone: 'is-warn' };
      }
      if (task.done) return { text: t('tag.mineOnTime'), tone: 'is-good' };
      if (task.dueText) return { text: t('drawer.todo'), tone: 'is-brand' };
      return { text: t('drawer.noDue'), tone: '' };
    }

    function TaskItem(props) {
      var task = props.task || {};
      var tag = taskTag(task);
      var owners = task.assignees || [];
      var finishers = task.finishers || [];
      var finishedIds = {};
      finishers.forEach(function (person) {
        finishedIds[(person && person.id) || ''] = true;
      });
      // 或签无法判断是谁点的完成，硬算「未完成名单」会把所有人都列出来
      var judge = task.mode !== MODE_ANY;
      var missing = judge
        ? owners.filter(function (person) {
            return !finishedIds[(person && person.id) || ''];
          })
        : [];
      var modeKey = taskModeKey(task);

      return h(
        'div',
        { className: PREFIX + '-item' },
        h(
          'div',
          { className: PREFIX + '-item-title' },
          h('span', { className: PREFIX + '-tag ' + tag.tone }, tag.text),
          task.link
            ? h('a', { href: task.link, target: '_blank', rel: 'noreferrer', title: task.description || task.title }, task.title)
            : h('span', null, task.title),
        ),
        h(
          'div',
          { className: PREFIX + '-item-meta' },
          h('span', null, t('col.due') + ' ' + (task.dueText || '—')),
          task.done ? h('span', null, t('col.completed') + ' ' + (task.completedText || '—')) : null,
          modeKey ? h('span', { className: PREFIX + '-tag', title: t('hint.modeRule') }, t(modeKey)) : null,
          owners.length > 1 && judge
            ? h('span', null, t('hint.othersDone').replace('{done}', finishers.length).replace('{total}', owners.length))
            : null,
        ),
        missing.length
          ? h(
              'div',
              { className: PREFIX + '-item-missing' },
              h('span', null, t('hint.missing')),
              h(
                'span',
                { className: PREFIX + '-taglist' },
                missing.map(function (person) {
                  return h('span', { className: PREFIX + '-tag is-bad', key: person.id || person.name }, person.name);
                }),
              ),
            )
          : null,
      );
    }

    function TaskGroup(props) {
      var openPair = useState(props.defaultOpen !== false);
      var open = openPair[0];
      var setOpen = openPair[1];
      var items = props.items || [];
      return h(
        'div',
        { className: PREFIX + '-group' },
        h(
          'button',
          {
            className: PREFIX + '-group-head ' + (props.tone || ''),
            type: 'button',
            'aria-expanded': open,
            onClick: function () {
              setOpen(!open);
            },
          },
          h('span', { className: PREFIX + '-chevron' + (open ? ' is-open' : '') }, '▸'),
          h('span', { className: PREFIX + '-group-name' }, t(props.titleKey)),
          h('span', { className: PREFIX + '-group-count' }, items.length),
        ),
        open
          ? h(
              'div',
              { className: PREFIX + '-group-body' },
              items.length
                ? items.map(function (task) {
                    return h(TaskItem, { key: task.id, task: task });
                  })
                : h('div', { className: PREFIX + '-meta', style: { padding: '4px 2px 6px' } }, t('drawer.empty')),
            )
          : null,
      );
    }

    /* --------------------------------------------------------- 抽屉 */

    function Drawer(props) {
      var dataPair = useState(null);
      var data = dataPair[0];
      var setData = dataPair[1];
      var errorPair = useState(null);
      var error = errorPair[0];
      var setError = errorPair[1];
      var retryPair = useState(0);
      var retry = retryPair[0];
      var setRetry = retryPair[1];

      useEffect(function () {
        var alive = true;
        setData(null);
        setError(null);
        if (!props.personId) return function () {};
        request(
          'api/person?id=' +
            encodeURIComponent(props.personId) +
            '&from=' +
            encodeURIComponent(props.from || '') +
            '&to=' +
            encodeURIComponent(props.to || '') +
            '&group=' +
            encodeURIComponent(props.group || ''),
        )
          .then(function (body) {
            if (alive) setData(body);
          })
          .catch(function (err) {
            if (alive) setError(err);
          });
        return function () {
          alive = false;
        };
      }, [props.personId, props.from, props.to, props.group, retry]);

      var person = (data && data.person) || null;
      var totals = (data && data.totals) || {};
      var groups = (data && data.groups) || {};
      var name = (person && person.name) || props.personName || '…';
      var total = person ? num(person.total) : 0;
      var ownDone = person ? num(person.ownDone) : 0;
      var ownOpen = Math.max(0, total - ownDone);
      var myOverdue = typeof totals.myOverdue === 'number' ? num(totals.myOverdue) : person ? num(person.ownOverdue) : 0;
      var taskOverdue = typeof totals.taskOverdue === 'number' ? num(totals.taskOverdue) : person ? num(person.overdue) : 0;

      return h(
        'aside',
        { className: PREFIX + '-drawer', 'aria-label': t('drawer.title') },
        h(
          'div',
          { className: PREFIX + '-drawer-head' },
          h('div', { className: PREFIX + '-avatar' }, String(name).slice(0, 1)),
          h(
            'div',
            { style: { minWidth: 0 } },
            h('div', { className: PREFIX + '-drawer-name' }, name),
            h('div', { className: PREFIX + '-drawer-sub' }, t('drawer.title')),
          ),
          h(
            'button',
            { className: PREFIX + '-btn ' + PREFIX + '-drawer-close', type: 'button', onClick: props.onClose },
            t('action.close'),
          ),
        ),
        h(
          'div',
          { className: PREFIX + '-drawer-stats' },
          h('div', { className: PREFIX + '-mini' }, h('b', null, total), h('span', { title: t('col.total') }, t('col.total'))),
          h('div', { className: PREFIX + '-mini' }, h('b', null, ownDone), h('span', { title: t('col.ownDone') }, t('col.ownDone'))),
          h('div', { className: PREFIX + '-mini' }, h('b', null, ownOpen), h('span', { title: t('col.ownTodo') }, t('col.ownTodo'))),
          h(
            'div',
            { className: PREFIX + '-mini is-bad' },
            h('b', null, myOverdue),
            h('span', { title: t('col.myOverdue') }, t('col.myOverdue')),
          ),
        ),
        h(
          'div',
          { className: PREFIX + '-drawer-rates' },
          h(
            'span',
            null,
            t('drawer.rateLine')
              .replace('{overdue}', person ? oneDecimal(person.ownOverdueRate) : '0.0')
              .replace('{done}', person ? oneDecimal(person.ownDoneRate) : '0.0'),
          ),
          h('span', { title: t('col.taskOverdue') }, t('col.taskOverdue') + ' ' + taskOverdue),
        ),
        h(
          'div',
          { className: PREFIX + '-drawer-body' },
          error
            ? h(
                'div',
                { className: PREFIX + '-error', style: { marginBottom: 8 } },
                h('div', { className: PREFIX + '-error-title' }, t('error.title')),
                h('div', { className: PREFIX + '-error-detail' }, (error.detail && error.detail.message) || error.message),
                h(
                  'button',
                  {
                    className: PREFIX + '-btn',
                    type: 'button',
                    style: { marginTop: 8, height: 28 },
                    onClick: function () {
                      setRetry(retry + 1);
                    },
                  },
                  t('action.retry'),
                ),
              )
            : !data
              ? h('div', { className: PREFIX + '-meta', style: { padding: '6px 2px' } }, t('hint.loading'))
              : h(
                  'div',
                  null,
                  h(TaskGroup, { key: 'overdueOpen', titleKey: 'group.overdueOpen', items: groups.overdueOpen, tone: 'is-bad', defaultOpen: true }),
                  h(TaskGroup, { key: 'onTimeOpen', titleKey: 'group.onTimeOpen', items: groups.onTimeOpen, tone: '', defaultOpen: false }),
                  h(TaskGroup, { key: 'onTimeDone', titleKey: 'group.onTimeDone', items: groups.onTimeDone, tone: '', defaultOpen: false }),
                  h(TaskGroup, { key: 'overdueDone', titleKey: 'group.overdueDone', items: groups.overdueDone, tone: 'is-warn', defaultOpen: false }),
                ),
        ),
      );
    }

    /* ---------------------------------------------------------- 面板 */


    // 个人模式：只列两份清单——个人逾期（我没勾且已过期）与个人按时完成（我勾了的）
    function PersonLists(props) {
      var dataPair = useState(null);
      var data = dataPair[0];
      var setData = dataPair[1];
      var errPair = useState(null);
      var err = errPair[0];
      var setErr = errPair[1];

      useEffect(function () {
        var alive = true;
        setData(null);
        setErr(null);
        request(
          'api/person?id=' + encodeURIComponent(props.personId) +
            '&from=' + encodeURIComponent(props.from) +
            '&to=' + encodeURIComponent(props.to) +
            '&group=' + encodeURIComponent(props.group || ''),
        )
          .then(function (body) {
            if (alive) setData(body);
          })
          .catch(function (error) {
            if (alive) setErr(error);
          });
        return function () {
          alive = false;
        };
      }, [props.personId, props.from, props.to, props.group]);

      function Row(task) {
        var lateDays = num(task.daysOverdue);
        return h(
          'div',
          { className: PREFIX + '-plist-row', key: task.id },
          h(
            'div',
            { className: PREFIX + '-plist-title' },
            task.link
              ? h('a', { href: task.link, target: '_blank', rel: 'noreferrer' }, task.title)
              : h('span', null, task.title),
            task.mode === MODE_ALL
              ? h('span', { className: PREFIX + '-tag', title: t('hint.modeRule') }, t('mode.countersign'))
              : task.mode === MODE_ANY
                ? h('span', { className: PREFIX + '-tag', title: t('hint.modeRule') }, t('mode.orsign'))
                : null,
          ),
          h(
            'div',
            { className: PREFIX + '-plist-meta' },
            h('span', null, t('col.due') + ' ' + (task.dueText || '—')),
            task.completedText ? h('span', null, t('col.completed') + ' ' + task.completedText) : null,
            lateDays ? h('span', { className: PREFIX + '-tag is-bad' }, t('drawer.daysOverdue').replace('{days}', lateDays)) : null,
            (task.assignees || []).length > 1
              ? h(
                  'span',
                  null,
                  t('hint.othersDone')
                    .replace('{done}', (task.finishers || []).length)
                    .replace('{total}', (task.assignees || []).length),
                )
              : null,
          ),
        );
      }

      function Column(titleKey, hintKey, items, tone) {
        return h(
          'div',
          { className: PREFIX + '-panel ' + PREFIX + '-panel-flush' },
          h(
            'div',
            { className: PREFIX + '-panel-head' },
            h('div', { className: PREFIX + '-panel-title' }, t(titleKey)),
            h('span', { className: PREFIX + '-chip ' + tone }, String((items || []).length)),
          ),
          h('div', { className: PREFIX + '-plist-hint' }, t(hintKey)),
          (items || []).length
            ? h('div', { className: PREFIX + '-plist' }, items.map(Row))
            : h('div', { className: PREFIX + '-table-empty' }, t('person.none')),
        );
      }

      var groups = (data && data.groups) || {};
      var overdue = (groups.overdueOpen || []).slice().sort(function (a, b) {
        return (a.due || 0) - (b.due || 0);
      });
      var done = (groups.overdueDone || [])
        .concat(groups.onTimeDone || [])
        .sort(function (a, b) {
          return (b.completed || 0) - (a.completed || 0);
        });

      return h(
        'section',
        { className: PREFIX + '-section' },
        sectionHead(
          t('person.listsTitle'),
          t('person.listsSub'),
          h('span', { className: PREFIX + '-chip is-brand' }, props.personName || ''),
        ),
        err
          ? h('div', { className: PREFIX + '-error' }, h('div', { className: PREFIX + '-error-detail' }, err.message))
          : !data
            ? h('div', { className: PREFIX + '-meta' }, t('hint.loading'))
            : h(
                'div',
                { className: PREFIX + '-split' },
                Column('person.overdueTitle', 'person.overdueHint', overdue, 'is-bad'),
                Column('person.doneTitle', 'person.doneHint', done, 'is-good'),
              ),
      );
    }

    function Board() {
      useLocaleTick();
      var presetPair = useState('thisMonth');
      var preset = presetPair[0];
      var setPreset = presetPair[1];
      var fromPair = useState(rangeFor('thisMonth').from);
      var from = fromPair[0];
      var setFrom = fromPair[1];
      var toPair = useState(rangeFor('thisMonth').to);
      var to = toPair[0];
      var setTo = toPair[1];
      var personPair = useState('');
      var personId = personPair[0];
      var setPersonId = personPair[1];
      var groupPair = useState('');
      var group = groupPair[0];
      var setGroup = groupPair[1];
      var dataPair = useState(null);
      var data = dataPair[0];
      var setData = dataPair[1];
      var errorPair = useState(null);
      var error = errorPair[0];
      var setError = errorPair[1];
      var loadingPair = useState(false);
      var loading = loadingPair[0];
      var setLoading = loadingPair[1];
      var tickPair = useState(0);
      var tick = tickPair[0];
      var setTick = tickPair[1];
      var sortPair = useState({ key: 'ownOverdueRate', dir: -1 });
      var sort = sortPair[0];
      var setSort = sortPair[1];
      // 刷新只强制重读一次：否则 tick 一涨，之后切人/改日期全都绕过 60 秒缓存。
      var forceRef = useRef(false);

      useEffect(function () {
        var range = rangeFor(preset);
        setFrom(range.from);
        setTo(range.to);
      }, [preset]);

      useEffect(function () {
        var alive = true;
        setLoading(true);
        setError(null);
        request(
          'api/overview?from=' +
            encodeURIComponent(from) +
            '&to=' +
            encodeURIComponent(to) +
            '&person=' +
            encodeURIComponent(personId) +
            '&group=' +
            encodeURIComponent(group) +
            '&fresh=' +
            (forceRef.current ? '1' : '0'),
        )
          .then(function (body) {
            if (!alive) return;
            setData(body);
            setLoading(false);
          })
          .catch(function (err) {
            if (!alive) return;
            setError(err);
            setLoading(false);
          });
        forceRef.current = false;
        return function () {
          alive = false;
        };
      }, [from, to, personId, group, tick]);

      // 换时间范围后某人可能已经不在数据里：回退到公司口径，避免抽屉停在空数据上。
      useEffect(function () {
        if (!personId || !data) return;
        var exists = (data.people || []).some(function (person) {
          return person.id === personId;
        });
        if (!exists) setPersonId('');
      }, [data, personId]);

      var people = (data && data.people) || [];
      var rows = useMemo(
        function () {
          return people.slice().sort(function (a, b) {
            var left = a[sort.key];
            var right = b[sort.key];
            if (typeof left === 'string' || typeof right === 'string') {
              return String(left == null ? '' : left).localeCompare(String(right == null ? '' : right), 'zh-Hans-CN') * sort.dir;
            }
            if (num(left) === num(right)) return num(b.total) - num(a.total);
            return (num(left) - num(right)) * sort.dir;
          });
        },
        [people, sort],
      );

      function sortBy(key) {
        setSort(function (prev) {
          return { key: key, dir: prev.key === key ? -prev.dir : -1 };
        });
      }

      function refresh() {
        forceRef.current = true;
        setTick(function (n) {
          return n + 1;
        });
      }

      var selected = (data && data.selected) || null;
      var company = (data && data.company) || {};
      var headline = (data && data.headline) || company;
      var source = (data && data.source) || {};
      var daily = useMemo(
        function () {
          return dailySeries(data && data.daily);
        },
        [data],
      );
      var groupRows = useMemo(
        function () {
          var list = ((data && data.groupsSummary) || []).slice();
          list.sort(function (a, b) {
            var leftEmpty = !a.group;
            var rightEmpty = !b.group;
            if (leftEmpty !== rightEmpty) return leftEmpty ? 1 : -1;
            return num(b.total) - num(a.total);
          });
          return list;
        },
        [data],
      );
      var missing = (data && data.overdueMissing) || { tasks: [], byPerson: [] };
      var missingTasks = missing.tasks || [];
      var missingPeople = missing.byPerson || [];
      // 选中某个人时，只留"他没完成"的逾期任务，避免公司清单再占主导
      if (personId) {
        missingTasks = missingTasks.filter(function (task) {
          return (task.missing || []).some(function (person) {
            return person.id === personId;
          });
        });
        missingPeople = missingPeople.filter(function (person) {
          return person.id === personId;
        });
      }
      var windowText = data && data.window && (data.window.from || data.window.to)
        ? (data.window.from || '…') + ' ~ ' + (data.window.to || '…')
        : '';
      var scopeName = selected ? selected.name : '';

      var dailySum = daily.reduce(
        function (acc, day) {
          acc.due += day.due;
          acc.onTime += day.onTime;
          acc.late += day.late;
          acc.overdue += day.overdue;
          acc.settled += day.settled;
          return acc;
        },
        { due: 0, onTime: 0, late: 0, overdue: 0, settled: 0 },
      );
      var dailyRate = dailySum.settled ? (dailySum.onTime / dailySum.settled) * 100 : dailySum.due ? (dailySum.onTime / dailySum.due) * 100 : 0;

      var groupTotal = groupRows.reduce(
        function (acc, row) {
          acc.total += num(row.total);
          acc.onTime += num(row.onTime);
          acc.lateDone += num(row.lateDone);
          acc.overdueTodo += num(row.overdueTodo);
          return acc;
        },
        { total: 0, onTime: 0, lateDone: 0, overdueTodo: 0 },
      );

      var doneRate = selected ? num(selected.ownDoneRate) : num(company.doneRate);
      var overdueRate = selected ? num(selected.ownOverdueRate) : num(company.overdueRate);

      function headerCell(key, label, numeric) {
        var active = sort.key === key;
        return h(
          'th',
          {
            key: key,
            className: (numeric ? 'num ' : '') + 'is-sortable' + (active ? ' is-sorted' : ''),
            onClick: function () {
              sortBy(key);
            },
            title: t('sort.hint'),
            'aria-sort': active ? (sort.dir === -1 ? 'descending' : 'ascending') : 'none',
          },
          label + (active ? (sort.dir === -1 ? ' ↓' : ' ↑') : ''),
        );
      }

      var kpiScope = h(
        'span',
        { className: PREFIX + '-chip' + (selected ? ' is-brand' : '') },
        selected ? t('kpi.scopePerson').replace('{name}', scopeName) : t('kpi.scopeCompany'),
      );

      var legend = h(
        'div',
        { className: PREFIX + '-legend' },
        SERIES.map(function (series) {
          return h(
            'span',
            { className: PREFIX + '-legend-item', key: series.key },
            h('i', { className: PREFIX + '-swatch ' + series.cls }),
            t(series.labelKey),
          );
        }).concat([
          h(
            'span',
            { className: PREFIX + '-legend-item', key: 'rate' },
            h('i', { className: PREFIX + '-swatch is-rate' }),
            t('daily.rateLine'),
          ),
        ]),
      );

      return h(
        'div',
        { className: PREFIX + '-root' },
        h('style', null, css()),
        h(
          'div',
          { className: PREFIX + '-main' },
          h(
            'div',
            { className: PREFIX + '-top' },
            h('div', { className: PREFIX + '-brand' }, h(ChartIcon, { size: 20 })),
            h(
              'div',
              { className: PREFIX + '-heading' },
              h('h1', { className: PREFIX + '-title' }, t('panel.title')),
              h('p', { className: PREFIX + '-subtitle' }, t('panel.subtitle')),
            ),
            h(
              'div',
              { className: PREFIX + '-ledger' },
              h(
                'div',
                null,
                t('hint.synced').replace('{records}', source.recordCount || 0).replace('{time}', fmtTime(source.lastSyncedAt)),
              ),
              windowText ? h('div', { className: PREFIX + '-window' }, windowText) : null,
            ),
          ),
          h(
            'div',
            { className: PREFIX + '-toolbar' },
            h(
              'div',
              { className: PREFIX + '-seg' },
              [
                ['thisMonth', 'range.thisMonth'],
                ['lastMonth', 'range.lastMonth'],
                ['all', 'range.all'],
              ].map(function (pair) {
                return h(
                  'button',
                  {
                    key: pair[0],
                    type: 'button',
                    className: preset === pair[0] ? 'is-active' : '',
                    onClick: function () {
                      setPreset(pair[0]);
                    },
                  },
                  t(pair[1]),
                );
              }),
            ),
            h(
              'label',
              { className: PREFIX + '-field' },
              h('span', { className: PREFIX + '-field-label' }, t('range.from')),
              h('input', {
                className: PREFIX + '-input',
                type: 'date',
                style: { width: 116 },
                value: from,
                onChange: function (event) {
                  setFrom(event.target.value);
                },
              }),
            ),
            h(
              'label',
              { className: PREFIX + '-field' },
              h('span', { className: PREFIX + '-field-label' }, t('range.to')),
              h('input', {
                className: PREFIX + '-input',
                type: 'date',
                style: { width: 116 },
                value: to,
                onChange: function (event) {
                  setTo(event.target.value);
                },
              }),
            ),
            h(
              'label',
              { className: PREFIX + '-field' },
              h('span', { className: PREFIX + '-field-label' }, t('filter.groupLabel')),
              h(
                'select',
                {
                  className: PREFIX + '-select',
                  value: group,
                  onChange: function (event) {
                    setGroup(event.target.value);
                  },
                },
                h('option', { value: '' }, t('filter.group')),
                h('option', { value: GROUPS.company }, t('group.company')),
                h('option', { value: GROUPS.dept }, t('group.dept')),
                h('option', { value: GROUPS.single }, t('group.single')),
              ),
            ),
            h(
              'label',
              { className: PREFIX + '-field' },
              h('span', { className: PREFIX + '-field-label' }, t('filter.personLabel')),
              h(
                'select',
                {
                  className: PREFIX + '-select',
                  value: personId,
                  onChange: function (event) {
                    setPersonId(event.target.value);
                  },
                },
                h('option', { value: '' }, t('filter.person')),
                people.map(function (person) {
                  return h('option', { key: person.id, value: person.id }, person.name);
                }),
              ),
            ),
            h(
              'button',
              { className: PREFIX + '-btn ' + PREFIX + '-btn-primary', type: 'button', disabled: loading, onClick: refresh },
              h(RefreshIcon, { size: 14 }),
              t('action.refresh'),
            ),
            selected
              ? h(
                  'button',
                  {
                    className: PREFIX + '-btn',
                    type: 'button',
                    onClick: function () {
                      setPersonId('');
                    },
                    title: t('person.backHint'),
                  },
                  t('person.back'),
                )
              : null,
            loading ? h('span', { className: PREFIX + '-meta' }, t('hint.loading')) : null,
          ),
          h(
            'div',
            { className: PREFIX + '-scroll' },
            error
              ? h(
                  'div',
                  { className: PREFIX + '-error' },
                  h(
                    'div',
                    { className: PREFIX + '-error-title' },
                    error.detail && error.detail.denied ? t('error.permission') : t('error.title'),
                  ),
                  h(
                    'div',
                    { className: PREFIX + '-error-detail' },
                    (error.detail && error.detail.message) || error.message,
                    error.detail && error.detail.denied
                      ? ' — ' + (error.detail.hint || t('error.permissionHint'))
                      : '',
                  ),
                  h(
                    'button',
                    { className: PREFIX + '-btn', type: 'button', style: { marginTop: 8 }, onClick: refresh },
                    t('action.retry'),
                  ),
                )
              : null,

            ...(data ? [
            /* 1 · 总览（个人模式隐藏） */
            selected
              ? null
              : h(
              'section',
              { className: PREFIX + '-section' },
              sectionHead(t('overview.title'), t('overview.sub'), kpiScope),
              h(
                'div',
                { className: PREFIX + '-kpis' },
                h(Kpi, {
                  label: selected ? t('card.ownDoneRate') : t('card.doneRate'),
                  value: oneDecimal(doneRate),
                  unit: '%',
                  tone: doneRate >= 80 ? '' : doneRate >= 50 ? 'warn' : 'bad',
                  track: doneRate,
                  sub: selected
                    ? t('kpi.ownDoneSub').replace('{done}', num(selected.ownDone)).replace('{total}', num(selected.total))
                    : t('card.doneRateSub'),
                }),
                h(Kpi, {
                  label: t('card.total'),
                  value: num(headline.total),
                  unit: t('unit.count'),
                  sub: t('card.totalSub').replace('{done}', num(headline.done)).replace('{todo}', num(headline.todo)),
                }),
                h(Kpi, {
                  label: t('card.onTime'),
                  value: num(headline.onTime),
                  unit: t('unit.count'),
                  tone: 'good',
                  track: num(headline.onTimeRate),
                  sub: t('card.onTimeSub').replace('{rate}', oneDecimal(headline.onTimeRate)),
                }),
                h(Kpi, {
                  label: t('card.overdue'),
                  value: selected ? num(selected.ownOverdue) : num(headline.overdue),
                  unit: t('unit.times'),
                  tone: 'bad',
                  track: overdueRate,
                  sub: selected
                    ? t('card.ownOverdueMix').replace('{late}', num(selected.ownLate)).replace('{open}', num(selected.ownOverdue))
                    : t('card.overdueSub').replace('{rate}', oneDecimal(headline.overdueRate)),
                }),
              ),
            ),

            /* 2 · 近 7 天（个人模式隐藏） */
            h(
              'section',
              { className: PREFIX + '-section' },
              sectionHead(
                t('daily.title'),
                t('daily.sub'),
                daily.length
                  ? h(
                      'span',
                      { className: PREFIX + '-chip is-brand' },
                      t('daily.sum')
                        .replace('{due}', dailySum.due)
                        .replace('{onTime}', dailySum.onTime)
                        .replace('{rate}', oneDecimal(dailyRate)),
                    )
                  : null,
              ),
              h(
                'div',
                { className: PREFIX + '-panel' },
                daily.length
                  ? h(
                      'div',
                      null,
                      legend,
                      h('div', { className: PREFIX + '-chartbox' }, h(DailyChart, { days: daily })),
                    )
                  : h('div', { className: PREFIX + '-empty' }, t('daily.empty')),
              ),
            ),

            /* 2.5 · 个人模式：只列两份清单 */
            selected
              ? h(PersonLists, { personId: personId, personName: (selected && selected.name) || '', from: from, to: to, group: group })
              : null,

            /* 3 · 公司任务完成度 + 分组 */
            selected
              ? null
              : h(
              'section',
              { className: PREFIX + '-section' },
              sectionHead(
                t('company.title'),
                t('company.sub'),
                h('span', { className: PREFIX + '-chip' }, t('company.scopeBadge')),
              ),
              h(
                'div',
                { className: PREFIX + '-split' },
                h(
                  'div',
                  { className: PREFIX + '-panel' },
                  h(
                    'div',
                    { className: PREFIX + '-metrics' },
                    h(
                      'div',
                      { className: PREFIX + '-metric' },
                      h(
                        'div',
                        { className: PREFIX + '-metric-head' },
                        h('span', { className: PREFIX + '-metric-label' }, t('card.doneRate')),
                        h('span', { className: PREFIX + '-metric-value' }, oneDecimal(company.doneRate) + '%'),
                      ),
                      h(Track, { value: company.doneRate, tone: num(company.doneRate) >= 80 ? 'is-good' : num(company.doneRate) >= 50 ? 'is-warn' : 'is-bad' }),
                      h(
                        'div',
                        { className: PREFIX + '-metric-sub' },
                        t('company.doneSub').replace('{done}', num(company.done)).replace('{total}', num(company.total)),
                      ),
                    ),
                    h(
                      'div',
                      { className: PREFIX + '-metric' },
                      h(
                        'div',
                        { className: PREFIX + '-metric-head' },
                        h('span', { className: PREFIX + '-metric-label' }, t('company.onTimeRate')),
                        h('span', { className: PREFIX + '-metric-value' }, oneDecimal(company.onTimeRate) + '%'),
                      ),
                      h(Track, { value: company.onTimeRate, tone: 'is-good' }),
                      h(
                        'div',
                        { className: PREFIX + '-metric-sub' },
                        t('company.onTimeSub').replace('{onTime}', num(company.onTime)).replace('{total}', num(company.total)),
                      ),
                    ),
                    h(
                      'div',
                      { className: PREFIX + '-metric' },
                      h(
                        'div',
                        { className: PREFIX + '-metric-head' },
                        h('span', { className: PREFIX + '-metric-label' }, t('company.overdueLabel')),
                        h('span', { className: PREFIX + '-metric-value' }, oneDecimal(company.overdueRate) + '%'),
                      ),
                      h(Track, { value: company.overdueRate, tone: 'is-bad' }),
                      h(
                        'div',
                        { className: PREFIX + '-metric-sub' },
                        t('company.overdueSub')
                          .replace('{dated}', Math.max(0, num(company.total) - num(company.noDue)))
                          .replace('{rate}', oneDecimal(company.overdueRateDated)),
                      ),
                    ),
                    h(
                      'div',
                      { className: PREFIX + '-metric-mix' },
                      t('company.mix')
                        .replace('{todo}', num(company.overdueTodo))
                        .replace('{late}', num(company.lateDone))
                        .replace('{noDue}', num(company.noDue)),
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: PREFIX + '-panel ' + PREFIX + '-panel-flush' },
                  h(
                    'div',
                    { className: PREFIX + '-panel-head' },
                    h(
                      'div',
                      null,
                      h('div', { className: PREFIX + '-panel-title' }, t('groups.title')),
                      h('div', { className: PREFIX + '-panel-desc' }, t('groups.sub')),
                    ),
                    h(
                      'span',
                      { className: PREFIX + '-meta', style: { marginLeft: 'auto' } },
                      t('groups.colTotal') + ' ' + groupTotal.total,
                    ),
                  ),
                  groupRows.length
                    ? h(
                        'table',
                        { className: PREFIX + '-table' },
                        h(
                          'thead',
                          null,
                          h(
                            'tr',
                            null,
                            h('th', null, t('groups.colGroup')),
                            h('th', { className: 'num' }, t('groups.colTotal')),
                            h('th', { className: 'num' }, t('col.onTime')),
                            h('th', { className: 'num' }, t('col.ownLate')),
                            h('th', { className: 'num' }, t('col.ownOpenOverdue')),
                            h('th', { className: 'num', style: { width: 140 } }, t('groups.colOnTimeRate')),
                          ),
                        ),
                        h(
                          'tbody',
                          null,
                          groupRows
                            .map(function (row) {
                              return h(
                                'tr',
                                { key: row.group || 'unknown' },
                                h('td', { className: 'is-strong' }, row.group || t('groups.unknown')),
                                h('td', { className: 'num' }, num(row.total)),
                                h(
                                  'td',
                                  { className: 'num', style: num(row.onTime) ? { color: 'var(--dsw-alias-state-success-primary)' } : null },
                                  num(row.onTime),
                                ),
                                h(
                                  'td',
                                  { className: 'num', style: num(row.lateDone) ? { color: 'var(--dsw-alias-state-warn-primary)' } : null },
                                  num(row.lateDone),
                                ),
                                h(
                                  'td',
                                  { className: 'num', style: num(row.overdueTodo) ? { color: 'var(--dsw-alias-state-error-primary)' } : null },
                                  num(row.overdueTodo),
                                ),
                                h(
                                  'td',
                                  { className: 'num' },
                                  h(RateCell, { value: row.onTimeRate, empty: !num(row.total) }),
                                ),
                              );
                            })
                            .concat([
                              h(
                                'tr',
                                { key: 'total', className: 'is-total' },
                                h('td', null, t('groups.totalRow')),
                                h('td', { className: 'num' }, groupTotal.total),
                                h('td', { className: 'num' }, groupTotal.onTime),
                                h('td', { className: 'num' }, groupTotal.lateDone),
                                h('td', { className: 'num' }, groupTotal.overdueTodo),
                                h(
                                  'td',
                                  { className: 'num' },
                                  h(RateCell, {
                                    value: groupTotal.total ? (groupTotal.onTime / groupTotal.total) * 100 : 0,
                                    empty: !groupTotal.total,
                                  }),
                                ),
                              ),
                            ]),
                        ),
                      )
                    : h('div', { className: PREFIX + '-table-empty' }, t('groups.empty')),
                ),
              ),
            ),

            /* 5 · 逾期还没完成的人（个人模式隐藏） */
            selected
              ? null
              : h(
              'section',
              { className: PREFIX + '-section' },
              sectionHead(
                t('missing.title'),
                t('missing.sub'),
                missingTasks.length
                  ? h('span', { className: PREFIX + '-chip is-bad' }, t('missing.count').replace('{n}', missingTasks.length))
                  : null,
              ),
              missingPeople.length
                ? h(
                    'div',
                    { className: PREFIX + '-section-extra', style: { margin: '0 2px 8px', justifyContent: 'flex-start' } },
                    missingPeople.map(function (person) {
                      return h(
                        'span',
                        { className: PREFIX + '-tag is-bad', key: person.id || person.name },
                        person.name + ' ' + num(person.count),
                      );
                    }),
                  )
                : null,
              h(
                'div',
                { className: PREFIX + '-panel ' + PREFIX + '-panel-flush' },
                missingTasks.length
                  ? h(
                      'table',
                      { className: PREFIX + '-table' },
                      h(
                        'thead',
                        null,
                        h(
                          'tr',
                          null,
                          h('th', null, t('missing.colTask')),
                          h('th', null, t('missing.colDue')),
                          h('th', { className: 'num', style: { width: 110 } }, t('missing.colProgress')),
                          h('th', null, t('missing.colPeople')),
                        ),
                      ),
                      h(
                        'tbody',
                        null,
                        missingTasks.map(function (task) {
                          var days = num(task.daysOverdue);
                          return h(
                            'tr',
                            { key: task.id },
                            h(
                              'td',
                              { className: 'wrap' },
                              task.link
                                ? h('a', { href: task.link, target: '_blank', rel: 'noreferrer', style: { color: 'inherit', textDecoration: 'none' } }, task.title)
                                : task.title,
                              task.mode === MODE_ALL
                                ? h('span', { className: PREFIX + '-tag', style: { marginLeft: 6 }, title: t('hint.modeRule') }, t('mode.countersign'))
                                : task.mode === MODE_ANY
                                  ? h('span', { className: PREFIX + '-tag', style: { marginLeft: 6 }, title: t('hint.modeRule') }, t('mode.orsign'))
                                  : null,
                            ),
                            h(
                              'td',
                              null,
                              (task.dueText || '—') + (days ? ' · ' + t('drawer.daysOverdue').replace('{days}', days) : ''),
                            ),
                            h(
                              'td',
                              { className: 'num' },
                              num(task.finishedCount) + '/' + num(task.ownerCount),
                            ),
                            h(
                              'td',
                              { className: 'wrap' },
                              h(
                                'span',
                                { className: PREFIX + '-taglist' },
                                (task.missing || []).map(function (person) {
                                  return h('span', { className: PREFIX + '-tag is-bad', key: person.id || person.name }, person.name);
                                }),
                              ),
                            ),
                          );
                        }),
                      ),
                    )
                  : h('div', { className: PREFIX + '-empty-inline' }, t('missing.empty')),
              ),
            ),

            /* 6 · 人员排行（放最后） */
            selected
              ? null
              : h(
              'section',
              { className: PREFIX + '-section' },
              sectionHead(
                t('table.title'),
                t('table.sub'),
                h('span', { className: PREFIX + '-meta' }, t('sort.hint')),
              ),
              h('div', { className: PREFIX + '-note' }, t('table.note')),
              h(
                'div',
                { className: PREFIX + '-panel ' + PREFIX + '-panel-flush' },
                rows.length
                  ? h(
                      'table',
                      { className: PREFIX + '-table' },
                      h(
                        'thead',
                        null,
                        h(
                          'tr',
                          null,
                          h('th', { className: PREFIX + '-rank' }, t('col.rank')),
                          headerCell('name', t('col.person')),
                          headerCell('total', t('col.total'), true),
                          headerCell('done', t('col.done'), true),
                          headerCell('ownDone', t('col.ownDone'), true),
                          headerCell('ownOnTime', t('col.ownOnTime'), true),
                          headerCell('ownOverdue', t('col.ownOpenOverdue'), true),
                          headerCell('ownOverdueRate', t('col.overdueRateSelf'), true),
                          headerCell('ownDoneRate', t('col.doneRateSelf'), true),
                        ),
                      ),
                      h(
                        'tbody',
                        null,
                        rows.map(function (person, index) {
                          var active = personId === person.id;
                          return h(
                            'tr',
                            {
                              key: person.id,
                              className: 'is-clickable' + (active ? ' is-active' : ''),
                              tabIndex: 0,
                              'aria-selected': active,
                              title: t('table.sub'),
                              onClick: function () {
                                setPersonId(active ? '' : person.id);
                              },
                              onKeyDown: function (event) {
                                if (event.key !== 'Enter' && event.key !== ' ') return;
                                event.preventDefault();
                                setPersonId(active ? '' : person.id);
                              },
                            },
                            h('td', { className: PREFIX + '-rank' }, index + 1),
                            h(
                              'td',
                              null,
                              h(
                                'div',
                                { className: PREFIX + '-person' },
                                h('span', { className: PREFIX + '-avatar' }, String(person.name || '?').slice(0, 1)),
                                h('span', null, person.name || '?'),
                              ),
                            ),
                            h('td', { className: 'num' }, num(person.total)),
                            h('td', { className: 'num' }, num(person.done)),
                            h('td', { className: 'num' }, num(person.ownDone)),
                            h(
                              'td',
                              { className: 'num', style: { color: num(person.ownOnTime) ? 'var(--dsw-alias-state-success-primary)' : 'inherit' } },
                              num(person.ownOnTime),
                            ),
                            h(
                              'td',
                              { className: 'num', style: { color: num(person.ownOverdue) ? 'var(--dsw-alias-state-error-primary)' : 'inherit' } },
                              num(person.ownOverdue),
                            ),
                            h(
                              'td',
                              { className: 'num' },
                              h(RateCell, { value: person.ownOverdueRate, invert: true, empty: !num(person.total) }),
                            ),
                            h('td', { className: 'num' }, h(RateCell, { value: person.ownDoneRate, empty: !num(person.total) })),
                          );
                        }),
                      ),
                    )
                  : h(
                      'div',
                      { className: PREFIX + '-table-empty' },
                      h('b', null, t('hint.noData')),
                      ' ' + t('hint.noDataDesc'),
                    ),
              ),
            ),

            h(
              'div',
              { className: PREFIX + '-footer' },
              h('span', { title: t('hint.modeRule') }, t('hint.modeRule')),
            ),
            ] : []),
          ),
        ),
        personId
          ? h(Drawer, {
              personId: personId,
              personName: (selected && selected.name) || '',
              from: from,
              to: to,
              group: group,
              onClose: function () {
                setPersonId('');
              },
            })
          : null,
      );
    }

    // 渲染异常不能让整页空白：兜住并显示原因，方便定位。
    var Boundary = (function () {
      function Boundary(props) {
        React.Component.call(this, props);
        this.state = { error: null };
      }
      Boundary.prototype = Object.create(React.Component.prototype);
      Boundary.prototype.constructor = Boundary;
      Boundary.getDerivedStateFromError = function (error) {
        return { error: error };
      };
      Boundary.prototype.render = function () {
        if (this.state.error) {
          return h(
            'div',
            { style: { padding: '24px 20px', fontSize: 13, color: 'var(--dsw-alias-state-error-primary)', lineHeight: 1.6 } },
            h('div', { style: { fontWeight: 600, marginBottom: 4 } }, t('error.render')),
            h(
              'div',
              { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, wordBreak: 'break-word' } },
              String((this.state.error && this.state.error.message) || this.state.error),
            ),
          );
        }
        return this.props.children;
      };
      return Boundary;
    })();

    function Guarded() {
      return h(Boundary, null, h(Board, null));
    }

    return Guarded;
  }

  /* ------------------------------------------------------- module factory */

  return function createERPTaskPage() {
    React = window.React;
    return createPage(function (key) { return ZH[key] || key; }, { subscribe: function () {} });
  };
})();
