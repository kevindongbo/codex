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
  const panelStart = html.indexOf('<div class="inventory-toolbar">');
  const panelEnd = html.indexOf('<section class="panel movement-panel"', panelStart);
  const modalStart = html.indexOf('<div class="modal-backdrop" id="warehouseItemsModal"');
  const modalEnd = html.indexOf('<div class="modal-backdrop" id="stockModal"', modalStart);
  await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
    html.slice(panelStart, panelEnd) + html.slice(modalStart, modalEnd));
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
    const ownProducts = () => [
      { id: 'bag', skuId: 'bag-sku', status: 'active', sku: 'AI-BAG-JALUR-08', safetyStock: 50 },
      { id: 'catalog', skuId: 'catalog-sku', status: 'active', sku: 'CATALOG-ONLY', safetyStock: 50 },
    ];
    let bagListed = true;
    let catalogListed = false;
    const balanceFor = id => id === 'bag' ? { apiBalanceId: 'stock-id', listed: bagListed, onHand: 37, reserved: 0,
      inTransitSources: [{ source_type: 'purchase', shipment_id: 'arrival', source_number: 'PO-IN',
        tracking_number: 'CN-IN', remaining_quantity: '4' }],
      forwarderStock: teamGateway.warehouseId === 'domestic' ? { unassigned: '0', candidates: [], parcels: [
        { shipment: 'lot-a', tracking: 'CN-A', purchase: 'PO-A', received: '10', remaining: '5' }
      ] } : null } :
      { apiBalanceId: catalogListed ? 'catalog-stock' : '', onHand: 0, reserved: 0 };
    const productById = id => ownProducts().find(product => product.id === id);
    const selectedWarehouse = () => ({ id: teamGateway.warehouseId, name: '马来仓库', code: teamGateway.warehouseId === 'malaysia' ? 'MY-JLP' : 'ZG-YW' });
    const openModal = id => { $('#' + id).classList.add('open'); $('#' + id).setAttribute('aria-hidden', 'false'); };
    const closeModal = id => { $('#' + id).classList.remove('open'); $('#' + id).setAttribute('aria-hidden', 'true'); };
    const askConfirm = (_message, confirm) => confirm();
    const searchMatches = () => true;
    const teamCapabilityAllowed = () => true;
    const teamCapabilityWritable = () => true;
    const executeTeamCommand = async command => { await command(); return true; };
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
      async setWarehouseItem(warehouse, sku, listed) {
        if (warehouse !== 'malaysia' || sku !== 'catalog-sku') throw Error('Unexpected warehouse item');
        catalogListed = listed;
      },
      async request(path, options = {}) {
        this.calls.push(path);
        if (path.endsWith('/connection/')) return { connected: true, can_configure: true, can_sync: true };
        if (path.endsWith('/bindings/')) {
          return [{ id: 'binding', warehouse_id: 'malaysia', external_code: 'JACSTAR', enabled: true, last_status: this.state }];
        }
        if (path.endsWith('/overview/')) {
          return this.warehouseId === 'malaysia' ? {
            bound: true, binding_id: 'binding', snapshot_id: 'past', last_status: this.state,
            rows: [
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
    ` + app.slice(app.indexOf('function isWarehouseListed('), app.indexOf('function inboundFor(')) +
       app.slice(app.indexOf('const wmsPanelState'), app.indexOf('function productQuantityMedia(')) + `
    bindWmsEvents();
    bindWarehouseInventoryActions();
    renderInventory();
  ` });
  const mainRows = page.locator('#warehouseRows');
  const sku = mainRows.getByRole('row').filter({ hasText: 'AI-BAG-JALUR-08' });
  await sku.getByText('极风 · ERP 0', { exact: true }).waitFor();
  assert.deepEqual((await sku.getByRole('cell').allTextContents()).slice(2, 5), [
    '15极风 · ERP 37', '1极风 · ERP 0', '14极风 · ERP 37',
  ]);
  assert.equal(await mainRows.getByText('WMS-ONLY', { exact: true }).count(), 0);
  assert.equal(await mainRows.getByText('CATALOG-ONLY', { exact: true }).count(), 0);
  const manage = page.getByRole('button', { name: '管理仓库商品' });
  const dialog = page.getByRole('dialog', { name: '管理仓库商品' });
  await manage.click();
  await dialog.getByLabel('商品 SKU').selectOption('catalog');
  await dialog.getByRole('button', { name: '确认' }).click();
  await mainRows.getByText('CATALOG-ONLY', { exact: true }).waitFor();
  await manage.click();
  await dialog.getByLabel('操作').selectOption('remove');
  await dialog.getByLabel('商品 SKU').selectOption('catalog');
  await dialog.getByRole('button', { name: '确认' }).click();
  await mainRows.getByText('CATALOG-ONLY', { exact: true }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '刷新库存同步' }).click();
  await page.getByText('正在同步库存和订单…', { exact: true }).waitFor();
  await page.evaluate(() => { teamGateway.state = 'complete'; return loadWmsOverview(); });
  await page.getByText('库存和订单已刷新', { exact: true }).waitFor();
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
  await page.locator('#wmsInventoryPanel').waitFor({ state: 'hidden' });
  await page.locator('#wmsOrdersPanel').waitFor({ state: 'hidden' });
  const parcel = mainRows.locator('details[data-forwarder-sku="bag"]');
  assert.equal(await parcel.getAttribute('open'), null);
  await parcel.locator('summary').click();
  await parcel.getByText('CN-A', { exact: true }).waitFor();
  assert.match(await parcel.innerText(), /剩余 5/);
  await parcel.getByText('CN-IN', { exact: true }).waitFor();
  assert.equal(await parcel.getByRole('button', { name: '确认收货' }).getAttribute('data-shipment'), 'arrival');
  assert.equal(await row.count(), 0);
  assert.equal(await mainRows.getByText('WMS-ONLY', { exact: true }).count(), 0);
  await page.evaluate(() => { bagListed = false; renderInventory(); });
  assert.equal(await sku.count(), 0);
  assert.deepEqual(errors, []);
  console.log('WMS inventory browser flow passed (mock transport).');
} finally {
  await browser.close();
}
