// Purchasing module: suppliers, purchase requests, shortages, quotations, purchase orders, history.
'use strict';

PAGES.purchasing = async (main) => {
  await loadCatalogs();
  main.innerHTML = '<div class="page-head"><h1>Purchasing</h1></div><div id="puTabs"></div>';
  const t = tabs($('#puTabs'), [
    { id: 'suppliers', label: 'Suppliers', render: renderSuppliers },
    { id: 'shortages', label: 'Shortages', render: renderPuShortages },
    { id: 'requests', label: 'Purchase requests', render: renderRequestsPu },
    { id: 'quotations', label: 'Quotations', render: renderQuotations },
    { id: 'orders', label: 'Purchase orders', render: renderOrders },
    { id: 'history', label: 'Purchase history', render: renderPuHistory },
  ]);
  await t.open('suppliers');
};

const searchBar = (id, placeholder, extra = '') =>
  `<div class="toolbar"><input id="${id}" type="search" placeholder="${placeholder}" aria-label="${placeholder}"><span class="grow"></span>${extra}</div>`;

// ---------- suppliers ----------
async function renderSuppliers(panel) {
  panel.innerHTML = searchBar('suQ', 'Search suppliers…', '<button class="btn primary" id="suNew">+ New supplier</button>') + '<div id="suTable"></div>';
  const load = async () => {
    const rows = await GET('/api/purchasing/suppliers?q=' + encodeURIComponent($('#suQ').value));
    $('#suTable').innerHTML = table([
      { h: 'Supplier', f: (r) => `<strong>${esc(r.SupplierName)}</strong>` },
      { h: 'Contact', f: (r) => esc(r.ContactPerson) },
      { h: 'Number', f: (r) => esc(r.ContactNumber) },
      { h: 'Email', f: (r) => esc(r.Email) },
      { h: 'Address', f: (r) => esc(r.Address) },
      { h: 'Status', f: (r) => badge(r.Status) },
      { h: '', cls: 'right', f: (r) => `<div class="actions"><button class="btn sm" data-edit="${r.SupplierID}">Edit</button>
          <button class="btn sm" data-toggle="${r.SupplierID}">${r.Status === 'Active' ? 'Deactivate' : 'Activate'}</button></div>` },
    ], rows, { empty: 'No suppliers yet.' });
    $$('[data-edit]', panel).forEach((b) => (b.onclick = () => supplierForm(rows.find((r) => r.SupplierID === Number(b.dataset.edit)), load)));
    $$('[data-toggle]', panel).forEach((b) => (b.onclick = async () => {
      const s = rows.find((r) => r.SupplierID === Number(b.dataset.toggle));
      const next = s.Status === 'Active' ? 'Inactive' : 'Active';
      if (!(await confirmBox(`Change this supplier's status to ${next}?`))) return;
      try { await POST(`/api/purchasing/suppliers/${s.SupplierID}/status`, { status: next }); load(); } catch (e) { fail(e); }
    }));
  };
  $('#suQ').oninput = () => load().catch(fail);
  $('#suNew').onclick = () => supplierForm(null, load);
  await load();
}

function supplierForm(s, reload) {
  return modal({
    title: s ? 'Edit supplier' : 'New supplier',
    body: `<label>Supplier name <input name="supplierName" required maxlength="150" value="${esc(s?.SupplierName)}"></label>
      <div class="row2"><label>Contact person <input name="contactPerson" maxlength="100" value="${esc(s?.ContactPerson)}"></label>
      <label>Contact number <input name="contactNumber" maxlength="30" value="${esc(s?.ContactNumber)}"></label></div>
      <label>Email <input name="email" type="email" maxlength="100" value="${esc(s?.Email)}"></label>
      <label>Address <input name="address" maxlength="250" value="${esc(s?.Address)}"></label>`,
    onSubmit: async (f, close) => {
      if (s) await PUT('/api/purchasing/suppliers/' + s.SupplierID, formData(f)); else await POST('/api/purchasing/suppliers', formData(f));
      toast('Supplier saved.'); close(true); reload();
    },
  });
}

