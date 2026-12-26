// Two independent browser contexts on one workstation. No live site or external services.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {createInterface} from 'node:readline';
import worker from '../dist/server/index.js';

const {chromium} = createRequire(import.meta.url)('playwright');
const origin = 'https://testserver';
const caddy = await readFile(new URL('../deploy/Caddyfile', import.meta.url), 'utf8');
const runtime = caddy.match(/respond \x60(window\.DONGBO_CONFIG = .+?)\x60 200/)[1];
const browser = await chromium.launch({executablePath: process.env.XL_BROWSER || undefined});
const bridge = spawn(process.env.XL_PYTHON || 'python', ['-u', 'tests/xiaoling_pilot_bridge.py'], {
  env: {...process.env, PYTHONIOENCODING: 'utf-8'}, stdio: ['pipe', 'pipe', 'inherit'],
});
const exited = once(bridge, 'close');
const replies = createInterface({input: bridge.stdout})[Symbol.asyncIterator]();
const failures = [];
const logins = new Map();
let stage = 'setup';

async function rpc(data) {
  bridge.stdin.write(JSON.stringify(data) + '\n');
  const {done, value} = await replies.next();
  assert.ok(!done, 'Django bridge ended early');
  return JSON.parse(value);
}

async function session(width) {
  const page = await browser.newPage({viewport: {width, height: 900}, serviceWorkers: 'block'});
  page.setDefaultTimeout(9000);
  page.on('pageerror', () => failures.push('page error'));
  page.on('dialog', dialog => dialog.accept());
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (url.origin !== origin) {
      failures.push('unexpected origin');
      return route.abort();
    }
    if (path.startsWith('/api/')) {
      const headers = request.headers();
      const response = await rpc({method: request.method(), path: path + url.search,
        body: request.postData(), auth: headers.authorization, org: headers['x-organization-id']});
      if (response.status >= 400) failures.push([path, response.status]);
      if (!response.headers['Cache-Control']?.includes('no-store')) failures.push('cache ' + path);
      if (path === '/api/auth/token/' && response.status === 200) logins.set(page, (logins.get(page) || 0) + 1);
      return route.fulfill(response);
    }
    if (path === '/runtime-config.js') return route.fulfill({body: runtime, contentType: 'text/javascript'});
    const asset = await worker.fetch(new Request(request.url()));
    return route.fulfill({status: asset.status, body: Buffer.from(await asset.arrayBuffer()),
      contentType: asset.headers.get('content-type')});
  });
  await page.goto(origin);
  return page;
}

const credentials = Object.fromEntries(['trial-owner', 'pilot-01', 'pilot-02'].map(user => [user, randomUUID()]));
const goto = (page, name) => page.click('#xlSide [data-value="' + name + '"]');
async function login(page, user) {
  await page.fill('#teamUsername', user);
  await page.fill('#teamPassword', credentials[user]);
  const synced = page.waitForResponse(r => r.url().endsWith('/api/xiaoling/skills/'));
  await page.click('#teamLoginButton');
  await synced;
  await page.click('#teamSessionPanel [data-close=sessionModal]');
}

async function grant(owner, level) {
  await goto(owner, 'skills');
  const form = owner.locator('.xl-member').filter({hasText: '试用成员 01'});
  await form.locator('select').selectOption(level);
  const v = Number(await form.getAttribute('data-version'));
  await form.locator('button').click();
  await owner.waitForSelector('.xl-member[data-version="' + (v + 1) + '"]');
}

