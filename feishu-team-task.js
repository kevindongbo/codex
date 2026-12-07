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

    .dsh-ts-layout {
      display: grid;
      grid-template-columns: minmax(0,1fr);
      align-items: start;
      gap: 16px;
    }

    .dsh-ts-layout.has-person {
      grid-template-columns: minmax(0,1fr) minmax(290px,27%);
    }

    .dsh-ts-main { min-width: 0; }
    .dsh-ts-kpi { border-top: 3px solid #8a9fb0; }
    .dsh-ts-kpi.good { border-top-color: #6ba887; }
    .dsh-ts-kpi.warn { border-top-color: #d8a250; }
    .dsh-ts-kpi.bad { border-top-color: #c57d75; }
    .dsh-ts-kpi small { color: var(--ts-muted); font-size: 12px; }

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
      padding: 3px 7px;
      min-width: 25px;
      background: #edf3f5;
    }

    .dsh-ts-root button.dsh-ts-count.good { background: #e9f4ed; color: var(--ts-good); }
    .dsh-ts-root button.dsh-ts-count.warn { background: #fff3e2; color: var(--ts-warn); }
    .dsh-ts-root button.dsh-ts-count.bad { background: #f9e9e6; color: var(--ts-bad); }
    .dsh-ts-root button.dsh-ts-person:hover, .dsh-ts-root button.dsh-ts-count:hover { text-decoration: underline; }
    .dsh-ts-table tr[data-selected=true] { background: #eaf4f4; }
    .dsh-ts-rank-rate { justify-content: flex-end; }

    .dsh-ts-rank-rate .track {
      width: 50px;
      height: 5px;
      border-radius: 3px;
      overflow: hidden;
      background: #e4ebee;
    }

    .dsh-ts-rank-rate i { display: block; height: 100%; background: #bf8351; }

    .dsh-ts-drawer {
      position: sticky;
      top: 94px;
      height: auto;
      width: 100%;
      max-height: calc(100dvh - 112px);
      border: 1px solid var(--ts-border);
      border-radius: 12px;
      outline-offset: -2px;
    }

    .dsh-ts-drawer:focus { outline: none; }
    .dsh-ts-drawer-head { padding: 13px; }
    .dsh-ts-drawer-body { padding: 10px; }
    .dsh-ts-task h3 { font-size: 14px; font-weight: 650; }
    .dsh-ts-task a { text-decoration: none; }
    .dsh-ts-task a:hover { text-decoration: underline; }

    @media(max-width:1100px) {
      .dsh-ts-layout.has-person { grid-template-columns: minmax(0,1fr); }
      .dsh-ts-drawer { grid-row: 1; position: relative; top: 0; max-height: 65vh; scroll-margin-top: 90px; }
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
    }
  `;
  const statuses = {
    done: '已完成',
    onTime: '按时完成',
    lateDone: '逾期完成',
    overdueOpen: '未完成逾期',
    open: '未完成',
    completed: '已完成',
    incomplete: '未完成',
  };
  const tabs = ['done', 'onTime', 'lateDone', 'incomplete', 'overdueOpen'];
  const tones = { onTime: 'good', done: 'good', lateDone: 'warn', overdueOpen: 'bad' };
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

  function Drawer({ entry, scope, source, onClose, onEvidence }) {
    const rail = useRef(null);
    const [tab, setTab] = useState(entry.status);
    const [state, setState] = useState({ loading: true });
    const [retry, setRetry] = useState(0);
    useEffect(() => {
      const panel = rail.current;
      if (window.matchMedia('(max-width: 1100px)').matches) panel.scrollIntoView({ block: 'start' });
      panel.focus({ preventScroll: true });
    }, []);
    useEffect(() => {
      let active = true;
      setState(state => ({ ...state, error: null, loading: true }));
      const params = { ...scope, id: entry.person.id, as_of: source.asOf || '', read_at: source.readAt || '' };
      request('tasks/person', params).then(data => {
        if (!active) return;
        setState({ data });
        if (data.evidence?.more) {
          request('tasks/person', { ...params, evidence: '1' }).then(updated => {
            if (!active) return;
            setState({ data: updated });
            onEvidence(updated.person, updated.source);
          }).catch(() => {});
        }
      }).catch(error => {
        if (active) setState({ error: error.message || '读取个人明细失败' });
      });
      return () => { active = false; };
    }, [entry.person.id, scope.from, scope.to, scope.group, source.asOf, source.readAt, retry]);

    const { data, loading, error } = state;
    const groups = data?.groups || {};
    const list = key => key === 'done' ? ['lateDone', 'onTime', 'completed'].flatMap(status => groups[status] || []) :
      key === 'incomplete' ? ['overdueOpen', 'open'].flatMap(status => groups[status] || []) : groups[key] || [];
    const items = list(tab);
    return h('aside', { className: 'dsh-ts-drawer', ref: rail, tabIndex: -1, 'aria-labelledby': 'feishu-person-heading',
      onKeyDown: event => { if (event.key === 'Escape') onClose(); } },
      h('div', { className: 'dsh-ts-drawer-head' },
        h('div', null, h('h2', { id: 'feishu-person-heading' }, entry.person.name + ' · 个人交付'),
          h('p', { className: 'dsh-ts-meta' }, '北京时间')),
        h('button', { type: 'button', onClick: onClose }, '关闭')),
      h('div', { className: 'dsh-ts-drawer-body' },
        error ? h(ErrorNotice, { message: error, onRetry: () => setRetry(n => n + 1) }) : null,
        loading ? h('p', { role: 'status' }, '正在读取个人任务…') : null,
        data ? h(React.Fragment, null,
          h('nav', { className: 'dsh-ts-tabs', 'aria-label': '按个人结果筛选' },
            tabs.map(key => h('button', {
              key, type: 'button', 'aria-pressed': tab === key, onClick: () => setTab(key),
            }, statuses[key] + ' ' + list(key).length))),
          items.length ? items.map(task => h('article', { className: 'dsh-ts-task', key: task.id },
            h('h3', null, taskTitle(task)),
            h('div', { className: 'dsh-ts-facts' },
              h('span', null, '截止 ', h('b', null, dueLabel(task))),
              ['completed', 'onTime', 'lateDone'].includes(task.status)
                ? h('span', null, '本人完成 ', h('b', null, completionLabel(task))) : null,
              task.delayMs > 0 ? h('span', { className: 'bad' }, '逾期 ' + delayLabel(task.delayMs)) : null),
            h('div', { className: 'dsh-ts-state ' + (tones[task.status] || 'muted') }, statuses[task.status])))
            : h('p', { className: 'dsh-ts-empty muted' }, '此类任务没有记录。')) : null));
  }

  function Trend({ daily }) {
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
        h('div', null, h('h2', { id: 'feishu-task-trend' }, '近 7 天完成度对比'),
          h('p', null, '按团队任务截止日统计')),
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
    ['lateDone', '逾期完成'], ['incomplete', '未完成'], ['overdueOpen', '未完成逾期'], ['overdueRate', '个人逾期率'],
  ];

  function PeopleTable({ rows, sort, setSort, detail, selected }) {
    function cell(row, key, label) {
      if (key === 'name') return h('td', { key },
        h('button', { type: 'button', className: 'dsh-ts-person', 'aria-label': '查看 ' + row.name + ' 的个人任务',
          onClick: () => detail(row, 'done') },
          h('span', { className: 'dsh-ts-avatar', 'aria-hidden': true }, row.name.trim().slice(0, 1)), row.name));
      if (key === 'overdueRate') return h('td', { key, className: 'num' },
        h('div', { className: 'dsh-ts-rank-rate' },
          h('span', { className: 'track', 'aria-hidden': true },
            h('i', { style: { width: number(row.overdueRate) + '%' } })),
          percent(row.overdueRate)));
      const value = number(row[key]);
      const clickable = tabs.includes(key) && value > 0;
      return h('td', { key, className: 'num' }, clickable ? h('button', {
        type: 'button', className: 'dsh-ts-count ' + (tones[key] || ''),
        'aria-label': row.name + ' ' + label + ' ' + value,
        onClick: () => detail(row, key),
      }, value) : value);
    }
    return h('section', { className: 'dsh-ts-card', 'aria-labelledby': 'feishu-people-heading' },
      h('header', { className: 'dsh-ts-section-head' }, h('div', null,
        h('h2', { id: 'feishu-people-heading' }, '人员完成度排行'),
        h('p', null, '点击负责人或任务数，查看个人任务明细。'))),
      rows.length ? h('div', { className: 'dsh-ts-scroll' },
        h('table', { className: 'dsh-ts-table' },
          h('thead', null, h('tr', null, columns.map(([key, label]) => h('th', {
            scope: 'col', key, className: key === 'name' ? '' : 'num',
            'aria-sort': sort.key === key ? (sort.dir < 0 ? 'descending' : 'ascending') : 'none',
          }, h('button', { type: 'button', onClick: () => setSort(prev => ({
            key, dir: prev.key === key ? -prev.dir : key === 'name' ? 1 : -1,
          })) }, label + (sort.key === key ? (sort.dir < 0 ? ' ↓' : ' ↑') : '')))))),
          h('tbody', null, rows.map(row => h('tr', { key: row.id, 'data-selected': row.id === selected },
            columns.map(([key, label]) => cell(row, key, label)))))))
        : h('p', { className: 'dsh-ts-empty muted' }, '这个范围没有对应人员的任务。'));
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
    const scope = { ...range, preset, group };
    const scopeKey = JSON.stringify(scope);
    const valid = preset === 'all' || (range.from && range.to && range.from <= range.to);
    report.useVisibleRefresh(() => {
      if (!busy.current && !drawer) setRefresh(n => n + 1);
    }, Boolean(valid));
    useEffect(() => {
      if (!valid) return undefined;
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
            request('tasks', { ...scope, evidence: '1' }).then(updated => {
              if (active) show(updated);
            }).catch(() => {});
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
      setDrawer({ person: row, status });
    }
    function updatePerson(row, reading) {
      if (!row) return;
      setResult(current => {
        if (!current || current.scopeKey !== scopeKey || current.data.source?.readAt !== reading?.readAt) return current;
        return { ...current, data: { ...current.data, people: current.data.people.map(person =>
          person.id === row.id ? row : person) } };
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
      data && valid ? h('div', { className: 'dsh-ts-layout' + (drawer ? ' has-person' : '') },
        h('div', { className: 'dsh-ts-main' },
        h('div', { className: 'dsh-ts-kpis', 'aria-label': '团队任务汇总' },
          [['total', '团队任务'], ['onTime', '按时完成'], ['lateDone', '逾期完成'], ['overdueOpen', '未完成逾期']].map(([key, label]) =>
            h('div', { className: 'dsh-ts-kpi ' + (tones[key] || ''), key },
              h('span', null, label), h('b', null, number(company[key])),
              key === 'total' ? h('small', null, '已完成 ' + number(company.done) + ' 件') : null))),
        h(Trend, { daily }),
        h(TeamExceptions, { items: data.overdueMissing?.tasks || [] }),
        h(PeopleTable, { rows, sort, setSort, detail, selected: drawer?.person.id }),
        h('p', { className: 'dsh-ts-note' },
          '按时与逾期按可确认的时间统计。无个人时间的已完成事项可在「已完成」查看。' +
          (evidence.unassigned ? ' · ' + evidence.unassigned + ' 件未指派' : ''))),
        drawer ? h(Drawer, { key: drawer.person.id + ':' + drawer.status, entry: drawer, scope, source, onEvidence: updatePerson,
          onClose: () => setDrawer(null) }) : null) : null);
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
