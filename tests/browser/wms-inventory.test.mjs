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
  const stockEnd = html.indexOf('<div class="modal-backdrop" id="forwarderDispatchModal"', modalEnd);
  const receiveStart = html.indexOf('<div class="modal-backdrop" id="receiveModal"');
  const assistantButton = html.match(/<button[^>]+id="erpAssistantOpen"[^>]*>[^<]+<\/button>/)[0];
  const assistantPanel = html.slice(html.indexOf('<aside class="erp-assistant"'), html.indexOf('<div class="app-body">'));
  const reviewStart = html.indexOf('<div class="modal-backdrop" id="forwarderReviewModal"');
  const reviewEnd = html.indexOf('<div class="modal-backdrop" id="forwarderAssignmentModal"');
  const transferStart = html.indexOf('<div class="modal-backdrop" id="transferModal"');
  const transferEnd = html.indexOf('<div class="modal-backdrop" id="orderWarehouseModal"', transferStart);
  await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<main id="module-warehouse">' + html.slice(panelStart, panelEnd) + '</main>' +
    html.slice(modalStart, stockEnd) + html.slice(transferStart, transferEnd) + html.slice(receiveStart, modalStart) +
    html.slice(reviewStart, reviewEnd) + assistantButton + assistantPanel +
    '<div class="modal-backdrop" id="purchaseModal"><select id="purchaseStatus"><option value="draft">草稿</option></select></div>');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: `
    const $ = selector => document.querySelector(selector);
    const $$ = selector => Array.from(document.querySelectorAll(selector));
    const teamAuthenticated = () => true;
    const formatDate = value => value;
    const escapeHtml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;');
    const state = { ui: { module: 'warehouse', warehouseTab: 'inventory' }, purchaseOrders: [{
      id: 'po-in', number: 'PO-IN', supplier: '供应商', status: 'transit',
      lines: [{ id: 'line-in', productId: 'bag', orderedQty: 4, receivedQty: 0 }],
      shipments: [{ id: 'arrival', domesticTrackingNumber: 'CN-IN', confirmedAt: '2026-12-02T00:00:00Z' }]
    }, {
      id: 'po-pending', number: 'PO-PENDING', supplier: '供应商', status: 'ordered',
      lines: [{ id: 'line-pending', productId: 'bag', orderedQty: 3, receivedQty: 0 }],
      shipments: [{ id: 'pending-parcel', domesticTrackingNumber: 'CN-PENDING' }]
    }] };
    const inventoryFilter = 'all';
    const searchTerm = '';
    const TEAM_MODE = true;
    const ownProducts = () => [
      { id: 'bag', skuId: 'bag-sku', status: 'active', sku: 'AI-BAG-JALUR-08', safetyStock: 50 },
      { id: 'catalog', skuId: 'catalog-sku', status: 'active', sku: 'CATALOG-ONLY', safetyStock: 50 },
    ];
    let bagListed = true;
    let catalogListed = false;
    let received = 0;
    const balanceFor = id => id === 'bag' ? { apiBalanceId: 'stock-id', listed: bagListed, onHand: 37 + received, reserved: 0,
      inTransitSources: [{ source_type: 'purchase', source_stage: 'in_transit', shipment_id: 'arrival', source_number: 'PO-IN',
        purchase_id: 'po-in', purchase_line_id: 'line-in', tracking_number: 'CN-IN', remaining_quantity: 4 - received }],
      purchasedPendingSources: [{ source_type: 'purchase', source_stage: 'pending_shipment', source_number: 'PO-PENDING',
        purchase_id: 'po-pending', purchase_line_id: 'line-pending', remaining_quantity: 3 }],
      forwarderStock: teamGateway.warehouseId === 'domestic' ? {
        unassigned: '3', candidates: [], blocked_manual_parcels: [{ id: 'blocked', tracking: 'CN-BLOCKED', remaining: '1' }], parcels: [
          { shipment: 'lot-a', source: 'receipt', tracking: 'CN-A', purchase: 'PO-A', received: '10', remaining: '5' },
          { shipment: 'lot-b', source: 'receipt', tracking: 'CN-B', purchase: 'PO-B', received: '8', remaining: '6' },
          { shipment: 'lot-history', source: 'manual', tracking: 'CN-OLD', purchase: '手工归属', received: '2', remaining: '2' },
          ...(received ? [{ shipment: 'arrival', source: 'receipt', tracking: 'CN-IN', purchase: 'PO-IN', received, remaining: received }] : [])
        ]
      } : null } :
      { apiBalanceId: catalogListed ? 'catalog-stock' : '', onHand: 0, reserved: 0 };
    const productById = id => ownProducts().find(product => product.id === id);
    const selectedWarehouse = () => ({ id: teamGateway.warehouseId, name: '马来仓库', code: teamGateway.warehouseId === 'malaysia' ? 'MY-JLP' : 'ZG-YW' });
    const activeWarehouses = () => [selectedWarehouse(), { id: 'destination', name: '目标仓' }];
    const setText = (selector, text) => { $(selector).textContent = text; };
    const setControlValue = (selector, value) => { $(selector).value = value; };
    const showToast = () => {};
    const openPurchaseEditor = () => openModal('purchaseModal');
    const renderPurchaseDraft = () => {};
    let draftPurchaseLines = [];
    const localDateTime = () => '2026-12-02T12:00';
    const today = () => '2026-12-02';
    let id = 0;
    const uid = prefix => prefix + '-' + ++id;
    const availableFor = product => availableFromBalance(balanceFor(product));
    const warehouseTypeOf = () => 'forwarder';
    const isCurrentWarehouseRecord = () => true;
    const isPurchaseOpen = () => true;
    const remainingPurchaseLine = line => line.orderedQty - line.receivedQty;
    const asNumber = value => Number(value) || 0;
    const renderSelects = () => { $('#transferDestination').replaceChildren(new Option('目标仓', 'destination')); };
    let draftTransferLines = [], draftTransferPackages = [];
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
    const productMedia = () => '<div class="product-cell"><div class="product-media"></div><div class="product-copy"><strong>帆布包</strong></div></div>';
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
      user: { id: 1, is_owner: true },
      warehouseId: 'malaysia',
      organizationId: 'erp',
      calls: [],
      posted: [],
      state: 'complete',
      async adjustInventory(product, operation, quantity, _note, parcels) {
        this.posted.push([product.skuId, operation, quantity, parcels]);
      },
      async createAndShipTransfer(transfer) { this.posted.push(transfer); },
      async receivePurchase(order, lines, shipment) {
        this.posted.push([order.id, lines[0].id, lines[0].quantity, shipment]);
        received += lines[0].quantity;
        order.lines[0].receivedQty = received;
        renderInventory();
      },
      async setWarehouseItem(warehouse, sku, listed) {
        if (warehouse !== 'malaysia' || sku !== 'catalog-sku') throw Error('Unexpected warehouse item');
        catalogListed = listed;
      },
      async request(path, options = {}) {
        this.calls.push(path);
        if (path === '/ai-recommendations/assistant/') {
          return options.body.messages.at(-1).content.includes('采购')
            ? { reply: '请核对采购。', action: { type: 'purchase', lines: [{ sku: 'AI-BAG-JALUR-08', quantity: 10 }] } }
            : { reply: '可以预览字号。', action: { type: 'appearance', font: 'large' } };
        }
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
       app.slice(app.indexOf('const wmsPanelState'), app.indexOf('function setControlValue(')) +
       app.slice(app.indexOf('function openStockEditor('), app.indexOf('function resetWarehouseEditor(')) +
       app.slice(app.indexOf('function updateStockHint('), app.indexOf('function openReturnEditor(')) +
       app.slice(app.indexOf('async function handleReceiveSubmit('), app.indexOf('async function handleOrderSubmit(')) +
       app.slice(app.indexOf('async function handleAction('), app.indexOf('function bindEvents(')) +
       app.slice(app.indexOf('function renderTransferDraft('), app.indexOf('function openReplenishmentPolicy(')) + `
    $('#stockProduct').replaceChildren(new Option('帆布包', 'bag'));
    $('#stockForm').addEventListener('submit', handleStockSubmit);
    $('#transferForm').addEventListener('submit', handleTransferSubmit);
    $('#receiveForm').addEventListener('submit', handleReceiveSubmit);
    $('#warehouseRows').addEventListener('click', event => {
      const button = event.target.closest('[data-action="receive-forwarder-parcel"], [data-action="review-forwarder-parcel"]');
      if (button) handleAction(button.dataset.action, button.dataset.id, button);
    });
    bindWmsEvents();
    bindWarehouseInventoryActions();
    bindErpAssistant();
    syncErpAssistant();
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
  const parcel = mainRows.locator('[data-forwarder-sku="bag"]');
  const toggle = mainRows.getByRole('button', { name: 'AI-BAG-JALUR-08 包裹明细' });
  const mobWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(mobWidth <= 390);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await parcel.isVisible(), false);
  await toggle.press('Enter');
  await parcel.getByText('CN-A', { exact: true }).waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.match(await parcel.innerText(), /剩余 5/);
  const arrival = parcel.locator('.parcel-card-incoming').filter({ hasText: 'CN-IN' });
  await arrival.waitFor();
  assert.equal(await arrival.getByRole('button', { name: '确认收货' }).getAttribute('data-shipment'), 'arrival');
  assert.equal(await parcel.getByLabel('CN-IN 取用数量').count(), 0);
  assert.equal(await parcel.getByLabel('CN-BLOCKED 取用数量').count(), 0);
  const historical = parcel.locator('.parcel-card').filter({ hasText: 'CN-OLD' });
  assert.match(await historical.innerText(), /登记 2/);
  const pending = parcel.locator('.parcel-card-incoming').filter({ hasText: 'PO-PENDING' });
  assert.match(await pending.innerText(), /待发货/);
  assert.match(await pending.innerText(), /CN-PENDING/);
  assert.equal(await parcel.getByLabel('CN-PENDING 取用数量').count(), 0);
  assert.equal((await sku.getByRole('cell').allTextContents())[4], '36');
  await page.setViewportSize({ width: 1280, height: 850 });
  const first = parcel.locator('.parcel-card').filter({ hasText: 'CN-A' });
  const second = parcel.locator('.parcel-card').filter({ has: page.getByText('CN-B', { exact: true }) });
  const [firstBox, secondBox] = await Promise.all([first.boundingBox(), second.boundingBox()]);
  assert.equal(firstBox.y, secondBox.y);
  assert.equal((await historical.boundingBox()).y, firstBox.y);
  const footer = parcel.locator('.parcel-footer');
  const [totalBox, unassignedBox] = await Promise.all([
    footer.getByText(/本次取用合计/).boundingBox(), footer.getByText(/未归属在库/).boundingBox()
  ]);
  assert.ok(Math.abs(totalBox.y - unassignedBox.y) <= 1);
  assert.ok(secondBox.x >= firstBox.x + firstBox.width);
  assert.equal(await parcel.locator('td').getAttribute('colspan'), '10');
  assert.equal(await mainRows.locator('summary').count(), 0);
  const expandedRow = await sku.boundingBox();
  await toggle.click();
  const collapsedRow = await sku.boundingBox();
  assert.equal(expandedRow.height, collapsedRow.height);
  assert.equal(expandedRow.width, collapsedRow.width);
  await toggle.click();
  await first.getByLabel('CN-A 取用数量').fill('2');
  await second.getByLabel('CN-B 取用数量').fill('3');
  await toggle.click();
  await page.evaluate(() => renderInventory());
  await toggle.click();
  assert.equal(await parcel.locator('[data-parcel-total]').textContent(), '5');
  assert.equal(await first.getByLabel('CN-A 取用数量').inputValue(), '2');
  assert.equal(await second.getByLabel('CN-B 取用数量').inputValue(), '3');
  await first.getByLabel('CN-A 取用数量').fill('7');
  await parcel.getByRole('button', { name: '手动出库' }).click();
  assert.equal(await page.locator('#stockModal').isVisible(), false);
  await first.getByLabel('CN-A 取用数量').fill('2');
  await parcel.getByRole('button', { name: '手动出库' }).click();
  const stockModal = page.locator('#stockModal');
  assert.equal(await stockModal.locator('#stockOperation').inputValue(), 'manual_outbound');
  assert.equal(await stockModal.locator('#stockQuantity').inputValue(), '5');
  assert.equal(await stockModal.getByLabel('CN-A 取用数量').inputValue(), '2');
  assert.equal(await stockModal.getByLabel('CN-B 取用数量').inputValue(), '3');
  await stockModal.getByRole('button', { name: '保存库存调整' }).click();
  assert.deepEqual(await page.evaluate(() => teamGateway.posted[0]), ['bag-sku', 'manual_outbound', '5', { 'lot-a': '2', 'lot-b': '3' }]);
  assert.equal(await parcel.locator('[data-parcel-total]').textContent(), '0');

  await first.getByLabel('CN-A 取用数量').fill('1');
  await second.getByLabel('CN-B 取用数量').fill('4');
  await parcel.getByRole('button', { name: '仓间调拨' }).click();
  const transferModal = page.locator('#transferModal');
  assert.equal(await transferModal.getByLabel('CN-A 取用数量').inputValue(), '1');
  assert.equal(await transferModal.getByLabel('CN-B 取用数量').inputValue(), '4');
  await transferModal.getByRole('button', { name: '创建并发出' }).click();
  const transfer = await page.evaluate(() => teamGateway.posted[1]);
  assert.equal(transfer.lines[0].quantity, 5);
  assert.deepEqual(transfer.parcelAllocations, { 'bag-sku': { 'lot-a': '1', 'lot-b': '4' } });
  assert.equal(await parcel.locator('[data-parcel-total]').textContent(), '0');
  await page.evaluate(() => openReceiveEditor('po-in'));
  assert.equal(await page.locator('#receiveLineList input').count(), 0);
  await page.evaluate(() => closeModal('receiveModal'));
  await pending.getByRole('button', { name: '确认收货' }).click();
  assert.equal(await page.locator('#receiveShipmentId').inputValue(), 'pending-parcel');
  assert.equal(await page.locator('#receiveLineList input').getAttribute('max'), '3');
  await page.evaluate(() => closeModal('receiveModal'));
  await arrival.getByRole('button', { name: '确认收货' }).click();
  const receiveModal = page.locator('#receiveModal');
  assert.equal(await receiveModal.locator('#receiveShipmentId').inputValue(), 'arrival');
  const receiveQty = receiveModal.locator('#receiveLineList input');
  assert.equal(await receiveQty.getAttribute('max'), '4');
  await receiveQty.fill('2');
  await receiveModal.locator('button[type="submit"]').click();
  assert.deepEqual(await page.evaluate(() => teamGateway.posted[2]), ['po-in', 'line-in', 2, 'arrival']);
  assert.equal(await parcel.getByLabel('CN-IN 取用数量').getAttribute('max'), '2');
  assert.match(await arrival.innerText(), /待收 2/);
  assert.equal(await sku.locator('.product-media').evaluate(node => node.getBoundingClientRect().width), 52);
  await parcel.getByRole('button', { name: '核对归属' }).click();
  assert.match(await page.locator('#forwarderReviewInfo').innerText(), /CN-BLOCKED.*1 件/);
  await page.evaluate(() => closeModal('forwarderReviewModal'));
  assert.equal(await row.count(), 0);
  assert.equal(await mainRows.getByText('WMS-ONLY', { exact: true }).count(), 0);
  await page.evaluate(() => { bagListed = false; renderInventory(); });
  assert.equal(await sku.count(), 0);
  await page.getByRole('button', { name: 'AI 助手' }).click();
  await page.getByLabel('给助手发送消息').fill('把字号放大');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('button', { name: '预览', exact: true }).click();
  assert.equal(await page.locator('body').getAttribute('data-erp-font'), 'large');
  await page.getByRole('button', { name: '取消预览' }).click();
  assert.equal(await page.locator('body').getAttribute('data-erp-font'), null);
  await page.getByLabel('给助手发送消息').fill('采购 AI-BAG-JALUR-08 10 件');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('button', { name: '打开采购草稿' }).click();
  assert.equal(await page.locator('#purchaseStatus').inputValue(), 'draft');
  assert.equal(await page.evaluate(() => draftPurchaseLines[0].quantity), 10);
  assert.deepEqual(errors, []);
  console.log('WMS inventory browser flow passed (mock transport).');
} finally {
  await browser.close();
}
