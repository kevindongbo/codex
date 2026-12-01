import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = process.env.CODEX_NODE_MODULES
  ? createRequire(join(process.env.CODEX_NODE_MODULES, 'package.json'))
  : createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE });

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const html = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../../app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../../styles.css', import.meta.url), 'utf8');
  const panelStart = html.indexOf('<section class="panel inventory-panel"');
  const panelEnd = html.indexOf('<section class="panel movement-panel"', panelStart);
  await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' + html.slice(panelStart, panelEnd));
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: `
    const $ = selector => document.querySelector(selector);
    const teamAuthenticated = () => true;
    const formatDate = value => value;
    const escapeHtml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
    const state = { ui: { module: 'warehouse', warehouseTab: 'inventory' } };
    const inventoryFilter = 'all';
    const searchTerm = '';
    const TEAM_MODE = true;
    const ownProducts = () => [{ id: 'bag', status: 'active', sku: 'AI-BAG-JALUR-08', safetyStock: 50 }];
    const balanceFor = () => ({ onHand: 37, reserved: 0 });
    const hasBusinessReferences = () => false;
    const searchMatches = () => true;
    const teamCapabilityAllowed = () => true;
    const integer = value => Number(value);
    const inboundFor = () => 150;
    const statusPill = value => value;
    const productMedia = () => '帆布包';
    const money = value => String(value);
    const nonNegative = value => value || 0;
    const rowButton = () => '';
    const toggleEmpty = (selector, empty) => { $(selector).hidden = !empty; };
    const updateInventoryStickyHeader = () => {};
    const renderWarehouseSummary = () => {};
    const stock = {
      external_sku: 'AI-BAG-JALUR-08', erp_sku: 'AI-BAG-JALUR-08', status: 'difference',
      wms: { total: 15, available: 14, locked: 1, non_good: 0 }, erp: { on_hand: 37, reserved: 0, available: 37 },
    };
    const teamGateway = {
      warehouseId: 'malaysia',
      organizationId: 'erp',
      calls: [],
      state: 'complete',
      async request(path, options = {}) {
        this.calls.push(path);
        if (path.endsWith('/connection/')) return { connected: true, can_configure: true, can_sync: true };
        if (path.endsWith('/bindings/')) {
          return [{ id: 'binding', warehouse_id: 'malaysia', external_code: 'JACSTAR', enabled: true, last_status: this.state }];
        }
        if (path.endsWith('/overview/')) {
          return this.warehouseId === 'malaysia' ? {
            bound: true, binding_id: 'binding', snapshot_id: 'past', rows: [
              stock, { external_sku: 'WMS-ONLY', status: 'unmatched', wms: { total: 6, available: 4, locked: 2 } }
            ],
          } : { bound: false };
        }
        if (path.includes('/orders/?')) {
          return { from: '2026-11-01', to: '2026-12-01', total: 1, rows: [{
            wms_number: 'TEST-W01', wms_status: 3, wms_sku: 'AI-BAG-JALUR-08', wms_ordered: 1,
            erp_number: 'TEST-E01', erp_status: 'ready', erp_reserved: '0', result: 'reservation_difference',
          }] };
        }
        if (options.method === 'POST') {
          this.state = 'queued';
          return { batch_id: 'new', status: 'queued' };
        }
        if (!path.includes('/snapshot/?')) throw new Error('Unexpected route ' + path);
        return { snapshot_id: 'past', total: 1, rows: [stock] };
      }
    };
    ` + app.slice(app.indexOf('const wmsPanelState'), app.indexOf('function productQuantityMedia(')) + `
    bindWmsEvents();
    renderInventory();
  ` });
  const mainRows = page.locator('#warehouseRows');
  const sku = mainRows.getByRole('row').filter({ hasText: 'AI-BAG-JALUR-08' });
  await sku.getByText('极风 · ERP 0', { exact: true }).waitFor();
  assert.deepEqual((await sku.getByRole('cell').allTextContents()).slice(2, 5), [
    '15极风 · ERP 37', '1极风 · ERP 0', '14极风 · ERP 37',
  ]);
  await mainRows.getByText('WMS-ONLY', { exact: true }).waitFor();
  await page.getByText('极风订单与锁定核对', { exact: true }).click();
  await page.getByText('ERP 锁定与极风订单件数有差异', { exact: true }).waitFor();
  await page.getByLabel('查找订单或 SKU').fill('TEST-W01');
  await page.getByRole('button', { name: '查找', exact: true }).click();
  await page.waitForFunction(() => teamGateway.calls.some(path => path.includes('search=TEST-W01')));
  await page.getByText('极风 WMS 库存', { exact: true }).click();
  const row = page.locator('#wmsRows').getByRole('row').filter({ hasText: 'AI-BAG-JALUR-08' });
  await row.waitFor();
  assert.deepEqual((await row.getByRole('cell').allTextContents()).slice(2, 9), ['37', '0', '37', '15', '14', '1', '0']);
  await page.getByLabel('查找 SKU').fill('AI-BAG-JALUR-08');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await page.waitForFunction(() => teamGateway.calls.some(path => path.includes('sku=AI-BAG-JALUR-08')));
  await page.getByRole('button', { name: '同步库存' }).click();
  await page.getByText('同步请求已提交。', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('#wmsStatus').textContent.includes('待同步'));
  await page.setViewportSize({ width: 390, height: 850 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.evaluate(() => { teamGateway.warehouseId = 'domestic'; renderInventory(); });
  await page.getByText('当前 ERP 仓库尚未绑定极风仓库。', { exact: true }).waitFor();
  assert.equal(await row.count(), 0);
  assert.equal(await mainRows.getByText('WMS-ONLY', { exact: true }).count(), 0);
  assert.deepEqual(errors, []);
  console.log('WMS inventory browser flow passed (mock transport).');
} finally {
  await browser.close();
}
