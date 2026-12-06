// Task reporting for the Feishu Team module. All status decisions come from the report API.
function __taskStats() {
  'use strict';
  const h = React.createElement;
  const { useEffect, useRef, useState } = React;
  const STYLE = `
    .dsh-ts-root {
      --ts-border: #e1e8ec;
      --ts-muted: #526475;
      --ts-brand: #126b71;
      --ts-warn: #96601c;
      --ts-bad: #a13c3c;
      --ts-good: #23774e;
      color: #162b40;
      padding: clamp(16px,2.4vw,34px);
      min-width: 0;
    }

    .dsh-ts-root :where(h1,h2,h3,p) {
      margin: 0;
    }

    .dsh-ts-root :where(button,input,select) {
      font: inherit;
    }

    .dsh-ts-head,.dsh-ts-toolbar,.dsh-ts-section-head,.dsh-ts-drawer-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px;
    }

    .dsh-ts-head {
      margin-bottom: 17px;
    }

    .dsh-ts-head h1 {
      font-size: 24px;
    }

    .dsh-ts-head p,.dsh-ts-meta,.dsh-ts-section-head p,.dsh-ts-note {
      font-size: 13px;
      color: var(--ts-muted);
      line-height: 1.55;
    }

    .dsh-ts-section-head h2 {
      font-size: 17px;
    }

    .dsh-ts-toolbar {
      justify-content: flex-start;
      padding: 12px;
      margin-bottom: 14px;
    }

    .dsh-ts-range,.dsh-ts-filter,.dsh-ts-tabs,.dsh-ts-key {
      display: flex;
      align-items: center;
      gap: 7px;
      flex-wrap: wrap;
    }

    .dsh-ts-filter label {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 13px;
      color: var(--ts-muted);
    }

    .dsh-ts-card,.dsh-ts-toolbar,.dsh-ts-kpi {
      border: 1px solid var(--ts-border);
      background: white;
      border-radius: 12px;
    }

    .dsh-ts-card {
      margin-top: 14px;
      overflow: hidden;
    }

    .dsh-ts-section-head {
      padding: 15px 16px;
    }

    .dsh-ts-kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit,minmax(142px,1fr));
      gap: 10px;
      margin-bottom: 14px;
    }

    .dsh-ts-kpi {
      padding: 15px 16px;
    }

    .dsh-ts-kpi b {
      font-size: 26px;
      display: block;
      margin-top: 4px;
      font-variant-numeric: tabular-nums;
    }

    .dsh-ts-kpi span {
      color: var(--ts-muted);
      font-size: 13px;
    }

    .dsh-ts-root button:not(.dsh-ts-text),.dsh-ts-filter :where(input,select) {
      border: 1px solid var(--ts-border);
      border-radius: 8px;
      padding: 7px 10px;
      background: #f6f8f9;
      color: #162b40;
    }

    .dsh-ts-root button {
      cursor: pointer;
    }

    .dsh-ts-root button:disabled {
      cursor: default;
      opacity: .65;
    }

    .dsh-ts-root button[aria-pressed=true],.dsh-ts-root button.dsh-ts-refresh {
      color: var(--ts-brand);
      background: #e5f2f2;
      border-color: #bbdade;
    }

    .dsh-ts-root button:focus-visible,.dsh-ts-root a:focus-visible {
      outline: 2px solid var(--ts-brand);
      outline-offset: 2px;
    }

    .dsh-ts-root button.dsh-ts-text {
      border: 0;
      background: transparent;
      color: var(--ts-brand);
      padding: 3px 1px;
      font-weight: 650;
      text-decoration: underline;
      text-underline-offset: 3px;
    }

    .dsh-ts-root button.dsh-ts-text:hover {
      color: #123c42;
    }

    .dsh-ts-scroll {
      overflow: auto;
    }

    .dsh-ts-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
      white-space: nowrap;
    }

    .dsh-ts-table :where(th,td) {
      padding: 9px 13px;
      border-bottom: 1px solid #edf1f3;
      text-align: left;
    }

    .dsh-ts-table th {
      background: #f2f6f8;
      color: var(--ts-muted);
      font-weight: 600;
    }

    .dsh-ts-table th button {
      padding: 0!important;
      border: 0!important;
      background: transparent!important;
      color: inherit!important;
    }

    .dsh-ts-table .num {
      text-align: right;
      font-variant-numeric: tabular-nums;
    }

    .dsh-ts-table tbody tr:hover {
      background: #f4f9f9;
    }

    .dsh-ts-table tbody tr:last-child td {
      border-bottom: 0;
    }

    .dsh-ts-table .dsh-ts-task-title {
      white-space: normal;
      min-width: 170px;
    }

    .dsh-ts-root .good {
      color: var(--ts-good);
    }

    .dsh-ts-root .warn {
      color: var(--ts-warn);
    }

    .dsh-ts-root .bad {
      color: var(--ts-bad);
    }

    .dsh-ts-root .muted {
      color: var(--ts-muted);
    }

    .dsh-ts-note,.dsh-ts-empty {
      padding: 12px 16px;
    }

    .dsh-ts-error {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 12px 16px;
      margin: 10px 0;
      background: #fff3f1;
      color: #8f3030;
      border: 1px solid #f2d4ce;
      border-radius: 10px;
    }

    .dsh-ts-muted-panel {
      padding: 9px 13px;
      background: #f2f7f8;
      color: var(--ts-muted);
      font-size: 13px;
      border-radius: 8px;
      margin-bottom: 12px;
    }

    .dsh-ts-trend {
      display: grid;
      gap: 8px;
      margin: 0 16px 14px;
    }

    .dsh-ts-trend-row {
      display: grid;
      grid-template-columns: 58px minmax(90px,1fr) 90px;
      align-items: center;
      gap: 9px;
      font-size: 13px;
    }

    .dsh-ts-trend-bar {
      display: flex;
      height: 10px;
      border-radius: 5px;
      overflow: hidden;
      background: #edf1f4;
    }

    .dsh-ts-key span {
      font-size: 12px;
    }

    .dsh-ts-key i {
      display: inline-block;
      width: 9px;
      height: 9px;
      border-radius: 2px;
      margin-right: 4px;
    }

    .dsh-ts-seg-onTime {
      background: #40956d;
    }

    .dsh-ts-seg-lateDone {
      background: #c88b39;
    }

    .dsh-ts-seg-overdueOpen {
      background: #be5b53;
    }

    .dsh-ts-root details summary {
      cursor: pointer;
      padding: 13px 16px;
      font-weight: 600;
    }

    .dsh-ts-owner {
      display: inline-block;
      border-radius: 12px;
      padding: 1px 6px;
      background: #f8e8e5;
      color: #943c33;
      margin-right: 4px;
    }

    .dsh-ts-drawer {
      margin: 0 0 0 auto;
      width: min(680px,100%);
      height: 100%;
      max-height: 100%;
      max-width: 100%;
      border: 0;
      border-left: 1px solid var(--ts-border);
      padding: 0;
      background: #f7f9fa;
      color: #162b40;
      overflow: auto;
    }

    .dsh-ts-drawer::backdrop {
      background: #14273f36;
    }

    .dsh-ts-drawer-head {
      background: white;
      border-bottom: 1px solid var(--ts-border);
      padding: 16px 18px;
      position: sticky;
      top: 0;
      z-index: 1;
    }

    .dsh-ts-drawer-head h2 {
      font-size: 18px;
    }

    .dsh-ts-drawer-body {
      padding: 14px 18px 24px;
    }

    .dsh-ts-tabs {
      margin-bottom: 12px;
    }

    .dsh-ts-task {
      border: 1px solid var(--ts-border);
      background: white;
      border-radius: 10px;
      padding: 12px;
      margin-bottom: 8px;
    }

    .dsh-ts-task h3 {
      font-size: 15px;
      margin-bottom: 7px;
      overflow-wrap: anywhere;
    }

    .dsh-ts-task a {
      color: inherit;
    }

    .dsh-ts-facts {
      display: flex;
      gap: 6px 16px;
      flex-wrap: wrap;
      font-size: 13px;
      color: var(--ts-muted);
    }

    .dsh-ts-facts b {
      font-weight: 600;
      color: #20374a;
    }

    .dsh-ts-state {
      font-size: 12px;
      margin-top: 7px;
    }

    @media(max-width:640px) {
      .dsh-ts-root {
        padding: 12px;
      }
      .dsh-ts-toolbar {
        align-items: flex-start;
      }
      .dsh-ts-filter {
        gap: 10px;
      }
      .dsh-ts-head h1 {
        font-size: 21px;
      }
      .dsh-ts-kpis {
        grid-template-columns: repeat(2,minmax(0,1fr));
      }
      .dsh-ts-trend-row {
        grid-template-columns: 49px minmax(42px,1fr) 65px;
      }
    }
  `;
  const statuses = {
    onTime: '按时完成',
    lateDone: '逾期完成',
    overdueOpen: '未完成逾期',
    open: '未完成未逾期',
    completedNoDue: '已完成 · 无截止',
    unverified: '待核对',
    sharedOpen: '或签待一人完成',
    sharedDone: '或签已结束',
  };
  const tabs = ['onTime', 'lateDone', 'overdueOpen', 'open', 'other'];
  const other = ['unverified', 'completedNoDue', 'sharedOpen', 'sharedDone'];
  const tones = { onTime: 'good', lateDone: 'warn', overdueOpen: 'bad', unverified: 'warn' };
  const chinaTime = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const chinaDate = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const number = value => value ?? 0;
  const inputDate = value => value ? chinaTime.format(value) : '—';
  const percent = value => value == null ? '—' : value + '%';

  function request(path, params) {
    return window.DongboFeishuTeam.request(path + '/?' + new URLSearchParams(params));
  }

  function dueLabel(task) {
    if (!task.deadline) return '无截止';
    return task.allDay ? chinaDate.format(task.deadline) + ' 当天结束' : inputDate(task.deadline);
  }

  function delayLabel(ms) {
    const minutes = Math.max(1, Math.ceil(ms / 60000));
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor(minutes / 60) % 24;
    if (days) return days + '天' + (hours ? hours + '小时' : '');
    if (hours) return hours + '小时' + (minutes % 60 ? (minutes % 60) + '分钟' : '');
    return minutes + '分钟';
  }

  function completionLabel(task) {
    if (task.completedAt) return inputDate(task.completedAt);
    if (task.evidence === 'confirmedBeforeDeadline') return '已确认按时 · 无具体时间';
    if (task.evidence === 'missingMemberTime') return '已完成 · 时间待核对';
    if (task.status === 'completedNoDue') return '已完成 · 无具体时间';
    return '—';
  }

  function taskTitle(task) {
    return task.link
      ? h('a', { href: task.link, target: '_blank', rel: 'noopener noreferrer' }, task.title)
      : task.title;
  }

  function ErrorNotice({ message, onRetry }) {
    return h('div', { className: 'dsh-ts-error', role: 'alert' },
      h('span', null, message),
      h('button', { type: 'button', onClick: onRetry }, '重试'));
  }

  function Drawer({ entry, scope, source, onClose }) {
    const dialog = useRef(null);
    const [tab, setTab] = useState(entry.status || 'onTime');
    const [state, setState] = useState({ loading: true });
    const [retry, setRetry] = useState(0);
    useEffect(() => {
      const panel = dialog.current;
      panel.showModal();
      return () => panel.close();
    }, []);
    useEffect(() => {
      let active = true;
      setState({ loading: true });
      request('tasks/person', { ...scope, id: entry.person.id, as_of: source.asOf || '', read_at: source.readAt || '' }).then(data => {
        if (active) setState({ data });
      }).catch(error => {
        if (active) setState({ error: error.message || '读取个人明细失败' });
      });
      return () => { active = false; };
    }, [entry.person.id, scope.from, scope.to, scope.group, source.asOf, source.readAt, retry]);

    const { data, loading, error } = state;
    const groups = data?.groups || {};
    const counts = key => key === 'other'
      ? other.reduce((sum, status) => sum + (groups[status]?.length || 0), 0)
      : (groups[key]?.length || 0);
    const items = tab === 'other' ? other.flatMap(status => groups[status] || []) : groups[tab] || [];
    return h('dialog', { className: 'dsh-ts-drawer', ref: dialog, onCancel: onClose, 'aria-labelledby': 'feishu-person-heading' },
      h('div', { className: 'dsh-ts-drawer-head' },
        h('div', null, h('h2', { id: 'feishu-person-heading' }, entry.person.name + ' · 个人交付'),
          h('p', { className: 'dsh-ts-meta' }, '按任务截止日筛选，时间为北京时间')),
        h('button', { type: 'button', onClick: onClose, autoFocus: true }, '关闭')),
      h('div', { className: 'dsh-ts-drawer-body' },
        error ? h(ErrorNotice, { message: error, onRetry: () => setRetry(n => n + 1) }) : null,
        loading ? h('p', { role: 'status' }, '正在读取个人任务…') : null,
        data?.source?.readAt && data.source.readAt !== source.readAt ? h('p', { className: 'dsh-ts-meta' }, '台账已重新读取，刷新排行可查看最新统计。') : null,
        data ? h(React.Fragment, null,
          h('nav', { className: 'dsh-ts-tabs', 'aria-label': '按个人结果筛选' },
            tabs.map(key => h('button', {
              key, type: 'button', 'aria-pressed': tab === key, onClick: () => setTab(key),
            }, (key === 'other' ? '其他记录' : statuses[key]) + ' ' + counts(key)))),
          items.length ? items.map(task => h('article', { className: 'dsh-ts-task', key: task.id },
            h('h3', null, taskTitle(task)),
            h('div', { className: 'dsh-ts-facts' },
              h('span', null, '截止 ', h('b', null, dueLabel(task))),
              h('span', null, '本人完成 ', h('b', null, completionLabel(task))),
              task.delayMs > 0 ? h('span', { className: 'bad' }, '逾期 ' + delayLabel(task.delayMs)) : null),
            h('div', { className: 'dsh-ts-state ' + (tones[task.status] || 'muted') },
              statuses[task.status],
              task.evidence === 'attribution' ? ' · 完成归属待核对' : '')))
            : h('p', { className: 'dsh-ts-empty muted' }, '此类任务没有记录。')) : null));
  }

  function Trend({ daily }) {
    if (!daily?.length) return null;
    const max = Math.max(1, ...daily.map(day => day.due));
    const series = ['onTime', 'lateDone', 'overdueOpen'];
    return h('section', { className: 'dsh-ts-card', 'aria-labelledby': 'feishu-task-trend' },
      h('header', { className: 'dsh-ts-section-head' },
        h('div', null, h('h2', { id: 'feishu-task-trend' }, '近 7 天到期任务'),
          h('p', null, '显示筛选范围内最近 7 天的团队交付结果')),
        h('div', { className: 'dsh-ts-key' }, series.map(key => h('span', { key },
          h('i', { className: 'dsh-ts-seg-' + key, 'aria-hidden': true }), statuses[key])))),
      h('div', { className: 'dsh-ts-trend' }, daily.map(day => h('div', {
        className: 'dsh-ts-trend-row', key: day.date,
        title: series.map(key => statuses[key] + ' ' + day[key]).join(' · '),
      }, h('span', null, day.label),
      h('div', { className: 'dsh-ts-trend-bar', 'aria-hidden': true },
        series.map(key => h('div', {
          key, className: 'dsh-ts-seg-' + key, style: { width: 100 * day[key] / max + '%' },
        }))),
      h('span', { className: 'muted' }, day.due + ' 件 · ' + percent(day.onTimeRate))))));
  }

  function TeamExceptions({ items }) {
    if (!items.length) return null;
    return h('details', { className: 'dsh-ts-card' },
      h('summary', null, '团队未完成逾期任务 · ' + items.length),
      h('div', { className: 'dsh-ts-scroll' },
        h('table', { className: 'dsh-ts-table' },
          h('thead', null, h('tr', null, ['任务', '截止', '逾期时长', '仍待完成人员'].map(label => h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, items.map(task => h('tr', { key: task.id },
            h('td', { className: 'dsh-ts-task-title' }, taskTitle(task)),
            h('td', null, dueLabel(task)),
            h('td', null, delayLabel(task.delayMs)),
            h('td', null, task.candidates?.length ? h(React.Fragment, null,
              '任一人 ', task.candidates.map(person => h('span', { className: 'muted', key: person.id }, person.name + ' '))) :
              task.missing?.length ? task.missing.map(person =>
                h('span', { className: 'dsh-ts-owner', key: person.id }, person.name)) : '—')))))));
  }

  function Board() {
    const report = window.DongboFeishuTeam;
    const { range, preset, setPreset, change } = report.useDateRange();
    const [group, setGroup] = useState('');
    const [person, setPerson] = useState('');
    const [drawer, setDrawer] = useState(null);
    const [sort, setSort] = useState({ key: 'overdueRate', dir: -1 });
    const [result, setResult] = useState(null);
    const [error, setError] = useState(null);
    const [loading, setLoading] = useState(false);
    const [refresh, setRefresh] = useState(0);
    const force = useRef(false);
    const busy = useRef(false);
    const scope = { ...range, group };
    const scopeKey = JSON.stringify(scope);
    const valid = preset === 'all' || (range.from && range.to && range.from <= range.to);
    report.useVisibleRefresh(() => {
      if (!busy.current && !drawer) setRefresh(n => n + 1);
    }, Boolean(valid));
    useEffect(() => {
      if (!valid) return undefined;
      let active = true;
      busy.current = true;
      setLoading(true);
      setError(null);
      const fresh = force.current;
      force.current = false;
      request('tasks', { ...scope, fresh: fresh ? '1' : '0' }).then(data => {
        if (active) setResult({ data, scopeKey });
      }).catch(failure => {
        if (active) setError(failure.message || '读取任务台账失败');
      }).finally(() => {
        if (active) {
          setLoading(false);
          busy.current = false;
        }
      });
      return () => { active = false; busy.current = false; };
    }, [scopeKey, refresh, valid]);

    const data = result?.scopeKey === scopeKey ? result.data : null;
    const { company = {}, people = [], daily, evidence = {}, source = {} } = data || {};
    useEffect(() => {
      if (data && person && !people.some(row => row.id === person)) setPerson('');
    }, [data, person]);
    const rows = people.filter(row => !person || row.id === person).sort((a, b) => {
      if (sort.key === 'name') return sort.dir * a.name.localeCompare(b.name, 'zh-Hans-CN');
      const left = a[sort.key];
      const right = b[sort.key];
      if (left == null || right == null) return left == null ? (right == null ? 0 : 1) : -1;
      return sort.dir * (left - right) || b.overdue - a.overdue || a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
    function refreshNow() {
      force.current = true;
      setRefresh(n => n + 1);
    }
    function setRange(key, value) {
      setDrawer(null);
      change(key, value);
    }
    function detail(row, status) {
      setDrawer({ person: row, status: status || (row.overdueOpen ? 'overdueOpen' : row.lateDone ? 'lateDone' : 'onTime') });
    }
    const columns = [
      ['name', '负责人'], ['total', '负责事项'], ['onTime', '按时完成'],
      ['lateDone', '逾期完成'], ['overdueOpen', '未完成逾期'],
      ['open', '未完成未逾期'], ['other', '其他'], ['overdueRate', '个人逾期率'],
    ];
    return h('div', { className: 'dsh-ts-root' },
      h('style', null, STYLE),
      h('header', { className: 'dsh-ts-head' },
        h('div', null, h('h1', null, '任务统计'),
          h('p', null, '按截止日查看团队交付，点负责人或状态数字查看个人任务。')),
        h('div', { className: 'dsh-ts-meta', role: 'status' },
          loading ? '正在同步任务台账…' : source.readAt ? '最近读取 ' + inputDate(source.readAt) : '',
          source.lastSyncedAt ? ' · 台账最近更新 ' + inputDate(source.lastSyncedAt) : '')),
      h('div', { className: 'dsh-ts-toolbar' },
        h('div', { className: 'dsh-ts-range' },
          [['thisMonth', '本月'], ['lastMonth', '上月'], ['all', '全部']].map(([key, label]) =>
            h('button', { key, type: 'button', 'aria-pressed': preset === key, onClick: () => { setDrawer(null); setPreset(key); } }, label))),
        h('div', { className: 'dsh-ts-filter' },
          h('label', null, '开始', h('input', { type: 'date', value: range.from, max: range.to || undefined, onChange: event => setRange('from', event.target.value) })),
          h('label', null, '结束', h('input', { type: 'date', value: range.to, min: range.from || undefined, onChange: event => setRange('to', event.target.value) })),
          h('label', null, '类型', h('select', { value: group, onChange: event => { setDrawer(null); setPerson(''); setGroup(event.target.value); } },
            ['', '公司任务', '部门任务', '单个成员任务'].map(value => h('option', { value, key: value }, value || '全部类型')))),
          h('label', null, '人员', h('select', { value: person, onChange: event => { setDrawer(null); setPerson(event.target.value); } },
            h('option', { value: '' }, '全部人员'),
            people.map(row => h('option', { value: row.id, key: row.id }, row.name))))),
        h('button', { className: 'dsh-ts-refresh', type: 'button', disabled: loading || !valid, onClick: refreshNow }, '刷新')),
      !valid ? h('div', { className: 'dsh-ts-muted-panel', role: 'status' }, '请选择完整且有效的起止日期。') : null,
      error && valid ? h(ErrorNotice, { message: error + (data ? '。当前显示上次读取的数据。' : ''), onRetry: refreshNow }) : null,
      data && valid ? h(React.Fragment, null,
        h('div', { className: 'dsh-ts-kpis', 'aria-label': '团队任务汇总' },
          [['total', '团队任务'], ['onTime', '团队按时完成'], ['lateDone', '团队逾期完成'], ['overdueOpen', '团队未完成逾期']].map(([key, label]) =>
            h('div', { className: 'dsh-ts-kpi', key }, h('span', null, label), h('b', { className: tones[key] || '' }, number(company[key]))))),
        h('section', { className: 'dsh-ts-card', 'aria-labelledby': 'feishu-people-heading' },
          h('header', { className: 'dsh-ts-section-head' },
            h('div', null, h('h2', { id: 'feishu-people-heading' }, '人员交付'),
              h('p', null, '个人逾期率 =（逾期完成 + 未完成逾期）÷ 已能判定按时或逾期的事项。')),
            evidence.unverified ? h('span', { className: 'dsh-ts-meta warn' }, '个人待核对 ' + evidence.unverified + ' 项') : null),
          rows.length ? h('div', { className: 'dsh-ts-scroll' }, h('table', { className: 'dsh-ts-table' },
            h('thead', null, h('tr', null, columns.map(([key, label]) => h('th', {
              scope: 'col', key, className: key === 'name' ? '' : 'num',
              'aria-sort': sort.key === key ? (sort.dir < 0 ? 'descending' : 'ascending') : 'none',
            }, h('button', { type: 'button', onClick: () => setSort(prev => ({ key, dir: prev.key === key ? -prev.dir : key === 'name' ? 1 : -1 })) },
              label + (sort.key === key ? (sort.dir < 0 ? ' ↓' : ' ↑') : '')))))),
            h('tbody', null, rows.map(row => h('tr', { key: row.id },
              columns.map(([key, label]) => {
                const clickable = key === 'name' || (tabs.includes(key) && row[key] > 0);
                const value = key === 'overdueRate' ? percent(row[key]) : key === 'name' ? row.name : number(row[key]);
                return h('td', { key, className: (key === 'name' ? '' : 'num ') + (tones[key] || '') },
                  clickable ? h('button', { type: 'button', className: 'dsh-ts-text',
                    'aria-label': key === 'name' ? '查看 ' + row.name + ' 的个人任务' : row.name + ' ' + label + ' ' + value,
                    onClick: () => detail(row, tabs.includes(key) ? key : ''),
                  }, value) : value);
              })))))) : h('div', { className: 'dsh-ts-empty muted' }, '这个范围没有对应人员的任务。'),
          evidence.unverified ? h('p', { className: 'dsh-ts-note' },
            '完成时间或完成归属待核对的事项归在「其他」，待确认后参与个人按时与逾期统计。' +
            (evidence.restricted ? ' 飞书应用缺少部分任务的明细读取权限。' : '')) : null),
        h(Trend, { daily }),
        h(TeamExceptions, { items: data.overdueMissing?.tasks || [] }),
        h('p', { className: 'dsh-ts-note' },
          '有截止的任务按截止日归属，未设截止的按创建日。全天任务按北京时间当天结束。' +
          (evidence.unassigned ? ' 此区间有 ' + evidence.unassigned + ' 件未指派任务。' : '')),
        drawer ? h(Drawer, { key: drawer.person.id + ':' + drawer.status, entry: drawer, scope, source, onClose: () => setDrawer(null) }) : null) : null);
  }

  class Boundary extends React.Component {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    render() {
      if (this.state.failed) return h('div', { className: 'empty-state', role: 'alert' }, '任务统计暂时无法显示，请重新打开页面。');
      return this.props.children;
    }
  }
  return () => h(Boundary, null, h(Board));
}
