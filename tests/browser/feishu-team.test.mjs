import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import worker from '../../dist/server/index.js';
import { buildMatrix } from '../../backend/apps/erp/feishu_node/attendance.mjs';
import { calendarDays } from '../../backend/apps/erp/feishu_node/report_dates.mjs';
import { buildTaskReport, normalizeTask } from '../../backend/apps/erp/feishu_node/tasks.mjs';

const require = process.env.CODEX_NODE_MODULES
  ? createRequire(pathToFileURL(join(process.env.CODEX_NODE_MODULES, 'package.json')))
  : createRequire(import.meta.url);
const { chromium } = require('playwright');
const server = createServer(async (req, res) => {
  const response = await worker.fetch(new Request('http://127.0.0.1' + req.url));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || (existsSync(edge) ? edge : undefined) });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 850 },
    timezoneId: process.env.CODEX_TEST_TIMEZONE || 'America/Los_Angeles',
  });
  const errors = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  const serverNow = Date.parse('2026-12-06T18:00:00Z');
  let currentServerTime = serverNow;
  let today = '2026-12-07';
  await page.clock.install({ time: new Date(serverNow) });
  await page.addInitScript(() => {
    window.DONGBO_CONFIG = { mode: 'team', apiBase: '/api' };
    localStorage.setItem('dsh.attendance.lastSync', JSON.stringify({ from: '2026-11-30', to: '2026-12-05' }));
  });
  let allowPublish = false;
  let failTasks = true;
  let newNativeTaskAvailable = false;
  let personFailure = 0;
  const uploadCalls = [];
  const attendanceCalls = [];
  const previousMonthRequests = [];
  const november = { from: '2026-11-01', to: '2026-11-30' };
  const novemberPerson = { id: 'november-fixture', name: '上月样例员工' };
  const historicalTasks = ['2026-10-31', november.from, november.to, '2026-12-01'].map(date => normalizeTask({
    record_id: date,
    fields: {
      '任务标题': date + ' 到期任务',
      '截止时间': Date.parse(date + 'T17:00:00+08:00'),
      '负责人': [novemberPerson],
      '自定义分组': '部门任务',
    },
  }, serverNow));
  const person = {
    id: 'fixture', name: '任务样例员工', total: 4, done: 3, onTime: 1, lateDone: 1,
    completed: 1, incomplete: 1, overdue: 2, overdueOpen: 1, overdueRate: 66.70000000002,
  };
  const deadline = Date.parse('2026-12-06T17:00:00+08:00');
  const completed = {
    id: 'late-fixture', title: '示例逾期任务', deadline, completedAt: deadline + 90 * 60000, delayMs: 90 * 60000, status: 'lateDone', mode: '会签',
  };
  const stillOpen = { id: 'open-fixture', title: '示例仍未完成任务', deadline, delayMs: 120 * 60000, status: 'overdueOpen', mode: '会签',
    signing: { total: 3, signed: 1, unsigned: 1, unknown: 1, members: [
      { id: 'signed', name: '签署样例甲', state: 'signed', completedAt: deadline },
      { id: 'fixture', name: person.name, state: 'unsigned', completedAt: 0 },
      { id: 'unknown', name: '签署样例丙', state: 'unknown', completedAt: 0 },
    ] } };
  const untimed = { id: 'untimed-fixture', title: '已完成但无记录时间', deadline, status: 'completed' };
  const onTime = { id: 'ontime-fixture', title: '示例按时任务', deadline, completedAt: deadline, status: 'onTime' };
  const newOpen = { id:'native-open-fixture', title:'新建的飞书工作任务',
    deadline:Date.parse('2026-12-07T03:00:00+08:00'), status:'open', mode:'会签' };
  const punches = [{ day: 20261204, user_id: 'fixture', employee_name: '考勤样例', records: [{
    check_in_result: 'Normal', check_out_result: 'Normal',
    check_in_shift_time: Date.parse('2026-12-04T09:00:00+08:00') / 1000,
    check_out_shift_time: Date.parse('2026-12-04T18:00:00+08:00') / 1000,
    check_in_record: { check_time: Date.parse('2026-12-04T09:00:00+08:00') / 1000 },
    check_out_record: { check_time: Date.parse('2026-12-04T18:00:00+08:00') / 1000 },
  }] }, { day: 20261205, user_id: 'fixture', records: [{ check_in_result: 'NoNeedCheck', check_out_result: 'NoNeedCheck' }] },
  { day: 20261206, user_id: 'fixture', records: [{
    check_in_result: 'Normal', check_out_result: 'Normal',
    check_in_record: { check_time: Date.parse('2026-12-06T14:18:00+08:00') / 1000 },
    check_out_record: { check_time: Date.parse('2026-12-06T23:18:00+08:00') / 1000 },
  }, { check_out_result: 'Todo' }] },
  { day: 20261207, user_id: 'fixture', records: [{
    check_in_result: 'Normal', check_out_result: 'Todo',
    check_in_record: { check_time: Date.parse('2026-12-07T01:00:00+08:00') / 1000 },
  }] }];
  const extraRows = 20;
  punches.push(...Array.from({ length: extraRows }, (_, index) => ({
    ...punches[0],
    user_id: 'layout-fixture-' + index,
    employee_name: '演示成员 ' + String(index + 1).padStart(2, '0'),
  })));
  punches.push({ ...punches[1], day: 20261101 }, { ...punches[1], day: 20261130 });
  const source = { recordCount: 2, readAt: serverNow - 1000, asOf: serverNow };
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/api/feishu-team/tasks/' && failTasks) {
      return route.fulfill({ status: 502, json: { detail: '测试：无法连接飞书' } });
    }
    if (path === '/api/feishu-team/tasks/' && url.searchParams.get('preset') === 'lastMonth') {
      previousMonthRequests.push([url.searchParams.get('from'), url.searchParams.get('to')]);
      const report = buildTaskReport(historicalTasks, { ...november, group: url.searchParams.get('group') }, serverNow);
      return route.fulfill({ json: { ...report, source, today, serverNow: currentServerTime } });
    }
    if (path === '/api/feishu-team/attendance/') {
      const range = Object.fromEntries(url.searchParams);
      attendanceCalls.push(range);
      const dates = range.preset === 'thisMonth' ? { from: '2026-12-01', to: today } : range.preset === 'lastMonth' ? november : range;
      const data = buildMatrix(punches, dates);
      return route.fulfill({ json: { ok: true, ...data, today, serverNow: currentServerTime,
        meta: { ...data.meta, pulledAt: new Date(currentServerTime).toISOString() } } });
    }
    if (path === '/api/feishu-team/tasks/person/') {
      if (url.searchParams.get('id') === novemberPerson.id) {
        assert.deepEqual([url.searchParams.get('from'), url.searchParams.get('to')], [november.from, november.to]);
        assert.equal(url.searchParams.get('preset'), 'custom');
        const report = buildTaskReport(historicalTasks, { ...november, id: novemberPerson.id }, serverNow);
        return route.fulfill({ json: { ...report, source, today, serverNow: currentServerTime } });
      }
      const all = url.searchParams.get('preset') === 'all';
      if (!all) {
        assert.equal(url.searchParams.get('from'), '2026-12-01');
        assert.equal(url.searchParams.get('to'), '2026-12-07');
        assert.equal(url.searchParams.get('group'), '部门任务');
        assert.equal(url.searchParams.get('as_of'), url.searchParams.get('fresh') === '1' ? '' : String(serverNow));
      }
      if (personFailure) {
        return route.fulfill({ status: personFailure, json: {
          detail: personFailure === 403 ? '测试：飞书任务读取受限' : '测试：个人任务同步超时',
        } });
      }
      return route.fulfill({ json: {
        ok: true, person: newNativeTaskAvailable ? { ...person, total: 5, incomplete: 2 } : person,
        source: { ...source, native: newNativeTaskAvailable ? { state:'ready', listCount:1 } : { state:'empty' } }, today, serverNow: currentServerTime,
        window: all ? { from: '', to: '' } : { from: '2026-12-01', to: today },
        groups: { lateDone: [completed], onTime: [onTime], completed: [untimed], overdueOpen: [stillOpen],
          open: newNativeTaskAvailable ? [newOpen] : [] },
      } });
    }
    const entries = {
      '/api/feishu-team/status/': { importExport: allowPublish, publish: allowPublish, serverNow: serverNow - 86400000 },
      '/api/feishu-team/tasks/': { ok: true, source, today, serverNow: currentServerTime,
        window: { from: '2026-12-01', to: today }, daily: [{ date: '2026-12-07', label: '12-07', due: 1, onTime: 1, lateDone: 0, overdueOpen: 0, onTimeRate: 100 }],
        company: { total: 3, done: 3, onTime: 1, lateDone: 1 }, people: [person] },
      '/api/feishu-team/attendance/publish-preview/': { title:'发布样例表',from:'2026-12-01',to:'2026-12-06',count:1,previous_count:2,confirmation:'fixture' },
      '/api/feishu-team/attendance/publish/': { ok:true,count:1 },
    };
    if (path.includes('/publish')) uploadCalls.push({path,body:route.request().postDataJSON()});
    return route.fulfill({json:entries[path] || {}});
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(() => {
    closeModal('sessionModal');
    teamGateway.user = { id:'fixture',is_owner:false };
    teamGateway.organizationId = 'fixture';
    teamGateway.stateLoaded = true;
    render();
  });
  await page.locator('[data-module="feishu-team"]').click();
  const tasks = page.locator('#feishuTeamRoot');
  await tasks.getByRole('heading',{name:'任务统计',exact:true}).waitFor();
  await tasks.getByText('测试：无法连接飞书', { exact: true }).waitFor();
  assert.equal(await tasks.locator('.dsh-ts-kpis').count(), 0);
  const menu = page.locator('[data-feishu-tab="tasks"]');
  assert.equal(await menu.evaluate(button => getComputedStyle(button).whiteSpace), 'nowrap');
  assert.equal(await tasks.getByLabel('结束', { exact: true }).inputValue(), '2026-12-06');
  failTasks = false;
  await tasks.getByRole('button', { name: '重试', exact: true }).click();
  const lateCount = tasks.getByRole('button', { name: '任务样例员工 逾期完成 2' });
  await lateCount.waitFor();
  assert.equal(await tasks.getByLabel('结束', { exact: true }).inputValue(), '2026-12-07');
  await tasks.getByLabel('类型', { exact: true }).selectOption('部门任务');
  await tasks.getByRole('img', { name: '七天任务到期数量和按时率' }).waitFor();
  const widths = await tasks.locator('.dsh-ts-ranking tbody tr').first().locator('.dsh-ts-count').evaluateAll(buttons =>
    buttons.map(button => [button.offsetWidth, getComputedStyle(button).fontSize]));
  assert.ok(widths.every(([width, font]) => width === widths[0][0] && font === '13px'));
  await tasks.locator('.dsh-ts-ranking').getByText('66.7%', { exact: true }).waitFor();
  await lateCount.click();
  await page.waitForURL(/#feishu-team\/tasks\/person\/fixture\?/);
  await tasks.getByRole('heading', { name: '任务样例员工 · 个人任务统计' }).waitFor();
  await tasks.getByRole('heading', { name: completed.title }).waitFor();
  assert.equal(await tasks.getByRole('heading', { name: '人员完成度排行' }).count(), 0);
  assert.match(await tasks.innerText(), /截止\s+2026\/12\/06\s+17:00/);
  assert.match(await tasks.innerText(), /本人完成\s+2026\/12\/06\s+18:30/);
  assert.match(await tasks.innerText(), /逾期 1小时30分钟/);
  await tasks.getByText('逾期完成 · 仍未完成', { exact: true }).waitFor();
  const signerPanel = tasks.locator('.dsh-ts-task').filter({ hasText: stillOpen.title }).locator('details');
  await signerPanel.getByText('3 位负责人 · 1 已签 · 1 未签 · 1 状态未返回', { exact: true }).click();
  await signerPanel.getByText('签署样例甲', { exact: true }).waitFor();
  assert.match(await signerPanel.locator('li').nth(0).innerText(), /签署样例甲\s+已签\s+2026\/12\/06\s+17:00/);
  assert.match(await signerPanel.locator('li').nth(1).innerText(), /任务样例员工\s+未签/);
  assert.match(await signerPanel.locator('li').nth(2).innerText(), /签署样例丙\s+状态未返回/);
  personFailure = 502;
  await tasks.getByRole('button', { name: '刷新', exact: true }).click();
  await tasks.getByRole('alert').getByText(/个人任务同步超时.*当前显示上次读取的数据/).waitFor();
  await tasks.getByRole('heading', { name: completed.title }).waitFor();
  personFailure = 403;
  await tasks.getByRole('button', { name: '重试', exact: true }).click();
  await tasks.getByRole('alert').getByText('测试：飞书任务读取受限', { exact: true }).waitFor();
  assert.equal(await tasks.locator('.dsh-ts-kpis').count(), 0);
  personFailure = 0;
  await tasks.getByRole('button', { name: '重试', exact: true }).click();
  await tasks.getByRole('heading', { name: completed.title }).waitFor();
  await tasks.getByRole('button', { name: '已完成 3', exact: true }).last().click();
  await tasks.getByRole('heading', { name: untimed.title }).waitFor();
  await tasks.getByText('目前按任务明细台账统计。', { exact: false }).waitFor();
  newNativeTaskAvailable = true;
  await Promise.all([
    page.waitForResponse(response => response.url().includes('/tasks/person/?') && response.url().includes('fresh=1')),
    tasks.getByRole('button', { name: '刷新', exact: true }).click(),
  ]);
  await tasks.getByRole('navigation', { name:'按个人结果筛选' }).getByRole('button', { name:'未完成 2', exact:true }).click();
  await tasks.getByRole('heading', { name: newOpen.title, exact:true }).waitFor();
  assert.match(await tasks.locator('.dsh-ts-task').filter({ hasText:newOpen.title }).innerText(), /2026\/12\/07\s+03:00/);
  await tasks.getByRole('button', { name: '查看全部历史' }).click();
  await tasks.getByText('全部日期 · 北京时间', { exact: true }).waitFor();
  await tasks.getByRole('button', { name: '返回团队统计' }).click();
  await tasks.getByRole('heading', { name: '人员完成度排行' }).waitFor();
  assert.equal(await tasks.getByLabel('类型', { exact: true }).inputValue(), '部门任务');
  const novemberRow = tasks.getByRole('button', { name: '上月样例员工 负责事项 2', exact: true });
  await tasks.getByRole('button', { name: '上月', exact: true }).click();
  await novemberRow.waitFor();
  assert.deepEqual(previousMonthRequests.at(-1), [november.from, november.to]);
  await tasks.getByRole('button', { name: '本月', exact: true }).click();
  await lateCount.waitFor();
  // A client can have stale dates until it has received the canonical window.
  await page.evaluate(() => {
    const useDateRange = window.DongboFeishuTeam.useDateRange;
    window.DongboFeishuTeam.useDateRange = () => {
      const state = useDateRange();
      return state.preset === 'lastMonth' ? { ...state, range: { from: '2026-10-31', to: '2026-11-29' } } : state;
    };
    window.restoreReportDateFixture = () => { window.DongboFeishuTeam.useDateRange = useDateRange; };
  });
  await tasks.getByRole('button', { name: '上月', exact: true }).click();
  await novemberRow.waitFor();
  assert.deepEqual(previousMonthRequests.at(-1), ['2026-10-31', '2026-11-29']);
  assert.equal(await tasks.getByLabel('开始', { exact: true }).inputValue(), november.from);
  assert.equal(await tasks.getByLabel('结束', { exact: true }).inputValue(), november.to);
  await novemberRow.click();
  await tasks.getByRole('heading', { name: november.from + ' 到期任务' }).waitFor();
  await tasks.getByRole('heading', { name: november.to + ' 到期任务' }).waitFor();
  assert.equal(await tasks.getByRole('heading', { name: '2026-10-31 到期任务' }).count(), 0);
  await tasks.getByRole('button', { name: '返回团队统计' }).click();
  await novemberRow.waitFor();
  await tasks.getByLabel('类型', { exact: true }).selectOption('公司任务');
  await tasks.getByText('此区间没有符合条件的任务。', { exact: false }).waitFor();
  await page.evaluate(() => {
    window.restoreReportDateFixture();
    delete window.restoreReportDateFixture;
  });
  await page.locator('[data-feishu-tab="attendance"]').click();
  const workspace = page.locator('#feishuTeamRoot');
  await workspace.getByRole('heading',{name:'考勤统计',exact:true}).waitFor().catch(async error => {
    throw new Error('考勤未显示 ' + JSON.stringify({ errors, hash:new URL(page.url()).hash, text:await workspace.innerText() }), {cause:error});
  });
  await workspace.getByText('考勤样例',{exact:true}).waitFor();
  assert.equal(await workspace.getByLabel('考勤结束日期').inputValue(), '2026-12-07');
  assert.deepEqual(attendanceCalls[0], { from: '2026-12-01', to: '2026-12-07', preset: 'thisMonth', fresh: '0' });
  await workspace.getByText('飞书最近返回记录日 2026-12-07').waitFor();
  const peopleTable = workspace.getByRole('region', { name: '人员考勤表', exact: true });
  const peopleRows = peopleTable.locator('.dsh-ab-row');
  assert.equal(await peopleRows.count(), extraRows + 1);
  const collapsedHeight = await peopleTable.evaluate(table => table.clientHeight);
  assert.equal(await peopleTable.evaluate(table => table.scrollHeight - table.clientHeight), 0);
  const attendanceRow = workspace.getByRole('button', { name: /考勤样例$/ });
  await attendanceRow.getByText('考勤样例').click();
  const previousDay = workspace.locator('.dsh-ab-day').filter({ hasText: /12-06/ });
  assert.match(await previousDay.innerText(), /14:18.*23:18.*9.0h/);
  const todayCard = workspace.locator('.dsh-ab-day').filter({ hasText: /12-07/ });
  assert.match(await todayCard.innerText(), /01:00/);
  assert.ok(await peopleTable.evaluate(table => table.clientHeight) > collapsedHeight);
  assert.equal(await peopleTable.evaluate(table => table.scrollHeight - table.clientHeight), 0);
  await peopleRows.last().evaluate(row => row.scrollIntoView({ block: 'end', behavior: 'instant' }));
  assert.ok(await page.evaluate(() => window.scrollY) > 0);
  assert.equal(await peopleTable.evaluate(table => table.scrollTop), 0);
  await attendanceRow.getByText('考勤样例').click();
  assert.equal(await attendanceRow.getAttribute('aria-expanded'), 'false');
  assert.equal(await todayCard.count(), 0);
  await attendanceRow.press('Enter');
  await todayCard.waitFor();
  await Promise.all([
    page.waitForResponse(response => response.url().includes('/attendance/?') && response.url().includes('fresh=1')),
    workspace.getByRole('button', { name: '从飞书同步' }).click(),
  ]);
  assert.equal(await attendanceRow.getAttribute('aria-expanded'), 'true');
  await attendanceRow.click();
  assert.equal(await attendanceRow.getAttribute('aria-expanded'), 'false');
  assert.doesNotMatch(await workspace.innerText(), /待结算/);
  assert.equal(await workspace.getByRole('button',{name:'发布到飞书'}).count(),0);
  allowPublish = true;
  await page.evaluate(() => { teamGateway.user = {id:'owner',is_owner:true}; setRoute('feishu-team','attendance'); });
  await workspace.getByRole('button',{name:'发布到飞书'}).waitFor();
  page.once('dialog', async dialog => {
    assert.match(dialog.message(), /发布样例表[\s\S]+发布人数：1/);
    await dialog.accept();
  });
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/publish/') && response.ok()),
    workspace.getByRole('button',{name:'发布到飞书'}).click(),
  ]);
  assert.equal(uploadCalls.length,2);
  assert.equal(uploadCalls[1].body.confirmation,'fixture');
  assert.equal(uploadCalls[1].body.to, '2026-12-06');
  const rollover = page.waitForResponse(response => response.url().includes('/attendance/?') && response.url().includes('to=2026-12-08'));
  today = '2026-12-08';
  currentServerTime += 86400000;
  await page.clock.setSystemTime(new Date('2026-12-07T18:00:00Z'));
  await page.clock.fastForward(31_000);
  await rollover;
  await page.waitForFunction(() => document.querySelector('[aria-label="考勤结束日期"]').value === '2026-12-08');
  assert.ok(attendanceCalls.some(call => call.to === '2026-12-08'));
  await workspace.getByLabel('考勤结束日期').fill('2026-12-05');
  await workspace.getByText('固定区间', { exact: true }).waitFor();
  today = '2026-12-09';
  currentServerTime += 86400000;
  await page.clock.setSystemTime(new Date('2026-12-08T18:00:00Z'));
  await page.clock.fastForward(31_000);
  assert.equal(await workspace.getByLabel('考勤结束日期').inputValue(), '2026-12-05');
  await page.setViewportSize({ width: 390, height: 844 });
  await workspace.getByRole('button', { name: /更多列/ }).click();
  assert.equal(await peopleTable.getByRole('columnheader').count(), 11);
  assert.ok(await peopleTable.evaluate(table => table.scrollWidth > table.clientWidth));
  assert.equal(await peopleTable.evaluate(table => table.scrollHeight - table.clientHeight), 0);
  const trend = workspace.getByRole('region', { name: '每日出勤', exact: true });
  const dateLabels = () => trend.locator('time').evaluateAll(items => items.map(item => item.dateTime));
  await workspace.getByRole('button', { name: '上月', exact: true }).click();
  await trend.locator('time[datetime="2026-11-30"]').waitFor();
  assert.deepEqual(await dateLabels(), calendarDays(november.from, november.to));
  assert.deepEqual(attendanceCalls.at(-1), { ...november, preset: 'lastMonth', fresh: '0' });
  assert.match(await trend.locator('li').nth(1).innerText(), /11-02.*飞书未返回/s);
  assert.equal(await trend.evaluate(chart => chart.scrollWidth - chart.clientWidth), 0);
  await workspace.getByLabel('考勤开始日期').fill('2026-11-29');
  await workspace.getByLabel('考勤结束日期').fill('2026-12-02');
  await trend.locator('time[datetime="2026-12-02"]').waitFor();
  assert.deepEqual(await dateLabels(), calendarDays('2026-11-29', '2026-12-02'));
  await workspace.getByLabel('考勤开始日期').fill(november.to);
  await workspace.getByLabel('考勤结束日期').fill(november.to);
  await page.waitForFunction(() => document.querySelectorAll('.dsh-ab-trend time').length === 1);
  assert.deepEqual(await dateLabels(), [november.to]);
  assert.deepEqual(errors,[]);
  console.log('PASS Feishu task history, canonical dates, full attendance ranges, narrow tables, Beijing rollover and publish confirmation');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
