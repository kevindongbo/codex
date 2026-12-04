import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import worker from '../../dist/server/index.js';
import { buildMatrix } from '../../backend/apps/erp/feishu_node/attendance.mjs';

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
  const page = await browser.newPage();
  const errors = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => { window.DONGBO_CONFIG = { mode: 'team', apiBase: '/api' }; });
  let allowPublish = false;
  let failTasks = true;
  const uploadCalls = [];
  const {matrix} = buildMatrix([{day:20241104,user_id:'fixture',employee_name:'考勤样例',records:[{
    check_in_result:'Normal', check_out_result:'Normal', check_in_shift_time:Date.parse('2024-11-04T09:00:00+08:00') / 1000,
    check_out_shift_time:Date.parse('2024-11-04T18:00:00+08:00') / 1000,
    check_in_record:{check_time:Date.parse('2024-11-04T09:00:00+08:00') / 1000},
    check_out_record:{check_time:Date.parse('2024-11-04T18:00:00+08:00') / 1000},
  }]}]);
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/feishu-team/tasks/' && failTasks) {
      return route.fulfill({ status: 502, json: { detail: '测试：无法连接飞书' } });
    }
    const entries = {
      '/api/feishu-team/status/': { importExport: allowPublish, publish: allowPublish },
      '/api/feishu-team/tasks/': { ok:true, source:{tableName:'任务样例',recordCount:1}, company:{total:1}, people:[] },
      '/api/feishu-team/attendance/': { ok:true, matrix, meta:{from:'2024-11-04',to:'2024-11-04',pulledAt:'2024-11-05T02:00:00.000Z'} },
      '/api/feishu-team/attendance/publish-preview/': { title:'发布样例表',from:'2024-11-04',to:'2024-11-04',count:1,previous_count:2,confirmation:'fixture' },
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
  failTasks = false;
  await tasks.getByRole('button', { name: '重试', exact: true }).click();
  await tasks.locator('.dsh-ts-kpis').first().waitFor();
  await page.locator('[data-feishu-tab="attendance"]').click();
  const workspace = page.locator('#feishuTeamRoot');
  await workspace.getByRole('heading',{name:'考勤统计',exact:true}).waitFor().catch(async error => {
    throw new Error('考勤未显示 ' + JSON.stringify({ errors, hash:new URL(page.url()).hash, text:await workspace.innerText() }), {cause:error});
  });
  await workspace.getByRole('button',{name:/同步飞书|飞书同步|从飞书同步/}).first().click();
  await workspace.getByText('考勤样例',{exact:true}).waitFor();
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
  assert.deepEqual(errors,[]);
  console.log('PASS Feishu task/attendance navigation, role visibility and publish confirmation');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
