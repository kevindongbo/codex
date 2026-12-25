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
from apps.erp.models import AIProviderConfig
from apps.erp.xiaoling import responses
from apps.erp.xiaoling.test_chat import completed
AIProviderConfig.objects.create(
    organization=org, name="模拟服务", model_name="demo-model",
    api_base_url="https://api.openai.com/v1", api_key_encrypted="mock-only",
)
def fake_post(provider, body, timeout):
    if "模拟超时" in body["input"]:
        raise TimeoutError
    if body["text"]["format"]["name"] == "script":
        return 200, completed({"duration_seconds": 15, "sources": [], "continuity_notes": ["私有检查"],
            "shots": [{"number": 1, "start": 0, "end": 3, "text": "留在原脚本的开场"},
                      {"number": 2, "start": 3, "end": 15, "text": "背着帆布包走到车站"}]})
    if body["text"]["format"]["name"] == "shot_prompts":
        assert "留在原脚本的开场" not in body["input"] and "私有检查" not in body["input"]
        assert "背着帆布包走到车站" in body["input"]
        return 200, completed({"global_prompt": "Handheld at the bus stop", "sources": [],
            "negative_prompt": "No captions", "reference_checklist": ["Bag"],
            "shot_prompts": [{"number": 2, "start": 3, "end": 15, "text": "Walk to the bus stop"}]})
    return 200, completed({"drafts": ["Ke pejabat", "Beg santai", "Gaya harian"], "tags": ["#beg"], "sources": [1]})
