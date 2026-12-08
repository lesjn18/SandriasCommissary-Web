// Inventory module: stock, requisitions (reserve / issue), shortages, movement history.
'use strict';

PAGES.inventory = async (main) => {
  main.innerHTML = '<div class="page-head"><h1>Inventory</h1></div><div id="invTabs"></div>';
  const t = tabs($('#invTabs'), [
    { id: 'stock', label: 'Stock', render: renderStock },
    { id: 'requests', label: 'Requisitions', render: renderRequests },
    { id: 'shortages', label: 'Shortages', render: renderShortages },
    { id: 'history', label: 'History', render: renderHistory },
  ]);
  await t.open('stock');
};

async function renderStock(panel) {
  const rows = await GET('/api/inventory/stock');
  panel.innerHTML = `
    <div class="toolbar">
      <input id="stSearch" type="search" placeholder="Search items…" aria-label="Search items">
      <label class="inline"><input type="checkbox" id="stLow"> Low stock only</label>
      <span class="grow"></span>
      <button class="btn" id="stRefresh">Refresh</button>
    </div>
    <div id="stTable"></div>`;

  const draw = () => {
    const k = $('#stSearch').value.trim().toLowerCase();
    const low = $('#stLow').checked;
    const isLow = (r) => r.ReorderLevel > 0 && r.Available <= r.ReorderLevel;
    const shown = rows.filter((r) => r.ItemName.toLowerCase().includes(k) && (!low || isLow(r)));
    $('#stTable').innerHTML = table([
      { h: 'Item', f: (r) => esc(r.ItemName) },
      { h: 'Unit', f: (r) => esc(r.Unit) },
      { h: 'On hand', cls: 'right', f: (r) => qty(r.OnHand) },
      { h: 'Reserved', cls: 'right', f: (r) => qty(r.Reserved) },
      { h: 'Available', cls: 'right', f: (r) => `<strong>${qty(r.Available)}</strong>${isLow(r) ? ' ' + badge('Short', 'Low') : ''}` },
      { h: 'Reorder level', cls: 'right', f: (r) => qty(r.ReorderLevel) },
      { h: '', cls: 'right', f: (r) => `<div class="actions">
          <button class="btn sm" data-act="receive" data-id="${r.ItemId}">Receive</button>
          <button class="btn sm" data-act="adjust" data-id="${r.ItemId}">Adjust</button>
          <button class="btn sm" data-act="reorder" data-id="${r.ItemId}">Reorder level</button></div>` },
    ], shown, { empty: 'No items match.', rowClass: (r) => (isLow(r) ? 'low' : '') });
    $$('[data-act]', $('#stTable')).forEach((b) => (b.onclick = () => stockAction(b.dataset.act, rows.find((r) => r.ItemId === Number(b.dataset.id)), () => renderStock(panel))));
  };
  $('#stSearch').oninput = draw;
  $('#stLow').onchange = draw;
  $('#stRefresh').onclick = () => renderStock(panel).catch(fail);
  draw();
}

function stockAction(act, item, reload) {
  const cfg = {
    receive: { title: `Receive ${item.ItemName}`, field: 'Quantity received', name: 'quantity', min: '0.01', value: '', remarks: 'Remarks (optional)', required: false },
    adjust: { title: `Adjust ${item.ItemName}`, field: `New count on hand (${item.Unit})`, name: 'newOnHand', min: '0', value: item.OnHand, remarks: 'Reason for the adjustment', required: true },
    reorder: { title: `Reorder level for ${item.ItemName}`, field: `Reorder level (${item.Unit})`, name: 'level', min: '0', value: item.ReorderLevel, remarks: null },
  }[act];
  return modal({
    title: cfg.title, submitLabel: act === 'receive' ? 'Receive' : 'Save',
    body: `
      ${act === 'adjust' ? `<div class="note">Currently ${qty(item.OnHand)} ${esc(item.Unit)} on hand, ${qty(item.Reserved)} reserved.</div>` : ''}
      <label>${esc(cfg.field)} <input name="${cfg.name}" type="number" step="0.01" min="${cfg.min}" required value="${cfg.value}"></label>
      ${cfg.remarks ? `<label>${esc(cfg.remarks)} <input name="remarks" maxlength="200" ${cfg.required ? 'required' : ''}></label>` : ''}`,
    onSubmit: async (f, close) => {
      const d = formData(f);
      if (act === 'receive') {
        const r = await POST('/api/inventory/receive', { itemId: item.ItemId, quantity: d.quantity, remarks: d.remarks });
        toast(`Received ${d.quantity} ${item.Unit} of ${item.ItemName}.` + (r.waitingForStock ? ' Some requisitions are waiting for stock: open the Requisitions tab and reserve again.' : ''));
      } else if (act === 'adjust') {
        await POST('/api/inventory/adjust', { itemId: item.ItemId, newOnHand: d.newOnHand, remarks: d.remarks });
        toast('Stock adjusted.');
      } else {
        await POST('/api/inventory/reorder-level', { itemId: item.ItemId, level: d.level });
        toast('Reorder level saved.');
      }
      close(true); reload();
    },
  });
}

