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
      padding: clamp(14px,1.9vw,29px);
      min-width: 0;
    }

    .dsh-ts-root :where(h1,h2,h3,p) {
      margin: 0;
    }

    .dsh-ts-root :where(button,input,select) {
      font: inherit;
    }

    .dsh-ts-head,.dsh-ts-toolbar,.dsh-ts-section-head {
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

    .dsh-ts-root button,.dsh-ts-filter :where(input,select) {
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
      text-align: center;
      font-variant-numeric: tabular-nums;
    }

    .dsh-ts-ranking {
      table-layout: fixed;
      min-width: 740px;
    }

    .dsh-ts-ranking col:first-child { width: 23%; }
    .dsh-ts-ranking col:last-child { width: 13%; }
    .dsh-ts-ranking th { font-size: 13px; }
    .dsh-ts-ranking td.num { font-size: 16px; font-weight: 650; }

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

    .dsh-ts-person-nav {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
    }

    .dsh-ts-person-list { padding: 0 16px 12px; }
    .dsh-ts-person-list .dsh-ts-tabs { margin-bottom: 12px; }
    .dsh-ts-person-list .dsh-ts-task { padding: 13px 15px; }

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

    .dsh-ts-brand, .dsh-ts-person, .dsh-ts-rank-rate {
      display: flex;
      align-items: center;
      gap: 9px;
    }

    .dsh-ts-mark, .dsh-ts-avatar {
      display: inline-flex;
      justify-content: center;
      align-items: center;
      flex-shrink: 0;
      background: #e2f0f0;
      color: var(--ts-brand);
    }

    .dsh-ts-mark {
      width: 43px;
      height: 43px;
      border-radius: 12px;
      gap: 3px;
      align-items: end;
      padding-bottom: 13px;
    }

    .dsh-ts-mark i {
      width: 4px;
      height: 9px;
      border-radius: 2px 2px 0 0;
      background: currentColor;
    }

    .dsh-ts-mark i:nth-child(2) { height: 16px; }
    .dsh-ts-mark i:nth-child(3) { height: 12px; }

    .dsh-ts-kpi { border-top: 3px solid #8a9fb0; }
    .dsh-ts-kpi.good { border-top-color: #6ba887; }
    .dsh-ts-kpi.warn { border-top-color: #d8a250; }
    .dsh-ts-kpi.bad { border-top-color: #c57d75; }
    .dsh-ts-kpi small { color: var(--ts-muted); font-size: 12px; }
    .dsh-ts-root button.dsh-ts-kpi { min-height: 100px; padding: 14px; text-align: left; }

    .dsh-ts-chart {
      overflow-x: auto;
      padding: 0 10px 8px;
    }

    .dsh-ts-chart svg {
      display: block;
      width: 100%;
      min-width: 480px;
      height: 245px;
    }

    .dsh-ts-chart svg text { font-size: 11px; fill: var(--ts-muted); }
    .dsh-ts-chart .grid { stroke: #e1e8ed; stroke-dasharray: 4 4; }
    .dsh-ts-chart .axis { stroke: #cad6dd; }
    .dsh-ts-seg-due { fill: #a8b6c2; background: #a8b6c2; }
    .dsh-ts-seg-onTime { fill: #40956d; }
    .dsh-ts-seg-lateDone { fill: #c88b39; }
    .dsh-ts-seg-overdueOpen { fill: #be5b53; }
    .dsh-ts-seg-rate { background: var(--ts-brand); }
    .dsh-ts-rate-line { stroke: var(--ts-brand); stroke-width: 2; fill: none; }
    .dsh-ts-rate-point { stroke: var(--ts-brand); stroke-width: 2; fill: white; }

    .dsh-ts-root button.dsh-ts-person, .dsh-ts-root button.dsh-ts-count {
      border: 0;
      background: transparent;
      padding: 2px;
      color: inherit;
      text-decoration: none;
    }

    .dsh-ts-avatar {
      border-radius: 50%;
      width: 25px;
      height: 25px;
      font-size: 12px;
      font-weight: 650;
    }

    .dsh-ts-root button.dsh-ts-count {
      display: inline-grid;
      place-items: center;
      min-width: 46px;
      min-height: 30px;
      padding: 3px 8px;
      font-size: 16px;
      font-weight: 650;
      line-height: 1.2;
      font-variant-numeric: tabular-nums;
      background: #edf3f5;
    }

    .dsh-ts-root button.dsh-ts-count.good { background: #e9f4ed; color: var(--ts-good); }
    .dsh-ts-root button.dsh-ts-count.warn { background: #fff3e2; color: var(--ts-warn); }
    .dsh-ts-root button.dsh-ts-count.bad { background: #f9e9e6; color: var(--ts-bad); }
    .dsh-ts-root button.dsh-ts-person:hover, .dsh-ts-root button.dsh-ts-count:hover { text-decoration: underline; }
    .dsh-ts-rank-rate { justify-content: center; font-size: 14px; }
    .dsh-ts-rank-rate .rate-label { width: 48px; text-align: right; }

    .dsh-ts-rank-rate .track {
      width: 50px;
      height: 5px;
      border-radius: 3px;
      overflow: hidden;
      background: #e4ebee;
    }

    .dsh-ts-rank-rate i { display: block; height: 100%; background: #bf8351; }

    .dsh-ts-task h3 { font-weight: 650; }
    .dsh-ts-task a { text-decoration: none; }
    .dsh-ts-task a:hover { text-decoration: underline; }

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
    }
  `;
  const statuses = {
    all: '全部任务',
    done: '已完成',
    onTime: '按时完成',
    lateDone: '逾期完成',
    overdueOpen: '未完成逾期',
    open: '未完成',
    completed: '已完成',
    incomplete: '未完成',
    overdue: '逾期完成',
  };
  const tabs = ['all', 'done', 'onTime', 'overdue', 'incomplete', 'overdueOpen'];
  const tones = { onTime: 'good', done: 'good', lateDone: 'warn', overdue: 'warn', overdueOpen: 'bad' };
  const teamRoute = '#feishu-team/tasks';
  const memberRoute = teamRoute + '/person/';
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
    return '飞书未记录个人时间';
  }

  function readMemberRoute(route) {
    if (!route?.startsWith(memberRoute)) return null;
    const [id, search] = route.slice(memberRoute.length).split('?');
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(id)) return null;
    const query = new URLSearchParams(search);
    const preset = ['all', 'thisMonth', 'lastMonth', 'custom'].includes(query.get('preset')) ? query.get('preset') : 'thisMonth';
    const day = key => /^\d{4}-\d{2}-\d{2}$/.test(query.get(key) || '') ? query.get(key) : '';
    return {
      id, tab: tabs.includes(query.get('tab')) ? query.get('tab') : 'all',
      scope: { preset, from: day('from'), to: day('to'), group: query.get('group') || '' },
      asOf: query.get('as_of') || '', readAt: query.get('read_at') || '',
    };
  }

  async function readCompletionDetails(path, params, initial, active, update) {
    let data = initial;
    for (let batch = 0; batch < 4 && data.evidence?.more && active() && !document.hidden; batch++) {
      data = await request(path, { ...params, evidence: '1' });
      if (active()) update(data);
    }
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

  function PersonPage({ entry, name, onBack }) {
    const [tab, setTab] = useState(entry.tab);
    const [allHistory, setAllHistory] = useState(false);
    const [state, setState] = useState({ loading: true });
    const [retry, setRetry] = useState(0);
    const scope = allHistory ? { preset: 'all', from: '', to: '', group: '' } : entry.scope;
    useEffect(() => {
      let active = true;
      setState({ loading: true });
      const params = {
        ...scope, id: entry.id,
        as_of: allHistory || retry ? '' : entry.asOf, read_at: allHistory || retry ? '' : entry.readAt,
        ...(retry ? { fresh: '1' } : {}),
      };
      request('tasks/person', params).then(data => {
        if (!active) return;
        setState({ data });
        const { fresh, ...reading } = params;
        return readCompletionDetails('tasks/person', reading, data, () => active, updated => setState({ data: updated })).catch(() => {});
      }).catch(error => {
        if (active) setState({ error: error.message || '读取个人明细失败' });
      });
      return () => { active = false; };
    }, [entry.id, scope.from, scope.to, scope.group, scope.preset, entry.asOf, entry.readAt, allHistory, retry]);

    const { data, loading, error } = state;
    const member = data?.person;
    const displayName = member?.name || name;
    const groups = data?.groups || {};
    const statusesByTab = {
      all: ['overdueOpen', 'lateDone', 'open', 'onTime', 'completed'],
      done: ['lateDone', 'onTime', 'completed'],
      overdue: ['overdueOpen', 'lateDone'],
      incomplete: ['overdueOpen', 'open'],
    };
    const list = key => (statusesByTab[key] || [key]).flatMap(status => groups[status] || []);
    const items = list(tab);
    const window = data?.window || scope;
    const rangeLabel = window.from && window.to ? window.from + ' 至 ' + window.to : '全部日期';
    return h('div', { className: 'dsh-ts-root' },
      h('style', null, STYLE),
      h('header', { className: 'dsh-ts-head' },
        h('div', { className: 'dsh-ts-brand' },
          displayName ? h('span', { className: 'dsh-ts-avatar', 'aria-hidden': true }, displayName.slice(0, 1)) : null,
          h('div', null, h('h1', null, displayName ? displayName + ' · 个人任务统计' : '个人任务统计'),
            h('p', null, rangeLabel + (scope.group ? ' · ' + scope.group : '') + ' · 北京时间'))),
        h('div', { className: 'dsh-ts-person-nav' },
          h('button', { type: 'button', onClick: onBack }, '返回团队统计'),
          entry.scope.preset !== 'all' || entry.scope.group ? h('button', { type: 'button', onClick: () => setAllHistory(value => !value) },
            allHistory ? '返回原统计区间' : '查看全部历史') : null,
          h('button', { type: 'button', className: 'dsh-ts-refresh', disabled: loading, onClick: () => setRetry(n => n + 1) }, '刷新'))),
      loading ? h('p', { role: 'status' }, '正在读取个人任务…') : null,
      error ? h(ErrorNotice, { message: error, onRetry: () => setRetry(n => n + 1) }) : null,
      data && !member ? h('p', { className: 'dsh-ts-empty muted' }, '任务台账暂时找不到该成员。') : null,
      member ? h(React.Fragment, null,
        h('div', { className: 'dsh-ts-kpis', 'aria-label': '个人任务汇总' },
          [['total', '负责事项'], ['done', '已完成'], ['onTime', '按时完成'], ['overdue', '逾期完成'], ['incomplete', '未完成']].map(([key, label]) =>
            h('button', { type: 'button', key, className: 'dsh-ts-kpi ' + (tones[key] || ''), 'aria-pressed': tab === (key === 'total' ? 'all' : key),
              onClick: () => setTab(key === 'total' ? 'all' : key) }, h('span', null, label), h('b', null, number(member[key])),
            key === 'overdue' ? h('small', null, '其中仍未完成 ' + number(member.overdueOpen)) : null))),
        h(Trend, { daily: data.daily, personal: true }),
        h('section', { className: 'dsh-ts-card' },
          h('header', { className: 'dsh-ts-section-head' },
            h('h2', null, '个人任务明细'), h('span', { className: 'dsh-ts-meta' }, '逾期率 ' + percent(member.overdueRate))),
          h('div', { className: 'dsh-ts-person-list' },
            h('nav', { className: 'dsh-ts-tabs', 'aria-label': '按个人结果筛选' }, tabs.map(key => h('button', {
              key, type: 'button', 'aria-pressed': tab === key, onClick: () => setTab(key),
            }, statuses[key] + ' ' + list(key).length))),
            items.length ? items.map(task => h('article', { className: 'dsh-ts-task', key: task.id },
              h('h3', null, taskTitle(task)),
              h('div', { className: 'dsh-ts-facts' },
                h('span', null, task.mode),
                h('span', null, '截止 ', h('b', null, dueLabel(task))),
                ['completed', 'onTime', 'lateDone'].includes(task.status)
                  ? h('span', null, task.evidence === 'shared' ? '整项完成 ' : '本人完成 ', h('b', null, completionLabel(task))) : null,
                task.delayMs > 0 ? h('span', { className: 'bad' }, '逾期 ' + delayLabel(task.delayMs)) : null),
              h('div', { className: 'dsh-ts-state ' + (tones[task.status] || 'muted') },
                task.status === 'overdueOpen' ? '逾期完成 · 仍未完成' : statuses[task.status])))
              : h('p', { className: 'dsh-ts-empty muted' }, '此类任务没有记录。'))),
        member.missingTime ? h('p', { className: 'dsh-ts-note' },
          member.missingTime + ' 件已完成事项缺少个人时间。' +
          (data.evidence?.restricted ? ' 飞书应用暂时无法读取其中部分任务的个人记录。' : '')) : null) : null);
  }

  function Trend({ daily, personal = false }) {
    if (!daily?.length) return null;
    const series = ['due', 'onTime', 'lateDone', 'overdueOpen'];
    const labels = { ...statuses, due: '到期任务' };
    const width = daily.length * 110 + 84;
    const baseline = 196;
    const top = 26;
    const left = 40;
    const right = width - 44;
    const max = Math.max(1, ...daily.map(day => day.due));
    const step = Math.max(1, Math.ceil(max / 4));
    const y = count => baseline - (baseline - top) * count / (step * 4);
    const center = index => left + (index + .5) * 110;
    const rates = daily.flatMap((day, index) => day.onTimeRate == null ? [] :
      [{ x: center(index), y: baseline - (baseline - top) * day.onTimeRate / 100, rate: day.onTimeRate, date: day.date }]);
    return h('section', { className: 'dsh-ts-card', 'aria-labelledby': 'feishu-task-trend' },
      h('header', { className: 'dsh-ts-section-head' },
        h('div', null, h('h2', { id: 'feishu-task-trend' }, personal ? '近 7 天个人完成度' : '近 7 天完成度对比'),
          h('p', null, personal ? '按个人任务截止日统计' : '按团队任务截止日统计')),
        h('div', { className: 'dsh-ts-key' }, series.map(key => h('span', { key },
          h('i', { className: 'dsh-ts-seg-' + key, 'aria-hidden': true }), labels[key])),
        h('span', null, h('i', { className: 'dsh-ts-seg-rate', 'aria-hidden': true }), '按时完成率'))),
      h('div', { className: 'dsh-ts-chart' },
        h('svg', { viewBox: '0 0 ' + width + ' 230', role: 'img', 'aria-label': '七天任务到期数量和按时率' },
          [0, 1, 2, 3, 4].map(tick => h('g', { key: tick },
            h('line', { className: tick ? 'grid' : 'axis', x1: left, x2: right, y1: y(tick * step), y2: y(tick * step) }),
            h('text', { x: left - 9, y: y(tick * step) + 4, textAnchor: 'end' }, tick * step),
            h('text', { x: right + 8, y: y(tick * step) + 4 }, tick * 25 + '%'))),
          daily.map((day, index) => h('g', { key: day.date },
            h('title', null, [day.date, ...series.map(key => labels[key] + ' ' + day[key]), '按时率 ' + percent(day.onTimeRate)].join(' · ')),
            series.map((key, i) => day[key] ? h('g', { key },
              h('rect', { x: center(index) + (i - 2) * 19 + 2, y: y(day[key]), width: 15, height: baseline - y(day[key]), rx: 2, className: 'dsh-ts-seg-' + key }),
              h('text', { x: center(index) + (i - 2) * 19 + 9.5, y: y(day[key]) - 6, textAnchor: 'middle' }, day[key])) : null),
            h('text', { x: center(index), y: baseline + 20, textAnchor: 'middle' }, day.label))),
          rates.length > 1 ? h('polyline', { className: 'dsh-ts-rate-line', points: rates.map(point => point.x + ',' + point.y).join(' ') }) : null,
          rates.map(point => h('g', { key: point.date },
            h('circle', { className: 'dsh-ts-rate-point', cx: point.x, cy: point.y, r: 3.5 }),
            h('title', null, point.date + ' 按时完成率 ' + point.rate + '%'))))));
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

  const columns = [
    ['name', '负责人'], ['total', '负责事项'], ['done', '已完成'], ['onTime', '按时完成'],
    ['overdue', '逾期完成'], ['incomplete', '未完成'], ['overdueOpen', '未完成逾期'], ['overdueRate', '个人逾期率'],
  ];

  function PeopleTable({ rows, sort, setSort, detail }) {
    function cell(row, key, label) {
      if (key === 'name') return h('td', { key },
        h('button', { type: 'button', className: 'dsh-ts-person', 'aria-label': '查看 ' + row.name + ' 的个人任务',
          onClick: () => detail(row, 'all') },
          h('span', { className: 'dsh-ts-avatar', 'aria-hidden': true }, row.name.trim().slice(0, 1)), row.name));
      if (key === 'overdueRate') return h('td', { key, className: 'num' },
        h('div', { className: 'dsh-ts-rank-rate' },
          h('span', { className: 'track', 'aria-hidden': true },
            h('i', { style: { width: number(row.overdueRate) + '%' } })),
          h('span', { className: 'rate-label' }, percent(row.overdueRate))));
      const value = number(row[key]);
      return h('td', { key, className: 'num' }, h('button', {
        type: 'button', className: 'dsh-ts-count ' + (tones[key] || ''),
        'aria-label': row.name + ' ' + label + ' ' + value,
        onClick: () => detail(row, key === 'total' ? 'all' : key),
      }, value));
    }
    return h('section', { className: 'dsh-ts-card', 'aria-labelledby': 'feishu-people-heading' },
      h('header', { className: 'dsh-ts-section-head' }, h('div', null,
        h('h2', { id: 'feishu-people-heading' }, '人员完成度排行'),
        h('p', null, '逾期完成含仍未完成的逾期任务。'))),
      rows.length ? h('div', { className: 'dsh-ts-scroll' },
        h('table', { className: 'dsh-ts-table dsh-ts-ranking' },
          h('colgroup', null, columns.map(([key]) => h('col', { key }))),
          h('thead', null, h('tr', null, columns.map(([key, label]) => h('th', {
            scope: 'col', key, className: key === 'name' ? '' : 'num',
            'aria-sort': sort.key === key ? (sort.dir < 0 ? 'descending' : 'ascending') : 'none',
          }, h('button', { type: 'button', onClick: () => setSort(prev => ({
            key, dir: prev.key === key ? -prev.dir : key === 'name' ? 1 : -1,
          })) }, label + (sort.key === key ? (sort.dir < 0 ? ' ↓' : ' ↑') : '')))))),
          h('tbody', null, rows.map(row => h('tr', { key: row.id },
            columns.map(([key, label]) => cell(row, key, label)))))))
        : h('p', { className: 'dsh-ts-empty muted' }, '这个范围没有对应人员的任务。'));
  }

  function Board({ hash }) {
    const report = window.DongboFeishuTeam;
    const { range, preset, setPreset, change } = report.useDateRange();
    const [group, setGroup] = useState('');
    const [person, setPerson] = useState('');
    const [sort, setSort] = useState({ key: 'overdueRate', dir: -1 });
    const [result, setResult] = useState(null);
    const [error, setError] = useState(null);
    const [loading, setLoading] = useState(false);
    const [refresh, setRefresh] = useState(0);
    const force = useRef(false);
    const busy = useRef(false);
    const returnPosition = useRef(null);
    const entry = readMemberRoute(hash);
    const inPerson = Boolean(entry);
    const scope = { ...range, preset, group };
    const scopeKey = JSON.stringify(scope);
    const valid = preset === 'all' || (range.from && range.to && range.from <= range.to);
    report.useVisibleRefresh(() => {
      if (!busy.current) setRefresh(n => n + 1);
    }, Boolean(valid && !inPerson));
    useEffect(() => {
      if (!valid || inPerson) return undefined;
      let active = true;
      let followUp;
      busy.current = true;
      setLoading(true);
      setError(null);
      const fresh = force.current;
      force.current = false;
      function show(data) {
        const effective = { ...scope, ...data.window };
        setResult({ data, scopeKey: JSON.stringify(effective) });
      }
      request('tasks', { ...scope, fresh: fresh ? '1' : '0' }).then(data => {
        if (!active) return;
        show(data);
        if (data.evidence?.more) {
          followUp = window.setTimeout(() => {
            readCompletionDetails('tasks', scope, data, () => active, show).catch(() => {});
          }, 250);
        }
      }).catch(failure => {
        if (active) setError(failure.message || '读取任务台账失败');
      }).finally(() => {
        if (active) {
          setLoading(false);
          busy.current = false;
        }
      });
      return () => { active = false; busy.current = false; window.clearTimeout(followUp); };
    }, [scopeKey, refresh, valid, inPerson]);

    useEffect(() => {
      if (inPerson) window.scrollTo(0, 0);
      else if (returnPosition.current != null) {
        const previousY = returnPosition.current;
        returnPosition.current = null;
        const frame = window.requestAnimationFrame(() => window.scrollTo(0, previousY));
        return () => window.cancelAnimationFrame(frame);
      }
      return undefined;
    }, [entry?.id, inPerson]);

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
    function detail(row, tab) {
      returnPosition.current = window.scrollY;
      const query = new URLSearchParams({
        ...scope, tab, as_of: source.asOf || '', read_at: source.readAt || '',
      });
      window.location.hash = memberRoute + encodeURIComponent(row.id) + '?' + query;
    }

    if (entry) {
      return h(PersonPage, {
        key: entry.id + ':' + entry.tab, entry, name: people.find(row => row.id === entry.id)?.name,
        onBack: () => returnPosition.current == null ? (window.location.hash = teamRoute) : window.history.back(),
      });
    }
    return h('div', { className: 'dsh-ts-root' },
      h('style', null, STYLE),
      h('header', { className: 'dsh-ts-head' },
        h('div', { className: 'dsh-ts-brand' },
          h('span', { className: 'dsh-ts-mark', 'aria-hidden': true }, h('i'), h('i'), h('i')),
          h('div', null, h('h1', null, '任务统计'), h('p', null, '团队交付与个人完成度'))),
        h('div', { className: 'dsh-ts-meta', role: 'status' },
          loading ? '正在同步任务台账…' : source.readAt ? '最近读取 ' + inputDate(source.readAt) : '',
          source.lastSyncedAt ? ' · 台账最近更新 ' + inputDate(source.lastSyncedAt) : '')),
      h('div', { className: 'dsh-ts-toolbar' },
        h('div', { className: 'dsh-ts-range' },
          [['thisMonth', '本月'], ['lastMonth', '上月'], ['all', '全部']].map(([key, label]) =>
            h('button', { key, type: 'button', 'aria-pressed': preset === key, onClick: () => setPreset(key) }, label))),
        h('div', { className: 'dsh-ts-filter' },
          h('label', null, '开始', h('input', { type: 'date', value: range.from, max: range.to || undefined, onChange: event => change('from', event.target.value) })),
          h('label', null, '结束', h('input', { type: 'date', value: range.to, min: range.from || undefined, onChange: event => change('to', event.target.value) })),
          h('label', null, '类型', h('select', { 'aria-label': '类型', value: group, onChange: event => { setPerson(''); setGroup(event.target.value); } },
            ['', '公司任务', '部门任务', '单个成员任务'].map(value => h('option', { value, key: value }, value || '全部类型')))),
          h('label', null, '人员', h('select', { 'aria-label': '人员', value: person, onChange: event => setPerson(event.target.value) },
            h('option', { value: '' }, '全部人员'),
            people.map(row => h('option', { value: row.id, key: row.id }, row.name))))),
        h('button', { className: 'dsh-ts-refresh', type: 'button', disabled: loading || !valid, onClick: refreshNow }, '刷新')),
      !valid ? h('div', { className: 'dsh-ts-muted-panel', role: 'status' }, '请选择完整且有效的起止日期。') : null,
      error && valid ? h(ErrorNotice, { message: error + (data ? '。当前显示上次读取的数据。' : ''), onRetry: refreshNow }) : null,
      data && valid ? h(React.Fragment, null,
        h('div', { className: 'dsh-ts-kpis', 'aria-label': '团队任务汇总' },
          [['total', '团队任务'], ['onTime', '团队按时完成'], ['lateDone', '团队逾期完成'], ['overdueOpen', '团队未完成逾期']].map(([key, label]) =>
            h('div', { className: 'dsh-ts-kpi ' + (tones[key] || ''), key },
              h('span', null, label), h('b', null, number(company[key])),
              key === 'total' ? h('small', null, '已完成 ' + number(company.done) + ' 件') : null))),
        h(Trend, { daily }),
        h(TeamExceptions, { items: data.overdueMissing?.tasks || [] }),
        h(PeopleTable, { rows, sort, setSort, detail }),
        h('p', { className: 'dsh-ts-note' },
          evidence.missingTime ? evidence.missingTime + ' 项已完成的个人记录缺少完工时间。' +
            (evidence.restricted ? ' 飞书应用暂时无法读取部分任务详情。' : '') : '单人和或签按整项完成时间判断，会签按个人完成时间。')) : null);
  }

  class Boundary extends React.Component {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    render() {
      if (this.state.failed) return h('div', { className: 'empty-state', role: 'alert' }, '任务统计暂时无法显示，请重新打开页面。');
      return this.props.children;
    }
  }
  return props => h(Boundary, null, h(Board, props));
}