responses.post = fake_post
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
let expectedBadTimeline = false;
let budgetBlocked = false;
try {
  const ids = await read();
  const origin = 'http://127.0.0.1:8198';
  const preparePage = async target => {
    await target.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) {
        errors.push('Unexpected external request');
        return route.abort();
      }
      if (url.pathname.startsWith('/api/xiaoling/')) {
        backend.stdin.write(JSON.stringify({member: target === page ? member : true, method: req.method(), org: req.headers()['x-organization-id'],
          path: url.pathname + url.search, body: req.postData()}) + '\n');
        const result = await read();
        const expectedFailure = (expectedBadTimeline && url.pathname === '/api/xiaoling/runs/' && result.status === 400)
          || (budgetBlocked && url.pathname === '/api/xiaoling/runs/preview/' && result.status === 429);
        if (result.status >= 400 && !expectedFailure) errors.push([url.pathname, result.status, result.body.slice(0, 160)]);
        return route.fulfill({...result, contentType: 'application/json'});
      }
      const asset = await worker.fetch(new Request(req.url()));
      return route.fulfill({status: asset.status, body: Buffer.from(await asset.arrayBuffer()),
        contentType: asset.headers.get('content-type')});
    });
    await target.addInitScript(() => {
      window.DONGBO_CONFIG = {mode: 'team', apiBase: '/api'};
      // Assert the copy action without touching the machine's clipboard.
      Object.defineProperty(navigator, 'clipboard', {
        value: {writeText: async text => { window.copiedPrompt = text; }}
      });
    });
  };
  await preparePage(page);
  const login = async (asMember, target = page) => {
    if (target === page) member = asMember;
    await target.evaluate(({ids, asMember}) => {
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
  await page.waitForSelector('.xl-catalog');
  assert.equal(await page.locator('.xl-catalog [data-xl=start]').count(), 4);
  await page.click('[data-xl=start][data-value=copywriting]');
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
  await waitText('新草稿 · 已有发布版');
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
  // The owner chooses each role explicitly. No cross-skill history or grants.
  const activate = async code => {
    await go('skills');
    await page.click('[data-xl=start][data-value="' + code + '"]');
    await page.waitForSelector('#xlCompose');
    assert.equal(await page.inputValue('#xlSkill'), code);
    assert.equal(await page.inputValue('#xlCompose textarea'), '');
    assert.equal(await page.locator('.xl-preview pre').count(), 0);
  };
  const option = key => page.locator('#xlCompose [name=' + key + ']');
  const prompt = async () => page.innerText('.xl-preview pre');
  await activate('short-video');
  await option('input').fill('帆布包');
  await option('scene').fill('早高峰的车站');
  assert.equal(await option('duration_seconds').inputValue(), '15');
  assert.equal(await option('voiceover').locator('option:checked').innerText(), '自然马来语口播');
  await page.selectOption('#xlSku', ids.sku);
  await submit();
  assert.match(await prompt(), /0–3秒.*3–12秒.*12–15秒/);
  assert.doesNotMatch(await prompt(), /青叶七号/);
  await go('history');
  await click('review');
  assert.equal(await option('scene').inputValue(), '早高峰的车站');
  assert.equal(await page.inputValue('#xlSku'), ids.sku);
  await page.selectOption('#xlSkill', 'copywriting');
  await page.waitForSelector('#xlCompose');
  assert.equal(await option('input').inputValue(), '');
  assert.equal(await option('scene').count(), 0);
  assert.equal(await page.inputValue('#xlSku'), ids.sku);
  assert.equal(await page.locator('.xl-preview pre').count(), 0);
  await activate('creator-ops');
  await go('knowledge');
  await page.fill('#xlEditor [name=title]', 'Nak');
  await page.fill('#xlEditor [name=body]', '过期测试政策');
  await page.fill('#xlEditor [name=valid_until]', '2001-02-03');
  await page.click('#xlEditor [value=publish]');
  await waitText('已过期');
  await go('chat');
  assert.equal(await option('stage').inputValue(), 'reply');
  await option('input').fill('Nak');
  await option('sample_policy').selectOption('free');
  await option('sample_until').fill('2001-02-03');
  await submit();
  await waitText('待补充 · 佣金、样品政策');
  assert.match(await prompt(), /Terima kasih/);
  assert.doesNotMatch(await prompt(), /免费样品|过期测试政策|%/);
  await click('copy');
  await page.waitForFunction(() => Boolean(window.copiedPrompt));
  assert.equal(await page.evaluate(() => window.copiedPrompt), await prompt());
  await option('stage').selectOption('invite');
  assert.equal(await page.locator('.xl-preview pre').count(), 0);
  await option('input').fill('第一次邀请达人体验帆布包');
  await option('commission_percent').fill('13.5');
  await option('sample_until').fill('');
  await submit();
  assert.match(await prompt(), /已核实佣金 · 13.50%/);
  assert.match(await prompt(), /已核实样品政策 · 免费样品/);
  await activate('video-prompt');
  await page.setViewportSize({width: 390, height: 844});
  await option('input').fill('01 | 0–3 | 进门\n02 | 4–15 | 帆布包落在桌上');
  await option('constraints').fill('外袋数量不变');
  await option('focus_shot').fill('2');
  await checkWidth();
  expectedBadTimeline = true;
  await submit();
  await page.waitForSelector('#xlProblem:not([hidden])');
  assert.match(await page.innerText('#xlProblem'), /重叠或空档/);
  expectedBadTimeline = false;
  assert.equal(await option('focus_shot').inputValue(), '2');
  const shots = '01 | 0–3 | 进门\n02 | 3–15 | 帆布包落在桌上';
  await option('input').fill(shots);
  await option('negative_mode').selectOption('merged');
  await submit();
  assert.ok((await prompt()).includes(shots));
  assert.match(await prompt(), /仅重做第 2 镜/);
  assert.match(await prompt(), /保留马来语口播，画面不叠加字幕/);
  await checkWidth();
  await page.setViewportSize({width: 1440, height: 930});
  await go('history');
  await click('review');
  assert.equal(await option('negative_mode').inputValue(), 'merged');
  assert.equal(await option('input').inputValue(), shots);
  assert.equal(await option('focus_shot').inputValue(), '2');
  // Publish a tested draft, then roll forward from v1. No generation in the version editor.
  await page.selectOption('#xlSkill', 'short-video');
  await page.waitForSelector('#xlCompose [name=scene]');
  await go('versions');
  const editor = page.locator('#xlDraft textarea');
  const first = await editor.inputValue();
  await editor.fill(first + '\n开场先展示帆布包的正面。');
  await page.click('#xlDraft [type=submit]');
  await waitText('待试跑');
  assert.equal(await page.locator('[data-xl=publish-version]').count(), 0);
  assert.match(await page.innerText('.xl-change ins'), /开场先展示/);
  await page.click('#xlTrial [type=submit]');
  assert.match(await page.innerText('#xlTrialResult'), /开场先展示/);
  await editor.fill('未保存的其他指令');
  assert.equal(await page.locator('#xlTrial').isVisible(), false);
  await editor.fill(first + '\n开场先展示帆布包的正面。');
  await click('publish-version');
  await waitText('已发布 v2');
  await page.locator('.xl-revision summary').last().click();
  await click('restore-version');
  await waitText('待试跑');
  assert.equal(await editor.inputValue(), first);
  await page.click('#xlTrial [type=submit]');
  await click('publish-version');
  await waitText('已发布 v3');
  assert.equal(await page.locator('.xl-revision').count(), 3);
  await page.setViewportSize({width: 390, height: 844});
  await checkWidth();
  await page.setViewportSize({width: 1440, height: 930});
  const enableModel = async () => {
    await go('model');
    await page.selectOption('#xlPricing [name=provider_id]', {index: 1});
    for (const [name, value] of Object.entries({input_price: '2', cached_price: '0.5', output_price: '8', monthly_budget: '1'})) {
      await page.fill('#xlPricing [name=' + name + ']', value);
    }
    await page.click('#xlPricing button[type=submit]');
    await waitText('已绑定');
    await go('chat');
    await page.waitForSelector('#xlCompose [value=chat]');
  };
  await enableModel();
  await page.selectOption('#xlSku', ids.sku);
  await option('input').fill('帆布包');
  await option('scene').fill('早高峰');
  await option('constraints').fill('外袋数量不变');
  await submit();
  await click('open-transfer');
  await page.fill('#xlTransfer textarea', '02 | 3-15 | 手填镜头');
  await page.click('#xlTransfer [type=submit]');
  await waitText('交接预览');
  assert.match(await prompt(), /手填镜头/);
  await click('cancel-transfer');
  assert.equal(await page.inputValue('#xlSkill'), 'short-video');
  await page.click('#xlCompose [value=chat]');
  await click('send-chat');
  await waitText('模型结果 · 已完成');
  await click('open-transfer');
  await page.selectOption('#xlTransfer [name=target]', 'copywriting');
  await page.check('#xlTransfer [name=shots][value="2"]');
  await page.locator('.xl-excerpt summary:visible').click();
  await page.fill('#xlTransfer [name=excerpt-2]', '背着帆布包');
  await page.click('#xlTransfer [type=submit]');
  await waitText('交接预览');
  assert.equal(await prompt(), '背着帆布包');
  await click('cancel-transfer');
  await click('open-transfer');
  await page.check('#xlTransfer [name=shots][value="2"]');
  await page.check('#xlTransfer [name=include_constraints]');
  await page.click('#xlTransfer [type=submit]');
  await waitText('交接预览');
  assert.doesNotMatch(await page.innerText('.xl-preview'), /留在原脚本|私有检查|DEMO-A/);
  await click('edit-transfer');
  await page.check('#xlTransfer [name=include_product]');
  await page.click('#xlTransfer [type=submit]');
  await waitText('交接预览');
  assert.match(await page.innerText('.xl-preview'), /DEMO-A/);
  await page.setViewportSize({width: 390, height: 844});
  await checkWidth();
  await click('confirm-transfer');
  await page.waitForSelector('.xl-origin');
  assert.equal(await page.inputValue('#xlSkill'), 'video-prompt');
  assert.equal(await option('input').inputValue(), '02 | 3-15 | 背着帆布包走到车站');
  assert.equal(await option('constraints').inputValue(), '外袋数量不变');
  assert.equal(await option('focus_shot').inputValue(), '2');
  assert.equal(await option('sku').inputValue(), ids.sku);
  assert.equal(await page.locator('.xl-preview pre').count(), 0);
  await submit();
  assert.match(await prompt(), /仅处理本次交接的镜头/);
  assert.doesNotMatch(await prompt(), /留在原脚本|私有检查/);
  await checkWidth();
  await page.setViewportSize({width: 1440, height: 930});
  await enableModel();
  await go('history');
  await click('review');
  await page.waitForSelector('.xl-origin');
  await page.click('#xlCompose [value=chat]');
  await click('send-chat');
  await waitText('模型结果 · 已完成');
  assert.match(await prompt(), /Walk to the bus stop/);
  await go('skills');
  await page.waitForSelector('#xlCreate');
  await page.selectOption('#xlSkill', 'short-video');
  await waitText('已启用');
  await click('recycle-agent');
  await waitText('智能体回收站');
  await click('restore-agent');
  await waitText('已停用');
  assert.equal(await page.inputValue('#xlSkill'), 'short-video');
  await page.selectOption('#xlSkill', 'video-prompt');
  await waitText('已启用');
  await go('chat');
  await page.waitForSelector('#xlCompose');
  await go('skills');
  await page.waitForSelector('#xlCreate');
  assert.equal(await page.locator('[data-xl=start]').count(), 0);
  await click('toggle');
  await waitText('已停用');
  await page.selectOption('#xlSkill', 'copywriting');
  await waitText('已启用');
  await go('knowledge');
  await waitText('已发布');
  // Exercise the two-step model path with an in-memory service and no network.
  await go('model');
  const price = name => page.locator('#xlPricing [name=' + name + ']');
  await price('provider_id').selectOption({index: 1});
  await price('input_price').fill('2');
  await price('cached_price').fill('0.5');
  await price('output_price').fill('8');
  await price('monthly_budget').fill('1.00');
  await price('daily_limit').fill('2');
  await page.click('#xlPricing button[type=submit]');
  await waitText('已绑定');
  await checkWidth();
  await go('chat');
  await option('input').fill('帆布包日常');
  await page.selectOption('#xlSku', ids.sku);
  const preview = () => page.click('#xlCompose button[value=chat]');
  await preview();
  await waitText('确认发送范围');
  await waitText('今日剩余 2 / 2 次，确认发送将使用 1 次。');
  assert.match(await prompt(), /DEMO-A/);
  assert.match(await prompt(), /青叶七号/);
  assert.doesNotMatch(await prompt(), /mock-only/);
  await click('cancel-chat');
  assert.equal(await option('input').inputValue(), '帆布包日常');
  await preview();
  await waitText('确认发送范围');
  await option('input').fill('帆布包通勤新款');
  assert.equal(await page.locator('[data-xl=send-chat]').count(), 0);
  await preview();
  await click('send-chat');
  await waitText('模型结果 · 已完成');
  assert.match(await prompt(), /Beg santai/);
  assert.match(await page.innerText('.xl-preview'), /0\.0003/);
  await page.click('.xl-assessment summary');
  await page.selectOption('#xlAssessment [name=hit]', 'yes');
  await page.selectOption('#xlAssessment [name=correct]', 'no');
  await page.fill('#xlAssessment [name=unsupported]', '1');
  await page.click('#xlAssessment button');
  await waitText('查看或修改试点评估');
  await click('copy');
  await page.waitForFunction(() => window.copiedPrompt?.includes('Beg santai'));
  await go('model');
  await waitText('1 / 1');
  await waitText('US$0.0003');
  assert.equal(await price('daily_limit').inputValue(), '2');
  await waitText('平均耗时');
  await page.setViewportSize({width: 390, height: 844});
  await checkWidth();
  await page.setViewportSize({width: 1440, height: 930});
  await price('monthly_budget').fill('0');
  await page.click('#xlPricing button[type=submit]');
  await page.waitForSelector('#xlPricing[data-version="2"]');
  await go('chat');
  budgetBlocked = true;
  await preview();
  await page.waitForSelector('#xlProblem:not([hidden])');
  assert.match(await page.innerText('#xlProblem'), /预算不足/);
  assert.equal(await page.locator('.xl-preview pre').count(), 0);
  budgetBlocked = false;
  await submit();
  await waitText('指令预览');
  assert.match(await prompt(), /马来西亚 TikTok/);
  await go('model');
  await price('monthly_budget').fill('1.00');
  await page.click('#xlPricing button[type=submit]');
  await page.waitForSelector('#xlPricing[data-version="3"]');
  await go('chat');
  await option('input').fill('模拟超时');
  await preview();
  await waitText('今日剩余 1 / 2 次，确认发送将使用 1 次。');
  await click('send-chat');
  await waitText('模型结果 · 待核对');
  assert.equal(await option('input').inputValue(), '模拟超时');
  await go('model');
  await waitText('1 / 2');
  await page.click('.xl-settings summary');
  for (const [key, value] of Object.entries({input_tokens: 100, cached_tokens: 40, output_tokens: 20})) {
    await page.fill('[data-reconcile] [name=' + key + ']', String(value));
  }
  await page.click('[data-reconcile] button');
  await waitText('US$0.0006');
  await waitText('50%');
  assert.equal(await page.locator('[data-reconcile]').count(), 0);
  await go('chat');
  budgetBlocked = true;
  await preview();
  await page.waitForSelector('#xlProblem:not([hidden])');
  assert.match(await page.innerText('#xlProblem'), /今日次数已用完/);
  budgetBlocked = false;
  await go('model');
  await click('pause-model');
  await waitText('未启用');
  await go('chat');
  await page.waitForSelector('#xlCompose');
  assert.equal(await page.locator('#xlCompose [value=chat]').count(), 0);
  await go('knowledge');
  await waitText('已发布');

  // Knowledge imports use only local fixtures and the isolated Django test client.
  await page.click('#xlDesk [data-value=imports]');
  await waitText('导入批次');
  const pick = files => page.setInputFiles('#xlImport input[type=file]', files);
  const split = () => page.click('#xlImport [type=submit]');
  const saveBatch = () => page.click('#xlConfirmImport [type=submit]');
  const file = (name, text) => ({name, mimeType: 'text/plain', buffer: Buffer.from(text)});
  const photo = text => file('商品拍摄.csv', '编号,标题,正文,标签\nA01,肩带展示,' + text + ',实拍\nA02,空白,,实拍');
  await pick([file('编码.txt', [255, 255])]);
  await split();
  await page.waitForSelector('#xlProblem:not([hidden])');
  assert.match(await page.innerText('#xlProblem'), /UTF-8/);
  await pick([file('核对.md', '# 走线细节\n请展示包边\n\n请展示包边')]);
  await split();
  await waitText('重复 1');
  await click('import-cancel');
  await waitText('还没有导入批次');
  await page.setViewportSize({width: 390, height: 844});
  await page.click('#xlImport summary');
  await checkWidth();
  await page.setViewportSize({width: 1440, height: 930});
  await pick([photo('请展示肩带左侧'), file('包边.md', '# 走线细节\n请展示包边\n\n请展示包边'),
    file('随手记.txt', '这一条取消勾选')]);
  await page.selectOption('#xlImport [name=scope]', ids.sku);
  await split();
  await waitText('新增 3');
  await waitText('重复 1');
  await waitText('无效 1');
  assert.equal(await page.locator('#xlConfirmImport [name=selected]:checked').count(), 3);
  await page.locator('#xlConfirmImport article').filter({hasText: '取消勾选'}).locator('input').uncheck();
  await page.selectOption('#xlConfirmImport [name=filter]', 'invalid');
  assert.match(await page.innerText('#xlHiddenSelections'), /隐藏了 2 条/);
  assert.equal(await page.locator('#xlConfirmImport article:visible').count(), 1);
  assert.equal(await page.locator('#xlConfirmImport article:visible input').count(), 0);
  await page.selectOption('#xlConfirmImport [name=filter]', '');
  await waitText('确认写入 2 条草稿');
  await saveBatch();
  await waitText('草稿 2');
  await page.click('.xl-import-report summary');
  assert.match(await page.innerText('.xl-import-report'), /拆分 5 条 · 新增 2 · 变更 0 · 跳过 3/);
  assert.match(await page.innerText('.xl-import-report'), /未勾选/);
  assert.match(await page.innerText('.xl-import-report'), /本批已有相同正文/);
  await page.click('.xl-import-report summary');
  assert.doesNotMatch(await page.innerText('#xlImportBatch'), /取消勾选/);
  await click('import-publish');
  await waitText('已发布 2');
  const batchId = await page.getAttribute('[data-xl=import-detail]', 'data-value');
  await click('import-back');
  await pick([photo('请展示肩带右侧 <b>核对</b>'), file('不同名.txt', '请展示包边')]);
  await page.selectOption('#xlImport [name=scope]', ids.sku);
  await split();
  await waitText('变更 1');
  await waitText('重复 1');
  assert.ok(await page.isDisabled('#xlConfirmImport [type=submit]'));
  assert.equal(await page.locator('#xlConfirmImport b').count(), 0);
  assert.match(await page.innerText('#xlConfirmImport del'), /左/);
  assert.match(await page.innerText('#xlConfirmImport ins'), /右/);
  await page.setViewportSize({width: 390, height: 844});
  await checkWidth();
  await page.setViewportSize({width: 1440, height: 930});
  await page.check('#xlConfirmImport [name=selected]');
  await saveBatch();
  await waitText('草稿 1');
  await waitText('撤回时将恢复原稿，不改变发布状态');
  await click('import-publish');
  await waitText('已发布 1');
  await click('import-withdraw');
  await waitText('已撤回 1');
  await go('knowledge');
  await waitText('请展示肩带左侧');
  await page.locator('.xl-entry').filter({hasText: '走线细节'}).locator('[data-xl=edit]').click();
  await page.waitForSelector('#xlEditor [data-xl=cancel]');
  await page.fill('#xlEditor [name=body]', '人工核对后的包边要求');
  await page.click('#xlEditor button[type=submit]:not([value])');
  await waitText('人工核对后的包边要求');
  await go('imports');
  await page.click('[data-xl=import-detail][data-value="' + batchId + '"]');
  await waitText('已保护 1');
  await page.setViewportSize({width: 390, height: 844});
  await checkWidth();
  await click('import-withdraw');
  await waitText('已撤回 1');
  await waitText('已保护 1');
  assert.equal(await page.locator('[data-xl=import-withdraw]').count(), 0);
  await page.setViewportSize({width: 1440, height: 930});
  await go('knowledge');
  await waitText('人工核对后的包边要求');
  assert.doesNotMatch(await page.innerText('#xlDesk'), /请展示肩带左侧/);
  await click('trash');
  await waitText('请展示肩带左侧');
  await go('imports');
  await pick([file('切换账号.txt', '只供导入预览的私有内容')]);
  await split();
  await waitText('核对导入内容');
  await login(true);
  await page.waitForSelector('#xlCompose');
  assert.equal(await page.locator('#xlSide [data-value=imports], #xlConfirmImport').count(), 0);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])), /只供导入预览|请展示肩带/);
  assert.equal(await page.locator('#xlSide [data-value=knowledge], #xlSide [data-value=versions], #xlSide [data-value=skills], #xlSide [data-value=model]').count(), 0);
  assert.equal(await page.inputValue('#xlCompose textarea'), '');
  assert.doesNotMatch(await page.innerText('#xlDesk'), /青叶七号|测试助手/);
  await go('history');
  await waitText('还没有指令');
  assert.equal(await page.locator('#xlSkill option').count(), 1);
  assert.equal(await page.locator('.xl-catalog, #xlDesk [data-value=skills]').count(), 0);
  assert.doesNotMatch(await page.innerText('#xlDesk'), /进门|独立标记|早高峰|过期测试政策/);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /青叶七号|帆布包通勤/);
  assert.equal(await page.locator('#xlSide [data-value=pilot]').count(), 0);

  // Two independent cookie jars and DOMs, sharing only the in-memory test database.
  await login(false);
  await page.waitForSelector('#xlSkill');
  await page.selectOption('#xlSkill', 'copywriting');
  await go('knowledge');
  const enterRule = async text => {
    await page.fill('#xlEditor [name=title]', '同步验收');
    await page.fill('#xlEditor [name=body]', text);
    await page.click('#xlEditor [value=publish]');
    await waitText(text);
  };
  await enterRule('雨天通勤只用湖蓝色');
  const other = await browser.newPage({viewport: {width: 1360, height: 920}, serviceWorkers: 'block'});
  other.setDefaultTimeout(5500);
  other.on('pageerror', err => errors.push(err.message));
  await preparePage(other);
  await other.goto(origin);
  await login(true, other);
  await other.click('#xlNav');
  const syncOther = async () => {
    const sync = other.waitForResponse(r => r.url().endsWith('/xiaoling/skills/'));
    await other.evaluate(() => window.dispatchEvent(new Event('focus')));
    await sync;
  };
  const question = '雨天通勤同步验收个人问题';
  await other.fill('#xlCompose textarea', question);
  await other.click('#xlCompose [type=submit]');
  await other.waitForSelector('.xl-preview pre');
  assert.match(await other.innerText('.xl-preview pre'), /湖蓝色/);
  await other.click('.xl-assessment summary');
  await other.selectOption('#xlAssessment [name=hit]', 'yes');
  await other.click('#xlAssessment button');
  await other.getByText('查看或修改试点评估').waitFor();
  // A second device on the same account must not lose a pending change on a poll.
  const second = await browser.newPage({viewport: {width: 390, height: 844}, serviceWorkers: 'block'});
  second.setDefaultTimeout(5500);
  second.on('pageerror', err => errors.push(err.message));
  await preparePage(second);
  await second.goto(origin);
  await login(true, second);
  await second.click('#xlNav');
  await second.click('#sidebarToggle[aria-expanded=false]');
  await second.click('#xlSide [data-value=history]');
  await second.click('[data-xl=review]');
  await second.click('.xl-assessment summary');
  await second.selectOption('#xlAssessment [name=hit]', 'no');
  await second.selectOption('#xlAssessment [name=hit]', 'yes');
  await go('pilot');
  await waitText('团队评估汇总');
  assert.match(await page.innerText('.xl-pilot-cards'), /模型回答 · 1 次评估/);
  assert.match(await page.innerText('.xl-pilot-cards'), /指令模式 · 1 次评估/);
  assert.doesNotMatch(await page.innerText('#xlDesk'), /个人问题/);
  await page.click('.xl-preflight summary');
  await page.click('#xlReadiness [type=submit]');
  await page.waitForSelector('#xlProblem:not([hidden])');
  await page.check('#xlReadiness [name=members]');
  await page.click('#xlReadiness [type=submit]');
  await page.waitForSelector('#xlReadinessResult [data-state=ready].xl-diagnosis');
  assert.match(await page.innerText('#xlReadinessResult'), /已授权 1 \/ 1 人/);
  await page.check('#xlReadiness [name=sku_ids]');
  assert.equal(await page.innerText('#xlReadinessResult'), '');
  await page.selectOption('#xlReadiness [name=mode]', 'chat');
  await page.click('#xlReadiness [type=submit]');
  await page.waitForSelector('#xlReadinessResult [data-state=blocked].xl-diagnosis');
  assert.match(await page.innerText('#xlReadinessResult'), /模型未启用/);
  assert.match(await page.innerText('#xlReadinessResult'), /DEMO-A/);
  const today = await page.getAttribute('#xlPilotRange [name=end]', 'max');
  await page.fill('#xlPilotRange [name=start]', today);
  await page.fill('#xlPilotRange [name=end]', today);
  await page.click('#xlPilotRange button:not([formnovalidate])');
  await page.locator('#xlRangeSummary').getByText(/上期/).waitFor();
  assert.match(await page.innerText('.xl-pilot-cards'), /上期暂无评估/);
  await page.fill('#xlProbe [name=query]', '雨天通勤');
  await page.click('#xlProbe [type=submit]');
  await waitText('雨天通勤只用湖蓝色');
  assert.match(await page.innerText('#xlProbeResult'), /通用 · 正文命中/);
  await other.click('.xl-assessment summary');
  assert.equal(await other.inputValue('#xlAssessment [name=hit]'), 'yes');
  await other.selectOption('#xlAssessment [name=hit]', 'no');
  await other.click('#xlAssessment button');
  await other.waitForSelector('.xl-assessment:not([open])');
  await second.evaluate(() => window.dispatchEvent(new Event('focus')));
  await second.waitForSelector('#xlAssessment [role=alert]');
  assert.equal(await second.inputValue('#xlAssessment [name=hit]'), 'yes');
  assert.equal(await second.isDisabled('#xlAssessment [type=submit]'), true);
  await second.click('[data-xl=reload-assessment]');
  await second.waitForSelector('#xlAssessment [type=submit]:enabled');
  assert.equal(await second.inputValue('#xlAssessment [name=hit]'), 'no');
  await second.close();
  const refreshPilot = page.waitForResponse(r => r.url().includes('/xiaoling/pilot/?start=' + today));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await refreshPilot;
  await page.locator('.xl-pilot-cards .xl-card').first().locator('dl').last().getByText('0%（0/1）').waitFor();
  assert.equal(await page.inputValue('#xlProbe [name=query]'), '雨天通勤');
  await page.setViewportSize({width: 390, height: 844});
  await checkWidth();
  await page.click('#xlPilotRange [formnovalidate]');
  await page.locator('#xlRangeSummary').getByText(/全部评估/).waitFor();
  assert.equal(await page.inputValue('#xlPilotRange [name=end]'), '');
  assert.equal(await page.inputValue('#xlProbe [name=query]'), '雨天通勤');
  console.log('PASS owner preflight, scoped probe, date comparison, filtered sync and concurrent member assessment on two devices');
  await page.setViewportSize({width: 1440, height: 930});
  await go('knowledge');
  const rule = target => target.locator('.xl-entry').filter({hasText: '同步验收'});
  await rule(page).locator('[data-xl=disable]').click();
  await rule(page).getByText('草稿', {exact: true}).waitFor();
  await syncOther();
  await other.waitForSelector('.xl-preview pre', {state: 'detached'});
  assert.equal(await other.inputValue('#xlCompose textarea'), question);
  await rule(page).locator('[data-xl=edit]').click();
  await page.waitForSelector('#xlEditor [data-xl=cancel]');
  await enterRule('雨天通勤只用浅绿色');
  await syncOther();
  await other.click('#xlCompose [type=submit]');
  await other.waitForSelector('.xl-preview pre');
  assert.match(await other.innerText('.xl-preview pre'), /浅绿色/);
  assert.doesNotMatch(await other.innerText('.xl-preview pre'), /湖蓝色/);

  const grant = async level => {
    await go('skills');
    await page.selectOption('.xl-member select', level);
    const v = Number(await page.getAttribute('.xl-member', 'data-version'));
    await page.click('.xl-member button');
    await page.waitForSelector('.xl-member[data-version="' + (v + 1) + '"]');
    await syncOther();
  };
  await grant('edit');
  await other.click('#xlSide [data-value=knowledge]');
  await rule(other).locator('[data-xl=edit]').click();
  await other.waitForSelector('#xlEditor [data-xl=cancel]');
  await other.fill('#xlEditor [name=body]', '保留本地未保存修改');
  await go('knowledge');
  await rule(page).locator('[data-xl=edit]').click();
  await page.waitForSelector('#xlEditor [data-xl=cancel]');
  await enterRule('雨天通勤只用新色');
  await syncOther();
  await other.waitForSelector('#xlStale');
  assert.equal(await other.inputValue('#xlEditor [name=body]'), '保留本地未保存修改');
  await grant('none');
  await other.waitForSelector('#xlNav', {state: 'hidden'});
  assert.equal(await other.locator('#xlEditor, #xlStale, #xlCompose').count(), 0);
  assert.doesNotMatch(await other.innerText('#xlDesk'), /浅绿色|个人问题|未保存修改/);
  await other.close();
  console.log('PASS two isolated browser sessions, publish, withdraw, protect unsaved edit, revoke, pilot scores and read-only retrieval');
  assert.deepEqual(errors, []);
  console.log('PASS staged imports, diff, batch publish and protected undo, version rollback, handoff, recycling, model preview, quotas, settlement, four skills, SKU, grants, session isolation and responsive layouts');
} catch (err) {
  console.error(errors, await page.locator('#toast').textContent({timeout: 500}).catch(() => ''));
  throw err;
} finally {
  backend.stdin.end();
  await browser.close();
}
