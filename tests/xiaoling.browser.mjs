// Optional integration test. Run after build-site.mjs with Playwright and Django installed.
// The browser only contacts the built worker and Django's isolated in-memory test client.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import worker from '../dist/server/index.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const fixture = `
import json, os, sys
sys.path.insert(0, "backend")
os.environ.update(DJANGO_SETTINGS_MODULE="config.settings", DJANGO_DEBUG="1",
                  DJANGO_ALLOWED_HOSTS="testserver", DATABASE_URL="sqlite:///:memory:")
import django
django.setup()
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.db import connection
from rest_framework.test import APIClient
from apps.erp.models import Membership, Product, SKU
from apps.erp.permissions import ensure_internal_organization
assert connection.vendor == "sqlite" and connection.settings_dict["NAME"] == ":memory:"
call_command("migrate", verbosity=0, interactive=False)
owner = get_user_model().objects.create(username="demo-owner", is_superuser=True)
member = get_user_model().objects.create(username="demo-member")
org = ensure_internal_organization(owner)
Membership.objects.create(user=member, organization=org, role="manager")
product = Product.objects.create(organization=org, name="帆布包", status="active")
sku = SKU.objects.create(organization=org, product=product, code="DEMO-A")
client = APIClient()
print(json.dumps(dict(org=org.pk, owner=owner.pk, member=member.pk, pid=product.pk, sku=sku.pk), default=str))
for raw in sys.stdin:
    req = json.loads(raw)
    client.force_authenticate(user=member if req["member"] else owner)
    res = client.generic(req["method"], req["path"], data=req["body"] or "",
                         content_type="application/json", HTTP_X_ORGANIZATION_ID=req["org"])
    print(json.dumps(dict(status=res.status_code, body=res.content.decode())))