async function renderRequests(panel) {
  const rows = await GET('/api/inventory/requests');
  panel.innerHTML = `<div class="toolbar"><button class="btn" id="rqRefresh">Refresh</button></div><div id="rqTable"></div>`;
  $('#rqRefresh').onclick = () => renderRequests(panel).catch(fail);
  $('#rqTable').innerHTML = table([
    { h: 'RF', f: (r) => `<strong>${esc(r.RfNumber)}</strong>` },
    { h: 'Customer', f: (r) => esc(r.CustomerName) },
    { h: 'Required', f: (r) => fmtDate(r.RequiredDate) },
    { h: 'Status', f: (r) => badge(r.Status) },
    { h: 'Stock', f: (r) => badge(r.StockStatus, r.StockLabel) },
    { h: '', cls: 'right', f: (r) => `<div class="actions">
        <button class="btn sm" data-reserve="${r.RfId}" ${r.StockStatus === 'Issued' ? 'disabled' : ''}>Reserve stock</button>
        <button class="btn sm primary" data-issue="${r.RfId}" ${r.StockStatus === 'Reserved' ? '' : 'disabled'}>Issue</button></div>` },
  ], rows, { empty: 'No approved requisitions to prepare.' });

  $$('[data-reserve]', panel).forEach((b) => (b.onclick = async () => {
    try {
      const r = await POST(`/api/inventory/requests/${b.dataset.reserve}/reserve`);
      if (r.fullyReserved) toast('All items are reserved. You can now issue the stock.');
      else await modal({
        title: 'Partly reserved', hideSubmit: true, cancelLabel: 'OK',
        body: `<p style="margin-top:0">Reserved what is available. Still short (sent to Purchasing):</p>${table(
          [{ h: 'Item', f: (s) => esc(s.itemName) }, { h: 'Short by', cls: 'right', f: (s) => `${qty(s.shortBy)} ${esc(s.unit)}` }], r.shortages)}`,
      });
      renderRequests(panel);
    } catch (e) { fail(e); }
  }));
  $$('[data-issue]', panel).forEach((b) => (b.onclick = async () => {
    if (!(await confirmBox('Issue the reserved stock for this requisition?'))) return;
    try { await POST(`/api/inventory/requests/${b.dataset.issue}/issue`); toast('Stock issued. Requisition marked Fulfilled.'); renderRequests(panel); }
    catch (e) { fail(e); }
  }));
}

async function renderShortages(panel) {
  const rows = await GET('/api/inventory/shortages');
  panel.innerHTML = table([
    { h: 'RF', f: (r) => `<strong>${esc(r.RfNumber)}</strong>` },
    { h: 'Customer', f: (r) => esc(r.CustomerName) },
    { h: 'Item', f: (r) => esc(r.ItemName) },
    { h: 'Short by', cls: 'right', f: (r) => `${qty(r.ShortQuantity)} ${esc(r.Unit)}` },
    { h: 'Status', f: (r) => badge(r.Status) },
    { h: 'Since', f: (r) => fmtDateTime(r.CreatedDate) },
  ], rows, { empty: 'No open shortages.' });
}

async function renderHistory(panel) {
  const rows = await GET('/api/inventory/movements');
  panel.innerHTML = table([
    { h: 'Date', f: (r) => fmtDateTime(r.MovementDate) },
    { h: 'Item', f: (r) => esc(r.ItemName) },
    { h: 'Type', f: (r) => esc(r.MovementType) },
    { h: 'Quantity', cls: 'right', f: (r) => `${r.Quantity > 0 ? '+' : ''}${qty(r.Quantity)} ${esc(r.Unit)}` },
    { h: 'RF', f: (r) => esc(r.RfNumber) },
    { h: 'Remarks', f: (r) => esc(r.Remarks) },
    { h: 'Done by', f: (r) => esc(r.PerformedBy) },
  ], rows, { empty: 'No stock movements yet.' });
}