// ---------- shortages ----------
async function renderPuShortages(panel) {
  const groups = await GET('/api/purchasing/shortages');
  if (!groups.length) {
    panel.innerHTML = `<div class="card empty">There are no open shortages.<br>Inventory must first reserve stock for an approved requisition. Items that are not available become shortages here.</div>`;
    return;
  }
  panel.innerHTML = groups.map((g) => `
    <div class="card" style="padding:14px 16px;margin-bottom:12px">
      <div class="page-head" style="margin-bottom:8px">
        <div><h3>${esc(g.RfNumber)} &middot; ${esc(g.CustomerName)}</h3>
        <span class="muted">Requested by ${esc(g.Requester)} &middot; Approved budget: ${g.ApprovedBudget != null ? peso(g.ApprovedBudget) : 'not set'}</span></div>
        <button class="btn primary" data-pr="${g.RfId}">Create purchase request</button>
      </div>
      ${table([{ h: 'Item', f: (i) => esc(i.ItemName) }, { h: 'Short by', cls: 'right', f: (i) => `${qty(i.ShortQuantity)} ${esc(i.Unit)}` }], g.Items)}
    </div>`).join('');
  $$('[data-pr]', panel).forEach((b) => (b.onclick = async () => {
    const g = groups.find((x) => x.RfId === Number(b.dataset.pr));
    if (!(await confirmBox(`Create a purchase request for the shortage only?\n\nRF: ${g.RfNumber}\nItems short: ${g.Items.length}`))) return;
    try {
      const r = await POST(`/api/purchasing/shortages/${g.RfId}/purchase-request`);
      toast(`Purchase request ${r.prNumber} created (${r.items} item${r.items === 1 ? '' : 's'}).`);
      renderPuShortages(panel);
    } catch (e) { fail(e); }
  }));
}

// ---------- purchase requests ----------
async function renderRequestsPu(panel) {
  panel.innerHTML = searchBar('prQ', 'Search by PR number, requester, status…', '<button class="btn primary" id="prNew">+ New purchase request</button>') + '<div id="prTable"></div>';
  const load = async () => {
    const rows = await GET('/api/purchasing/requests?q=' + encodeURIComponent($('#prQ').value));
    $('#prTable').innerHTML = table([
      { h: 'PR number', f: (r) => `<strong>${esc(r.PRNumber)}</strong>` },
      { h: 'RF', f: (r) => esc(r.RequisitionReference) },
      { h: 'Requested by', f: (r) => esc(r.RequestedBy) },
      { h: 'Date', f: (r) => fmtDate(r.RequestDate) },
      { h: 'Required', f: (r) => fmtDate(r.RequiredDate) },
      { h: 'Budget', cls: 'right', f: (r) => peso(r.EstimatedBudget) },
      { h: 'Status', f: (r) => badge(r.RequestStatus) },
      { h: '', cls: 'right', f: (r) => `<button class="btn sm" data-open="${r.PurchaseRequestID}">Open</button>` },
    ], rows, { empty: 'No purchase requests yet.' });
    $$('[data-open]', panel).forEach((b) => (b.onclick = () => purchaseRequestDialog(Number(b.dataset.open), load)));
  };
  $('#prQ').oninput = () => load().catch(fail);
  $('#prNew').onclick = () => newPurchaseRequest(load);
  await load();
}

function newPurchaseRequest(reload) {
  return modal({
    title: 'New purchase request',
    body: `<label>Requested by <input name="requestedBy" required maxlength="200" value="${esc(state.me.FullName)}"></label>
      <div class="row2"><label>Required date <input name="requiredDate" type="date"></label>
      <label>Estimated budget (₱) <input name="estimatedBudget" type="number" min="0" step="0.01"></label></div>
      <label>Purpose <textarea name="purpose" maxlength="500"></textarea></label>
      <p class="muted" style="margin:0">You can add the items after the request is created.</p>`,
    onSubmit: async (f, close) => {
      const r = await POST('/api/purchasing/requests', formData(f));
      toast(`Purchase request ${r.prNumber} created.`); close(true); await reload(); purchaseRequestDialog(r.id, reload);
    },
  });
}