`;

const browser = await chromium.launch({executablePath: process.env.XL_BROWSER || undefined});
const backend = spawn(process.env.XL_PYTHON || 'python', ['-u', '-c', fixture], {
  env: {...process.env, PYTHONIOENCODING: 'utf-8'}, stdio: ['pipe', 'pipe', 'inherit']
});
backend.on('error', err => console.error(err.message));
const lines = createInterface({input: backend.stdout})[Symbol.asyncIterator]();
const read = async () => {
  const {done, value} = await lines.next();
  assert.ok(!done, 'Django test client ended early');
  return JSON.parse(value);
};
const page = await browser.newPage({viewport: {width: 1440, height: 930}, serviceWorkers: 'block'});
page.setDefaultTimeout(5500);
const errors = [];
page.on('pageerror', err => errors.push(err.message));
page.on('dialog', dialog => dialog.accept());
let member = false;
try {
  const ids = await read();
  const origin = 'http://127.0.0.1:8198';
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) {
      errors.push('Unexpected external request');
      return route.abort();
    }
    if (url.pathname.startsWith('/api/xiaoling/')) {
      backend.stdin.write(JSON.stringify({member, method: req.method(), org: req.headers()['x-organization-id'],
        path: url.pathname + url.search, body: req.postData()}) + '\n');
      const result = await read();
      if (result.status >= 400) errors.push([url.pathname, result.status, result.body.slice(0, 160)]);
      return route.fulfill({...result, contentType: 'application/json'});
    }
    const asset = await worker.fetch(new Request(req.url()));
    return route.fulfill({status: asset.status, body: Buffer.from(await asset.arrayBuffer()),
      contentType: asset.headers.get('content-type')});
  });
  await page.addInitScript(() => { window.DONGBO_CONFIG = {mode: 'team', apiBase: '/api'}; });
  const login = async asMember => {
    member = asMember;
    await page.evaluate(({ids, asMember}) => {
      closeModal('sessionModal');
      teamGateway.organizationId = ids.org;
      teamGateway.user = {id: asMember ? ids.member : ids.owner, username: 'demo', is_owner: !asMember};
      teamGateway.pollForUpdates = async () => null;
      state.products = [normalizeProduct({kind: 'own', name: '帆布包', apiProductId: ids.pid,
        skuId: ids.sku, id: ids.pid + ':' + ids.sku, sku: 'DEMO-A'})];
      render();
    }, {ids, asMember});
  };
  const go = tab => page.click('#xlSide [data-value="' + tab + '"]');
  const click = name => page.click('#xlDesk [data-xl="' + name + '"]');
  const waitText = text => page.locator('#xlDesk').getByText(text, {exact: true}).first().waitFor();
  const submit = () => page.click('#xlCompose button[type=submit]');
  const checkWidth = async () => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  await page.goto(origin);
  await login(false);
  await page.click('#xlNav');
  await click('start');
  await page.waitForSelector('#xlCompose');
  await go('knowledge');
  await page.fill('#xlEditor [name=title]', '帆布包');
  await page.fill('#xlEditor [name=body]', '测试标记 青叶七号 <b>原样保留</b>');
  await page.selectOption('#xlEditor [name=scope]', ids.sku);
  await page.click('#xlEditor [value=publish]');
  await waitText('已发布');
  assert.equal(await page.locator('.xl-body b').count(), 0);
  await waitText('SKU · DEMO-A');
  await click('edit');
  await page.waitForSelector('#xlEditor [data-xl=cancel]');
  assert.equal(await page.inputValue('#xlEditor [name=scope]'), ids.sku);
  await page.fill('#xlEditor [name=body]', '仅供测试的知识点 青叶七号');
  await page.click('#xlEditor button[type=submit]:not([value])');
  await waitText('新草稿 · 旧版生效中');
  await click('publish');
  await waitText('已发布');
  await page.click('[data-module=products]');
  await page.click('[data-action=xl-product]');
  assert.equal(await page.inputValue('#xlSku'), ids.sku);
  await page.fill('#xlCompose textarea', '帆布包通勤');
  await submit();
  await page.waitForSelector('.xl-preview pre');
  assert.match(await page.innerText('.xl-preview pre'), /青叶七号/);
  assert.match(await page.innerText('.xl-preview li'), /修订 2/);
  await click('adopt');
  await waitText('已采用');
  await checkWidth();
  await page.setViewportSize({width: 390, height: 844});
  await checkWidth();
  await page.click('.sidebar-toggle');
  await page.waitForSelector('body.sidebar-open #xlSide');
  await go('history');
  await page.waitForSelector('#xlDesk [data-xl=review]');
  await click('review');
  await page.waitForSelector('.xl-preview pre');
  await page.setViewportSize({width: 1440, height: 930});
  await go('knowledge');
  await click('delete');
  await waitText('暂无匹配知识');
  await go('history');
  await click('review');
  await waitText('引用已失效，请按原材料重新生成');
  assert.equal(await page.locator('.xl-preview pre').count(), 0);
  assert.equal(await page.inputValue('#xlSku'), ids.sku);
  await submit();
  await page.waitForSelector('.xl-preview pre');
  assert.doesNotMatch(await page.innerText('.xl-preview pre'), /青叶七号/);
  await go('knowledge');
  await click('trash');
  await click('restore');
  await waitText('回收站为空');
  await click('trash');
  await waitText('草稿');
  await click('publish');
  await waitText('已发布');
  await go('skills');
  await page.selectOption('.xl-member select', 'use');
  await page.click('.xl-member button');
  await page.waitForSelector('.xl-member[data-version="2"]');
  await page.fill('#xlCreate [name=name]', '测试助手');
  await page.fill('#xlCreate [name=code]', 'test-agent');
  await page.fill('#xlCreate [name=instruction]', '测试专用');
  await page.click('#xlCreate button');
  await page.locator('#xlDesk h2').filter({hasText: '测试助手'}).waitFor();
  await go('knowledge');
  await waitText('暂无匹配知识');
  await page.selectOption('#xlSkill', 'copywriting');
  await waitText('已发布');
  await login(true);
  await page.waitForSelector('#xlCompose');
  assert.equal(await page.locator('#xlSide [data-value=knowledge], #xlSide [data-value=skills]').count(), 0);
  assert.equal(await page.inputValue('#xlCompose textarea'), '');
  assert.doesNotMatch(await page.innerText('#xlDesk'), /青叶七号|测试助手/);
  await go('history');
  await waitText('还没有指令');
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /青叶七号|帆布包通勤/);
  assert.deepEqual(errors, []);
  console.log('PASS SKU, knowledge lifecycle, citations, replay, scoped grants, session isolation and viewport checks');
} catch (err) {
  console.error(errors, await page.locator('#toast').textContent({timeout: 500}).catch(() => ''));
  throw err;
} finally {
  backend.stdin.end();
  await browser.close();
}
