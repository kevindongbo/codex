// Task reporting for the Feishu Team module. All status decisions come from the report API.
function __taskStats() {
  'use strict';
  const h = React.createElement;
  const { useEffect, useRef, useState } = React;
  const STYLE = `
    .dsh-ts-root {
      --ts-border: var(--feishu-report-border);
      --ts-muted: var(--feishu-report-muted);
      --ts-brand: var(--teal-dark);
      --ts-warn: var(--feishu-report-warn);
      --ts-bad: #a13c3c;
      --ts-good: #23774e;
      color: var(--navy-strong);
      max-width: var(--feishu-report-width);
      margin: 0 auto;
      min-width: 0;
      font-size: 13px;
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
      margin-bottom: var(--feishu-report-gap);
    }

    .dsh-ts-head h1 {
      font-size: 22px;
      font-weight: 650;
      line-height: 1.3;
    }

    .dsh-ts-head .dsh-ts-meta {
      font-variant-numeric: tabular-nums;
    }

    .dsh-ts-head p,.dsh-ts-meta,.dsh-ts-section-head p,.dsh-ts-note {
      font-size: 12px;
      color: var(--ts-muted);
      line-height: 1.55;
    }

    .dsh-ts-section-head h2 {
      font-size: 15px;
      font-weight: 650;
    }

    .dsh-ts-toolbar {
      justify-content: flex-start;
      padding: 9px 12px;
      margin-bottom: var(--feishu-report-gap);
    }

    .dsh-ts-range,.dsh-ts-filter,.dsh-ts-tabs,.dsh-ts-key {
      display: flex;
      align-items: center;
      gap: 7px;
      flex-wrap: wrap;
    }

    .dsh-ts-range {
      padding: 2px;
      gap: 2px;
      border-radius: 8px;
      background: var(--feishu-report-table-head);
    }

    .dsh-ts-root .dsh-ts-range button {
      min-height: 28px;
      border-color: transparent;
      background: transparent;
    }

    .dsh-ts-root .dsh-ts-range button[aria-pressed=true] {
      border-color: var(--ts-border);
      background: var(--paper);
      font-weight: 600;
    }

    .dsh-ts-filter label {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--ts-muted);
    }

    .dsh-ts-card,.dsh-ts-toolbar,.dsh-ts-kpi {
      border: 1px solid var(--ts-border);
      background: var(--paper);
      border-radius: var(--feishu-report-radius);
    }

    .dsh-ts-card {
      margin-top: var(--feishu-report-gap);
      overflow: clip;
    }

    .dsh-ts-section-head {
      padding: 12px 15px;
    }

    .dsh-ts-kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit,minmax(128px,1fr));
      gap: 10px;
      margin-bottom: var(--feishu-report-gap);
    }

    .dsh-ts-kpi {
      --kpi-tone: var(--navy-strong);
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      min-height: 76px;
      padding: 11px 14px;
    }

    .dsh-ts-kpi b {
      color: var(--kpi-tone);
      font-size: 22px;
      display: block;
      margin-top: 5px;
      line-height: 1.15;
      font-weight: 650;
      font-variant-numeric: tabular-nums;
    }

    .dsh-ts-kpi span {
      color: var(--ts-muted);
      font-size: 12px;
    }

    .dsh-ts-kpi span::before {
      content: "";
      display: inline-block;
      margin-right: 6px;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--kpi-tone);
      vertical-align: 1px;
      opacity: .78;
    }

    .dsh-ts-root button,.dsh-ts-filter :where(input,select) {
      border: 1px solid var(--ts-border);
      border-radius: 8px;
      min-height: 32px;
      padding: 5px 9px;
      background: var(--paper);
      color: var(--navy-strong);
      font-size: 12px;
    }

    .dsh-ts-root button {
      cursor: pointer;
    }

    .dsh-ts-root button:disabled {
      cursor: default;
      opacity: .65;
    }

    .dsh-ts-root button[aria-pressed=true] {
      color: var(--ts-brand);
      background: var(--teal-soft);
      border-color: #bbdade;
    }

    .dsh-ts-root button.dsh-ts-refresh {
      background: var(--ts-brand);
      color: var(--paper);
      border-color: var(--ts-brand);
    }

    .dsh-ts-root button:where(:hover):not(:disabled) {
      border-color: #a8c5ce;
    }

    .dsh-ts-root :where(button,a,input,select,summary,[tabindex]):focus-visible {
      outline: 2px solid var(--ts-brand);
      outline-offset: 1px;
    }

    .dsh-ts-scroll {
      overflow-x: auto;
      scrollbar-width: thin;
    }

    .dsh-ts-scroll:focus-visible {
      outline-offset: -2px;
    }

    .dsh-ts-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
      white-space: nowrap;
    }

    .dsh-ts-table :where(th,td) {
      padding: 6px 12px;
      border-bottom: 1px solid #edf1f3;
      text-align: left;
    }

    .dsh-ts-table th {
      background: var(--feishu-report-table-head);
      color: var(--ts-muted);
      font-weight: 600;
    }

    .dsh-ts-table th button {
      padding: 0;
      border: 0;
      background: transparent;
      color: inherit;
      font-weight: 600;
    }

    .dsh-ts-ranking th[aria-sort=ascending],.dsh-ts-ranking th[aria-sort=descending] {
      color: var(--ts-brand);
    }

    .dsh-ts-table .num {
      text-align: center;
      font-variant-numeric: tabular-nums;
    }

    .dsh-ts-ranking {
      table-layout: fixed;
      min-width: 672px;
    }

    .dsh-ts-ranking col:first-child { width: 19%; }
    .dsh-ts-ranking col:last-child { width: max(112px, 13%); }
    .dsh-ts-ranking th,.dsh-ts-ranking td { font-size: 12px; }

    .dsh-ts-table tbody tr:hover {
      background: #f4f9fa;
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
      padding: 10px 14px;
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
      color: var(--ts-muted);
      font-size: 11.5px;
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
      padding: 11px 15px;
      font-weight: 600;
    }

    .dsh-ts-root details summary::marker {
      color: var(--ts-brand);
    }

    .dsh-ts-owner {
      display: inline-block;
      border-radius: 12px;
      padding: 1px 6px;
      background: #fbefed;
      color: var(--ts-bad);
      margin-right: 4px;
    }

    .dsh-ts-person-nav {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
    }

    .dsh-ts-person-list { padding: 0 15px 12px; }
    .dsh-ts-person-list .dsh-ts-tabs { margin-bottom: 10px; }

    .dsh-ts-task {
      border: 1px solid var(--ts-border);
      border-radius: 9px;
      padding: 10px 12px;
      margin-top: 7px;
    }

    .dsh-ts-task-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 4px 12px;
      flex-wrap: wrap;
      margin-bottom: 4px;
    }

    .dsh-ts-task h3 {
      font-size: 13px;
      font-weight: 600;
      overflow-wrap: anywhere;
    }

    .dsh-ts-task a {
      color: inherit;
    }

    .dsh-ts-facts {
      display: flex;
      gap: 3px 14px;
      flex-wrap: wrap;
      font-size: 12px;
      color: var(--ts-muted);
    }

    .dsh-ts-facts b {
      font-weight: 600;
      color: #20374a;
    }

    .dsh-ts-signing {
      margin-top: 6px;
      font-size: 12px;
      text-align: start;
      color: var(--ts-muted);
    }

    .dsh-ts-root .dsh-ts-signing summary {
      padding: 4px 0;
      color: var(--ts-brand);
      font-weight: 550;
    }

    .dsh-ts-signers {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      list-style: none;
      margin: 5px 0 2px;
      padding: 0;
    }

    .dsh-ts-signers li {
      display: flex;
      flex-wrap: wrap;
      gap: 3px 7px;
      padding: 3px 7px;
      border: 1px solid var(--ts-border);
      border-radius: 5px;
    }

    .dsh-ts-state {
      font-size: 11.5px;
      font-weight: 550;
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
      width: 38px;
      height: 38px;
      border-radius: 10px;
      gap: 3px;
      align-items: end;
      padding-bottom: 11px;
    }

    .dsh-ts-mark i {
      width: 4px;
      height: 9px;
      border-radius: 2px 2px 0 0;
      background: currentColor;
    }

    .dsh-ts-mark i:nth-child(2) { height: 16px; }
    .dsh-ts-mark i:nth-child(3) { height: 12px; }

    .dsh-ts-kpi.good { --kpi-tone: var(--ts-good); }
    .dsh-ts-kpi.warn { --kpi-tone: var(--ts-warn); }
    .dsh-ts-kpi.bad { --kpi-tone: var(--ts-bad); }
    .dsh-ts-kpi small { color: var(--ts-muted); font-size: 11.5px; }
    .dsh-ts-root button.dsh-ts-kpi { min-height: 76px; padding: 11px 14px; text-align: left; border-radius: var(--feishu-report-radius); }

    .dsh-ts-chart {
      overflow-x: auto;
      scrollbar-width: thin;
      padding: 0 12px 5px;
    }

    .dsh-ts-chart svg {
      display: block;
      width: 100%;
      min-width: 480px;
      height: clamp(176px, 20vw, 223px);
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
      color: inherit;
      text-decoration: none;
    }

    .dsh-ts-root button.dsh-ts-person {
      width: fit-content;
      max-width: 100%;
      padding: 0 2px;
      text-align: left;
      color: var(--navy-strong);
      font-weight: 550;
    }

    .dsh-ts-person .dsh-ts-name {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .dsh-ts-avatar {
      border-radius: 50%;
      width: 23px;
      height: 23px;
      font-size: 11px;
      font-weight: 600;
    }

    .dsh-ts-head .dsh-ts-avatar { width: 38px; height: 38px; font-size: 15px; }

    .dsh-ts-root button.dsh-ts-count {
      display: inline-grid;
      place-items: center;
      min-width: 32px;
      min-height: 26px;
      padding: 2px 5px;
      font-size: 13px;
      font-weight: 600;
      line-height: 1.2;
      font-variant-numeric: tabular-nums;
    }

    .dsh-ts-root button.dsh-ts-count.good { color: var(--ts-good); }
    .dsh-ts-root button.dsh-ts-count.warn { background: #fcf4e8; color: var(--ts-warn); }
    .dsh-ts-root button.dsh-ts-count.bad { background: #fbefed; color: var(--ts-bad); }
    .dsh-ts-root button.dsh-ts-count.is-zero { color: var(--ts-muted); font-weight: 400; }
    .dsh-ts-root button.dsh-ts-person:hover, .dsh-ts-root button.dsh-ts-count:hover { text-decoration: underline; }
    .dsh-ts-rank-rate { justify-content: center; font-size: 12px; gap: 7px; }
    .dsh-ts-rank-rate .rate-label { min-width: 38px; text-align: right; }

    .dsh-ts-rank-rate .track {
      width: clamp(24px, 3vw, 48px);
      height: 5px;
      border-radius: 3px;
      overflow: hidden;
      background: #e4ebee;
    }

    .dsh-ts-rank-rate i { display: block; height: 100%; background: #bf8351; }

    .dsh-ts-task a { text-decoration: none; }
    .dsh-ts-task a:hover { text-decoration: underline; }

    @media(max-width:640px) {
      .dsh-ts-toolbar {
        align-items: flex-start;
      }
      .dsh-ts-filter {
        gap: 10px;
      }
      .dsh-ts-head h1 {
        font-size: 20px;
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
  const percent = value => Number.isFinite(value) ? Math.round(value * 10) / 10 + '%' : '—';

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
    return task.evidence === 'shared' ? '暂无整项完成时间' : '飞书未返回个人时间';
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

  function reportScope(params, period) {
    if (!period?.from || !period.to) return params;
    return { ...params, from: period.from, to: period.to, preset: 'custom' };
  }

  async function readCompletionDetails(path, params, initial, active, update) {
    const reading = reportScope(params, initial.window);
    let data = initial;
    for (let batch = 0; batch < 4 && data.evidence?.more && active() && !document.hidden; batch++) {
      data = await request(path, { ...reading, evidence: '1' });
      if (active()) update(data);
    }
  }

  function taskTitle(task) {
    return task.link
      ? h('a', { href: task.link, target: '_blank', rel: 'noopener noreferrer' }, task.title)
      : task.title;
  }

  function TaskSigners({ signing }) {
    if (!signing) return null;
    if (!signing.total) return h('span', { className: 'dsh-ts-signing' }, '暂无负责人名单');
    const labels = { signed: '已签', unsigned: '未签', unknown: '状态未返回' };
    const counts = signing.total + ' 位负责人 · ' + signing.signed + ' 已签 · ' + signing.unsigned + ' 未签';
    const missing = signing.unknown ? ' · ' + signing.unknown + ' 状态未返回' : '';
    return h('details', { className: 'dsh-ts-signing' },
      h('summary', null, counts + missing),
      signing.anyDone ? h('div', null, '或签任务已完成，其他负责人无需再签。') : null,
      h('ul', { className: 'dsh-ts-signers' }, signing.members.map(person => h('li', { key: person.id },
        h('b', null, person.name || '姓名未返回'),
        h('span', { className: person.state === 'signed' ? 'good' : undefined }, labels[person.state]),
        person.completedAt ? h('time', { dateTime: new Date(person.completedAt).toISOString() }, inputDate(person.completedAt)) : null))));
  }

  function ErrorNotice({ message, onRetry }) {
    return h('div', { className: 'dsh-ts-error', role: 'alert' },
      h('span', null, message),
      h('button', { type: 'button', onClick: onRetry }, '重试'));
  }

  function canRetainData(error, receivedAt) {
    return Date.now() - (receivedAt || 0) < 15 * 60_000 &&
      (!error.status || error.status === 408 || error.status === 429 || error.status >= 500);
  }

  function hasSourceGaps(source) {
    return Boolean(source?.auth || ['cached', 'unavailable', 'restricted'].includes(source?.ledger?.state) ||
      ['partial', 'unavailable', 'restricted'].includes(source?.native?.state));
  }

  function TaskSourceNotice({ source }) {
    if (!source) return null;
    const { auth, ledger, native } = source;
    const messages = [];
    const code = item => item?.code ? '（飞书错误码 ' + item.code + '）' : '';
    const ledgerTimeout = ledger?.reason === 'timeout';
    if (auth) {
      messages.push('飞书应用鉴权失败' + code(auth) + '。');
      if (ledger?.readAt || native?.cached) messages.push('当前显示上次成功读取的数据。');
    } else {
      if (ledger?.state === 'cached') {
        messages.push((ledgerTimeout ? '任务台账读取超时' : '任务台账本次未更新') +
          code(ledger) + '，沿用 ' + inputDate(ledger.readAt) + ' 读取的数据。');
      } else if (ledger?.state === 'restricted') {
        messages.push('任务台账读取受限' + code(ledger) + '，请核对 ERP 应用对任务明细表的读取权限。');
      } else if (ledger?.state === 'unavailable') {
        messages.push((ledgerTimeout ? '任务台账读取超时' : '本次未能读取任务台账') + code(ledger) + '。');
      }
      if (native?.state === 'empty') {
        messages.push('目前按任务明细台账统计。新任务需加入飞书工作清单，并把 ERP 应用设为清单的可阅读协作者。');
      } else if (native?.state === 'restricted') {
        messages.push(native.reason === 'scope'
          ? 'ERP 应用的「查看任务清单」权限尚未生效' + code(native) + '，请核对应用身份权限及已发布版本。'
          : '工作清单读取受限' + code(native) + '，请核对 ERP 应用是否为该清单的可阅读协作者。');
      } else if (native?.state === 'partial' || native?.state === 'unavailable') {
        messages.push((native.state === 'partial' ? '部分飞书任务清单本次未更新' : '本次未能读取飞书任务清单') + code(native) + '。');
        if (native.cached) messages.push(native.cached + ' 个清单沿用上次成功读取的数据。');
      }
    }
    return messages.length ? h('div', { className: 'dsh-ts-muted-panel', role: 'status' },
      messages.map(message => h('p', { key: message }, message))) : null;
  }

  function CompletionNotice({ evidence, missingTime }) {
    const messages = [];
    if (missingTime) messages.push(missingTime + ' 项已完成记录没有可用的完成时间。');
    if (evidence?.scopeMissing) messages.push('读取会签个人时间需要 ERP 应用的「查看任务信息」权限（task:task:read）。');
    if (evidence?.taskAccessRejected) messages.push('飞书拒绝读取 ' + evidence.taskAccessRejected + ' 项任务的详情（1470403）。请让任务清单所有者将 ERP 对接应用加为可阅读协作者。');
    else if (!evidence?.scopeMissing && evidence?.restricted) messages.push('部分任务的详情读取被飞书拒绝，请核对这些任务所属清单的协作者。');
    if (evidence?.connection || evidence?.unavailable) messages.push('部分个人完成时间暂未读取成功，可刷新重试。');
    return messages.length ? h('p', { className: 'dsh-ts-note' }, messages.join(' ')) : null;
  }

  function latestRead(source) {
    if (source?.ledger || source?.native?.readAt) {
      return Math.max(source.ledger?.readAt || 0, source.native?.readAt || 0);
    }
    return source?.readAt || 0;
  }

  function recordedAt(data) {
    const age = data.serverNow - latestRead(data.source);
    return Date.now() - (Number.isFinite(age) ? Math.max(0, age) : 0);
  }

  function PersonPage({ entry, name, onBack }) {
    const [tab, setTab] = useState(entry.tab);
    const [allHistory, setAllHistory] = useState(false);
    const [state, setState] = useState({});
    const [retry, setRetry] = useState(0);
    const force = useRef(false);
    const busy = useRef(false);
    const scope = allHistory ? { preset: 'all', from: '', to: '', group: '' } : entry.scope;
    const scopeKey = JSON.stringify({ ...scope, id: entry.id });
    window.DongboFeishuTeam.useVisibleRefresh(() => {
      if (!busy.current) setRetry(n => n + 1);
    }, true, 60_000);
    function refreshNow() {
      force.current = true;
      setRetry(n => n + 1);
    }
    useEffect(() => {
      let active = true;
      busy.current = true;
      setState(current => ({ ...(current.scopeKey === scopeKey ? current : {}), scopeKey, loading: true, error: null }));
      const fresh = force.current;
      force.current = false;
      const params = {
        ...scope, id: entry.id,
        as_of: allHistory || fresh ? '' : entry.asOf, read_at: allHistory || fresh ? '' : entry.readAt,
      };
      function show(data) {
        if (active) setState({ scopeKey, data, receivedAt: recordedAt(data) });
      }
      request('tasks/person', fresh ? { ...params, fresh: '1' } : params).then(data => {
        if (!active) return;
        show(data);
        return readCompletionDetails('tasks/person', params, data, () => active, show);
      }).catch(error => {
        if (active) setState(current => ({
          ...(canRetainData(error, current.receivedAt) ? current : {}), scopeKey, error, loading: false,
        }));
      }).finally(() => {
        if (active) busy.current = false;
      });
      return () => { active = false; busy.current = false; };
    }, [scopeKey, entry.asOf, entry.readAt, retry]);

    const { data, loading, error } = state.scopeKey === scopeKey ? state : { loading: true };
    const source = error?.data?.source || data?.source;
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
    const period = data?.window || scope;
    const rangeLabel = period.from && period.to ? period.from + ' 至 ' + period.to : '全部日期';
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
          h('button', { type: 'button', className: 'dsh-ts-refresh', disabled: loading, onClick: refreshNow }, '刷新'))),
      loading ? h('p', { role: 'status' }, data ? '正在刷新，当前显示上次读取的数据。' : '正在读取个人任务…') : null,
      error ? h(ErrorNotice, {
        message: (error.message || '读取个人明细失败') + (data ? '。当前显示上次读取的数据。' : ''),
        onRetry: refreshNow,
      }) : null,
      h(TaskSourceNotice, { source }),
      data && !member ? h('p', { className: 'dsh-ts-empty muted' }, hasSourceGaps(source)
        ? '本次可读取的数据中暂无该成员的任务。' : '当前区间暂无该成员的任务。') : null,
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
              h('div', { className: 'dsh-ts-task-head' },
                h('h3', null, taskTitle(task)),
                h('span', { className: 'dsh-ts-state ' + (tones[task.status] || 'muted') },
                  task.status === 'overdueOpen' ? '逾期完成 · 仍未完成' : statuses[task.status])),
              h('div', { className: 'dsh-ts-facts' },
                h('span', null, task.mode),
                h('span', null, '截止 ', h('b', null, dueLabel(task))),
                ['completed', 'onTime', 'lateDone'].includes(task.status)
                  ? h('span', null, task.evidence === 'shared' ? '整项完成 ' : '本人完成 ', h('b', null, completionLabel(task))) : null,
                task.delayMs > 0 ? h('span', { className: 'bad' }, '逾期 ' + delayLabel(task.delayMs)) : null),
              h(TaskSigners, { signing: task.signing })))
              : h('p', { className: 'dsh-ts-empty muted' }, '此类任务没有记录。'))),
        h(CompletionNotice, { evidence: data.evidence, missingTime: member.missingTime })) : null);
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
          h('thead', null, h('tr', null, ['任务', '截止', '逾期时长', '签署进度'].map(label => h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, items.map(task => h('tr', { key: task.id },
            h('td', { className: 'dsh-ts-task-title' }, taskTitle(task)),
            h('td', null, dueLabel(task)),
            h('td', null, delayLabel(task.delayMs)),
            h('td', null, task.signing ? h(TaskSigners, { signing: task.signing }) : task.candidates?.length ? h(React.Fragment, null,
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
          h('span', { className: 'dsh-ts-avatar', 'aria-hidden': true }, row.name.trim().slice(0, 1)),
          h('span', { className: 'dsh-ts-name', title: row.name }, row.name)));
      if (key === 'overdueRate') return h('td', { key, className: 'num' },
        h('div', { className: 'dsh-ts-rank-rate' },
          h('span', { className: 'track', 'aria-hidden': true },
            h('i', { style: { width: number(row.overdueRate) + '%' } })),
          h('span', { className: 'rate-label' }, percent(row.overdueRate))));
      const value = number(row[key]);
      return h('td', { key, className: 'num' }, h('button', {
        type: 'button', className: 'dsh-ts-count ' + (value === 0 ? 'is-zero' : tones[key] || ''),
        'aria-label': row.name + ' ' + label + ' ' + value,
        onClick: () => detail(row, key === 'total' ? 'all' : key),
      }, value));
    }
    return h('section', { className: 'dsh-ts-card', 'aria-labelledby': 'feishu-people-heading' },
      h('header', { className: 'dsh-ts-section-head' }, h('div', null,
        h('h2', { id: 'feishu-people-heading' }, '人员完成度排行'),
        h('p', null, '逾期完成含仍未完成的逾期任务。'))),
      rows.length ? h('div', { className: 'dsh-ts-scroll', role: 'region', tabIndex: 0, 'aria-label': '人员任务统计表' },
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
    }, Boolean(valid && !inPerson), 60_000);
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
        setResult({ data, scopeKey, receivedAt: recordedAt(data) });
      }
      function fail(failure) {
        if (!active) return;
        setError({ failure, scopeKey });
        setResult(current => current?.scopeKey === scopeKey && canRetainData(failure, current.receivedAt) ? current : null);
      }
      request('tasks', { ...scope, fresh: fresh ? '1' : '0' }).then(data => {
        if (!active) return;
        show(data);
        if (data.evidence?.more) {
          followUp = window.setTimeout(() => {
            readCompletionDetails('tasks', scope, data, () => active, show).catch(fail);
          }, 250);
        }
      }).catch(fail).finally(() => {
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
    const failure = error?.scopeKey === scopeKey ? error.failure : null;
    const readAt = latestRead(source);
    const groupOptions = [...new Set(['', '公司任务', '部门任务', '单个成员任务', ...(result?.data?.taskGroups || []), group])];
    const displayedRange = data?.window || range;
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
        ...reportScope(scope, data?.window), tab, as_of: source.asOf || '', read_at: source.readAt || '',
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
          loading && data ? '正在同步飞书任务…' : readAt ? '最近成功读取 ' + inputDate(readAt) : '',
          source.native?.state === 'ready' ? ' · 原生清单 ' + source.native.listCount + ' 个' : '',
          source.lastSyncedAt ? ' · 台账最近更新 ' + inputDate(source.lastSyncedAt) : '')),
      h('div', { className: 'dsh-ts-toolbar' },
        h('div', { className: 'dsh-ts-range' },
          [['thisMonth', '本月'], ['lastMonth', '上月'], ['all', '全部']].map(([key, label]) =>
            h('button', { key, type: 'button', 'aria-pressed': preset === key, onClick: () => setPreset(key) }, label))),
        h('div', { className: 'dsh-ts-filter' },
          h('label', null, '开始', h('input', { type: 'date', value: displayedRange.from, max: displayedRange.to || undefined, onChange: event => change('from', event.target.value, displayedRange) })),
          h('label', null, '结束', h('input', { type: 'date', value: displayedRange.to, min: displayedRange.from || undefined, onChange: event => change('to', event.target.value, displayedRange) })),
          h('label', null, '类型', h('select', { 'aria-label': '类型', value: group, onChange: event => { setPerson(''); setGroup(event.target.value); } },
            groupOptions.map(value => h('option', { value, key: value }, value || '全部类型')))),
          h('label', null, '人员', h('select', { 'aria-label': '人员', value: person, onChange: event => setPerson(event.target.value) },
            h('option', { value: '' }, '全部人员'),
            people.map(row => h('option', { value: row.id, key: row.id }, row.name))))),
        h('button', { className: 'dsh-ts-refresh', type: 'button', disabled: loading || !valid, onClick: refreshNow }, '刷新')),
      !valid ? h('div', { className: 'dsh-ts-muted-panel', role: 'status' }, '请选择完整且有效的起止日期。') : null,
      failure && valid ? h(ErrorNotice, {
        message: (failure.message || '读取飞书任务失败') + (data ? '。当前显示上次读取的数据。' : ''), onRetry: refreshNow,
      }) : null,
      valid ? h(TaskSourceNotice, { source: failure?.data?.source || source }) : null,
      valid && !data && !failure ? h('p', { className: 'dsh-ts-muted-panel', role: 'status' }, '正在读取所选区间的任务…') : null,
      data && valid ? h(React.Fragment, null,
        company.total === 0 ? h('p', { className: 'dsh-ts-muted-panel', role: 'status' },
          hasSourceGaps(source) ? '本次可读取的数据中暂无符合条件的任务。' :
            '此区间没有符合条件的任务。有截止日期的任务按截止日期统计，其余按创建日期统计。') : null,
        h('div', { className: 'dsh-ts-kpis', 'aria-label': '团队任务汇总' },
          [['total', '团队任务'], ['onTime', '团队按时完成'], ['lateDone', '团队逾期完成'], ['overdueOpen', '团队未完成逾期']].map(([key, label]) =>
            h('div', { className: 'dsh-ts-kpi ' + (tones[key] || ''), key },
              h('span', null, label), h('b', null, number(company[key])),
              key === 'total' ? h('small', null, '已完成 ' + number(company.done) + ' 件') : null))),
        h(Trend, { daily }),
        h(TeamExceptions, { items: data.overdueMissing?.tasks || [] }),
        h(PeopleTable, { rows, sort, setSort, detail }),
        h(CompletionNotice, { evidence, missingTime: evidence.missingTime })) : null);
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