async function purchaseRequestDialog(id, reload) {
  const draw = async () => {
    const pr = await GET('/api/purchasing/requests/' + id);
    const total = pr.Items.reduce((s, i) => s + (i.EstimatedSubtotal || 0), 0);
    return { pr, html: `
      <dl class="kv">
        <dt>Status</dt><dd>${badge(pr.RequestStatus)}</dd>
        <dt>Requested by</dt><dd>${esc(pr.RequestedBy)} on ${fmtDate(pr.RequestDate)}</dd>
        <dt>RF reference</dt><dd>${esc(pr.RequisitionReference) || '<span class="muted">none</span>'}</dd>
        <dt>Required date</dt><dd>${fmtDate(pr.RequiredDate)}</dd>
        <dt>Estimated budget</dt><dd>${peso(pr.EstimatedBudget)}</dd>
        <dt>Purpose</dt><dd>${esc(pr.Purpose)}</dd>
      </dl>
      <div class="section-title"><h3>Items</h3><button type="button" class="btn sm" data-additem>+ Add item</button></div>
      ${table([
        { h: 'Item', f: (i) => esc(i.ItemName) }, { h: 'Quantity', cls: 'right', f: (i) => `${qty(i.Quantity)} ${esc(i.Unit)}` },
        { h: 'Est. unit price', cls: 'right', f: (i) => peso(i.EstimatedUnitPrice) }, { h: 'Subtotal', cls: 'right', f: (i) => peso(i.EstimatedSubtotal) },
        { h: 'Remarks', f: (i) => esc(i.Remarks) },
        { h: '', cls: 'right', f: (i) => `<button type="button" class="btn sm danger" data-rmitem="${i.RequestItemID}">Remove</button>` },
      ], pr.Items, { empty: 'No items yet.' })}
      ${pr.Items.some((i) => i.EstimatedSubtotal != null) ? `<div class="total">Estimated total: ${peso(total)}</div>` : ''}
      <div class="actions" style="justify-content:flex-start;margin-top:12px">
        <label class="inline">Set status
          <select data-status style="width:auto;margin:0">${['Pending', 'Approved', 'Rejected', 'Ordered', 'Cancelled'].map((s) => `<option ${s === pr.RequestStatus ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
        <button type="button" class="btn" data-edit>Edit details</button>
        <button type="button" class="btn danger" data-delete>Delete request</button>
      </div>` };
  };

  const first = await draw().catch((e) => { fail(e); return null; });
  if (!first) return;
  let currentPr = first.pr;
  await modal({
    title: `Purchase request ${first.pr.PRNumber}`, body: first.html, wide: true, hideSubmit: true, cancelLabel: 'Close',
    onOpen: (form, close) => {
      const refresh = async () => {
        const d = await draw(); currentPr = d.pr; $('.modal-body', form.closest('.overlay')).innerHTML = d.html; await reload();
      };
      form.addEventListener('change', async (e) => {
        if (!e.target.matches('[data-status]')) return;
        try { await POST(`/api/purchasing/requests/${id}/status`, { status: e.target.value }); toast('Status updated.'); await refresh(); } catch (err) { fail(err); }
      });
      form.addEventListener('click', async (e) => {
        const t = e.target;
        try {
          if (t.matches('[data-additem]')) {
            await modal({
              title: 'Add item', submitLabel: 'Add',
              body: `<label>Item name <input name="itemName" required maxlength="300" list="itemNames"></label>
                <datalist id="itemNames">${state.items.map((i) => `<option value="${esc(i.ItemName)}">`).join('')}</datalist>
                <div class="row3"><label>Quantity <input name="quantity" type="number" step="0.01" min="0.01" required></label>
                <label>Unit <input name="unit" required maxlength="60"></label>
                <label>Est. unit price <input name="estimatedUnitPrice" type="number" step="0.01" min="0"></label></div>
                <label>Remarks <input name="remarks" maxlength="500"></label>`,
              onOpen: (f) => {
                f.elements.itemName.addEventListener('change', () => {
                  const m = state.items.find((i) => i.ItemName.toLowerCase() === f.elements.itemName.value.trim().toLowerCase());
                  if (m && !f.elements.unit.value) f.elements.unit.value = m.Unit;
                });
              },
              onSubmit: async (f, c) => { await POST(`/api/purchasing/requests/${id}/items`, formData(f)); c(true); },
            });
            await refresh();
          } else if (t.matches('[data-rmitem]')) {
            if (await confirmBox('Remove this item from the purchase request?')) { await DEL(`/api/purchasing/requests/${id}/items/${t.dataset.rmitem}`); await refresh(); }
          } else if (t.matches('[data-edit]')) {
            await modal({
              title: 'Edit purchase request', submitLabel: 'Save',
              body: `<label>RF reference <input name="requisitionReference" maxlength="100" value="${esc(currentPr.RequisitionReference)}"></label>
                <label>Requested by <input name="requestedBy" required maxlength="200" value="${esc(currentPr.RequestedBy)}"></label>
                <div class="row2"><label>Required date <input name="requiredDate" type="date" value="${fmtDate(currentPr.RequiredDate)}"></label>
                <label>Estimated budget (₱) <input name="estimatedBudget" type="number" min="0" step="0.01" value="${currentPr.EstimatedBudget ?? ''}"></label></div>
                <label>Purpose <textarea name="purpose" maxlength="500">${esc(currentPr.Purpose)}</textarea></label>`,
              onSubmit: async (f, c) => { await PUT('/api/purchasing/requests/' + id, formData(f)); toast('Purchase request updated.'); c(true); },
            });
            await refresh();
          } else if (t.matches('[data-delete]')) {
            if (await confirmBox('Delete this purchase request and its items? This cannot be undone.', { danger: true })) {
              await DEL('/api/purchasing/requests/' + id); toast('Purchase request deleted.'); close(true); reload();
            }
          }
        } catch (err) { fail(err); }
      });
    },
  });
}

// ---------- quotations ----------
async function renderQuotations(panel) {
  const rows = await GET('/api/purchasing/quotations');
  panel.innerHTML = `<div class="toolbar"><span class="grow"></span><button class="btn primary" id="qtNew">+ New quotation</button></div><div id="qtTable"></div>`;
  $('#qtTable').innerHTML = table([
    { h: 'Quotation', f: (r) => `<strong>${esc(r.QuotationNumber)}</strong>` },
    { h: 'Supplier', f: (r) => esc(r.SupplierName) },
    { h: 'Date', f: (r) => fmtDate(r.QuotationDate) },
    { h: 'Valid until', f: (r) => fmtDate(r.ValidUntil) },
    { h: 'Total', cls: 'right', f: (r) => peso(r.Total) },
    { h: 'Status', f: (r) => badge(r.Status) },
    { h: '', cls: 'right', f: (r) => `<button class="btn sm" data-open="${r.QuotationID}">Open</button>` },
  ], rows, { empty: 'No quotations yet.' });
  $('#qtNew').onclick = () => documentForm('quotation', () => renderQuotations(panel));
  $$('[data-open]', panel).forEach((b) => (b.onclick = () => documentDialog('quotation', Number(b.dataset.open), () => renderQuotations(panel))));
}

// ---------- purchase orders ----------
async function renderOrders(panel) {
  const rows = await GET('/api/purchasing/orders');
  panel.innerHTML = `<div class="toolbar"><span class="grow"></span><button class="btn primary" id="poNew">+ New purchase order</button></div><div id="poTable"></div>`;
  $('#poTable').innerHTML = table([
    { h: 'PO number', f: (r) => `<strong>${esc(r.PONumber)}</strong>` },
    { h: 'Supplier', f: (r) => esc(r.SupplierName) },
    { h: 'Order date', f: (r) => fmtDate(r.OrderDate) },
    { h: 'Expected', f: (r) => fmtDate(r.ExpectedDeliveryDate) },
    { h: 'Total', cls: 'right', f: (r) => peso(r.TotalAmount) },
    { h: 'Status', f: (r) => badge(r.Status) },
    { h: '', cls: 'right', f: (r) => `<button class="btn sm" data-open="${r.PurchaseOrderID}">Open</button>` },
  ], rows, { empty: 'No purchase orders yet.' });
  $('#poNew').onclick = () => documentForm('order', () => renderOrders(panel));
  $$('[data-open]', panel).forEach((b) => (b.onclick = () => documentDialog('order', Number(b.dataset.open), () => renderOrders(panel))));
}

const DOC = {
  quotation: { url: 'quotations', title: 'quotation', numKey: 'QuotationNumber', statuses: ['Pending', 'Accepted', 'Rejected', 'Expired'], status: 'Status' },
  order: { url: 'orders', title: 'purchase order', numKey: 'PONumber', statuses: ['Pending', 'Ordered', 'Received', 'Cancelled'], status: 'Status' },
};

async function documentForm(kind, reload) {
  const cfg = DOC[kind];
  const suppliers = (await GET('/api/purchasing/suppliers')).filter((s) => s.Status === 'Active');
  if (!suppliers.length) return toast('Add an active supplier first.', true);
  let editor;
  const isQ = kind === 'quotation';
  await modal({
    title: `New ${cfg.title}`, wide: true,
    body: `<div class="row3">
        <label>Supplier <select name="supplierId" required><option value="">Choose…</option>${suppliers.map((s) => `<option value="${s.SupplierID}">${esc(s.SupplierName)}</option>`).join('')}</select></label>
        <label>${isQ ? 'Quotation date' : 'Order date'} <input name="${isQ ? 'quotationDate' : 'orderDate'}" type="date" value="${todayStr()}"></label>
        <label>${isQ ? 'Valid until' : 'Expected delivery'} <input name="${isQ ? 'validUntil' : 'expectedDeliveryDate'}" type="date"></label>
      </div>
      <label>Remarks <input name="remarks" maxlength="300"></label>
      <div class="section-title"><h3>Items</h3></div><div id="docLines"></div>`,
    onOpen: (form) => { editor = lineEditor($('#docLines', form), { mode: 'price' }); },
    onSubmit: async (form, close) => {
      const r = await POST('/api/purchasing/' + cfg.url, { ...formData(form), items: editor.get() });
      toast(`${r.number} created.`); close(true); reload();
    },
  });
}

async function documentDialog(kind, id, reload) {
  const cfg = DOC[kind];
  const doc = await GET(`/api/purchasing/${cfg.url}/${id}`).catch((e) => { fail(e); return null; });
  if (!doc) return;
  const total = doc.Items.reduce((s, i) => s + i.Subtotal, 0);
  await modal({
    title: `${cfg.title[0].toUpperCase() + cfg.title.slice(1)} ${doc[cfg.numKey]}`, wide: true, hideSubmit: true, cancelLabel: 'Close',
    body: `<dl class="kv">
        <dt>Supplier</dt><dd>${esc(doc.SupplierName)}</dd>
        <dt>Status</dt><dd><select data-status style="width:auto;margin:0">${cfg.statuses.map((s) => `<option ${s === doc.Status ? 'selected' : ''}>${s}</option>`).join('')}</select></dd>
        <dt>${kind === 'order' ? 'Order date' : 'Date'}</dt><dd>${fmtDate(doc.OrderDate || doc.QuotationDate)}</dd>
        <dt>${kind === 'order' ? 'Expected delivery' : 'Valid until'}</dt><dd>${fmtDate(doc.ExpectedDeliveryDate || doc.ValidUntil)}</dd>
        ${doc.Remarks ? `<dt>Remarks</dt><dd>${esc(doc.Remarks)}</dd>` : ''}
      </dl>
      ${table([
        { h: 'Item', f: (i) => esc(i.ItemName) }, { h: 'Quantity', cls: 'right', f: (i) => `${qty(i.Quantity)} ${esc(i.Unit)}` },
        { h: 'Unit price', cls: 'right', f: (i) => peso(i.UnitPrice) }, { h: 'Subtotal', cls: 'right', f: (i) => peso(i.Subtotal) },
        { h: 'Remarks', f: (i) => esc(i.Remarks) },
      ], doc.Items)}
      <div class="total">Total: ${peso(total)}</div>
      <div class="actions" style="justify-content:flex-start"><button type="button" class="btn" data-print>Print</button></div>`,
    onOpen: (form, close) => {
      form.querySelector('[data-print]').onclick = () => window.print();
      form.querySelector('[data-status]').onchange = async (e) => {
        try { await POST(`/api/purchasing/${cfg.url}/${id}/status`, { status: e.target.value }); toast('Status updated.'); reload(); }
        catch (err) { fail(err); }
      };
    },
  });
}

// ---------- history ----------
async function renderPuHistory(panel) {
  const rows = await GET('/api/purchasing/history');
  panel.innerHTML = table([
    { h: 'Date', f: (r) => fmtDateTime(r.ActivityDate) },
    { h: 'PO', f: (r) => esc(r.PONumber) },
    { h: 'Activity', f: (r) => esc(r.ActivityType) },
    { h: 'Description', f: (r) => esc(r.Description) },
    { h: 'Done by', f: (r) => esc(r.PerformedBy) },
  ], rows, { empty: 'No purchasing activity yet. Creating or updating a purchase order adds a record here.' });
}