try {
  assert.ok((await rpc(credentials)).ready);
  stage = 'owner login and release label';
  const owner = await session(1400);
  await login(owner, 'trial-owner');
  await owner.click('#xlNav');
  await owner.click('[data-xl=start][data-value=copywriting]');
  await owner.waitForSelector('#xlCompose');
  assert.match(await owner.innerText('#xlPilotSite'), /cccccccc.*仅生成指令/);
  assert.equal(await owner.locator('#xlSide [data-value=model]').count(), 0);
  await goto(owner, 'pilot');
  await owner.waitForSelector('#xlReadiness', {state: 'attached'});
  assert.equal(await owner.locator('#xlReadiness [value=chat]').count(), 0);

  stage = 'publish for A and grant use only';
  await goto(owner, 'knowledge');
  await owner.fill('#xlEditor [name=title]', '内袋拉链');
  await owner.fill('#xlEditor [name=body]', '内袋拉链只在规格 A 展示');
  await owner.selectOption('#xlEditor [name=scope]', {label: '试用帆布包 · PILOT-A'});
  await owner.click('#xlEditor [value=publish]');
  await owner.locator('.xl-entry').filter({hasText: '内袋拉链'}).waitFor();
  await grant(owner, 'use');
  stage = 'member login on two sessions';
  const first = await session(1370);
  const second = await session(390);
  await login(first, 'pilot-01');
  await login(second, 'pilot-01');
  for (const page of [first, second]) {
    await page.click('#xlNav');
    await page.waitForSelector('#xlCompose');
    assert.equal(await page.locator('#xlCompose [value=chat], #xlSide [data-value=knowledge]').count(), 0);
    assert.equal(logins.get(page), 1);
  }
  console.log('PASS ERP login form, JWT, owner grant, two member contexts, prompt-only UI');

  stage = 'SKU isolation and history';
  for (const sku of ['B', 'A']) {
    await first.selectOption('#xlSku', {label: '试用帆布包 · PILOT-' + sku});
    await first.fill('#xlCompose textarea', '内袋拉链怎么拍 ' + sku);
    const sent = first.waitForResponse(r => r.url().endsWith('/xiaoling/runs/'));
    await first.click('#xlCompose [type=submit]');
    assert.equal((await sent).status(), 201);
    await first.locator('.xl-preview pre').filter({hasText: '内袋拉链怎么拍 ' + sku}).waitFor();
    assert.equal((await first.innerText('.xl-preview pre')).includes('只在规格 A 展示'), sku === 'A');
  }
  await second.click('#sidebarToggle[aria-expanded=false]');
  await goto(second, 'history');
  await second.locator('[data-xl=review]').first().click();
  await second.locator('.xl-preview pre').filter({hasText: '只在规格 A 展示'}).waitFor();
  stage = 'assessment conflict';
  for (const page of [first, second]) {
    await page.click('.xl-assessment summary');
    await page.selectOption('#xlAssessment [name=hit]', page === first ? 'yes' : 'no');
  }
  await first.click('#xlAssessment button');
  await first.waitForSelector('.xl-assessment:not([open])');
  await second.evaluate(() => window.dispatchEvent(new Event('focus')));
  await second.waitForSelector('#xlAssessment [role=alert]');
  assert.equal(await second.inputValue('#xlAssessment [name=hit]'), 'no');
  assert.ok(await second.isDisabled('#xlAssessment [type=submit]'));
  await second.click('[data-xl=reload-assessment]');
  await second.waitForSelector('#xlAssessment [type=submit]:enabled');
  assert.equal(await second.inputValue('#xlAssessment [name=hit]'), 'yes');
  const during = await rpc({audit: 'during'});
  assert.equal(during.members_with_visible_runs, 1);
  assert.equal(during.visible_member_scores, 1);
  console.log('PASS two SKUs, personal history, stale rating protection and reload');

  stage = 'logout and non-participant';
  await first.click('#runtimeStateButton');
  await first.click('#teamLogout');
  await first.waitForSelector('#teamLoginForm');
  assert.equal(await first.locator('#xlDesk .xl-preview').count(), 0);
  await login(first, 'pilot-02');
  await first.waitForSelector('#xlNav', {state: 'hidden'});
  assert.equal(logins.get(first), 2);
  assert.doesNotMatch(await first.textContent('#xlDesk'), /只在规格 A 展示|内袋拉链怎么拍/);
  stage = 'revoke while session is open';
  await grant(owner, 'none');
  await second.evaluate(() => window.dispatchEvent(new Event('focus')));
  await second.waitForSelector('#xlNav', {state: 'hidden'});
  assert.equal(await second.locator('#xlCompose, #xlAssessment, .xl-preview').count(), 0);
  assert.doesNotMatch(await second.textContent('#xlDesk'), /只在规格 A 展示|内袋拉链怎么拍/);
  stage = 'close rehearsal';
  await goto(owner, 'knowledge');
  await owner.locator('.xl-entry').filter({hasText: '内袋拉链'}).locator('[data-xl=disable]').click();
  await owner.locator('.xl-entry').filter({hasText: '内袋拉链'}).getByText('草稿', {exact: true}).waitFor();
  const after = await rpc({audit: 'after'});
  assert.equal(after.published + after.grants + after.invocations + after.business_records, 0);
  await browser.close();
  const audit = await rpc({finish: true});
  assert.deepEqual(audit, {models: 0, usage: 0, purchases: 0, stock: 0, grants: 0, runs: 2});
  assert.deepEqual(failures, []);
  console.log('PASS account switch, live grant removal, two prompts, no model calls, charges or stock/purchase writes');
} catch (err) {
  // Do not include request bodies, DOM contents or credentials in failure logs.
  console.error('Failed at', stage, err.name, err.stack?.match(/xiaoling-pilot\.browser\.mjs:\d+/)?.[0], failures);
  process.exitCode = 1;
} finally {
  await browser.close();
  bridge.stdin.end();
  if ((await exited)[0] !== 0) process.exitCode = 1;
}
