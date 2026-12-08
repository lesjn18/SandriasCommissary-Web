// Shared helpers: API calls, HTML escaping, modals, tables, line editors.
'use strict';

const PAGES = {};
const state = { me: null, modules: [], items: [], dishes: [] };

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const fmtDate = (s) => (s ? String(s).slice(0, 10) : '');
const fmtDateTime = (s) => (s ? String(s).replace('T', ' ').slice(0, 16) : '');
const n2 = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const peso = (v) => (v === null || v === undefined || v === '' ? '' : '₱' + n2(v));
const qty = (v) => (v === null || v === undefined ? '' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 }));
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const roleName = (r) => ({ InventoryClerk: 'Inventory clerk' }[r] || r);

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (res.status === 401 && !url.endsWith('/login')) { showLogin(); throw new Error('Please sign in again.'); }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}
const GET = (u) => api('GET', u);
const POST = (u, b = {}) => api('POST', u, b);
const PUT = (u, b = {}) => api('PUT', u, b);
const DEL = (u) => api('DELETE', u);

function toast(msg, isErr = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (isErr ? ' err' : '');
  t.textContent = msg;
  $('#toasts').append(t);
  setTimeout(() => t.remove(), isErr ? 6000 : 3500);
}
const fail = (e) => toast(e.message || String(e), true);

// ----- status badges -----
const BADGE = {
  Pending: 'warn', Approved: 'ok', Returned: 'info', Cancelled: 'bad', PendingFulfillment: 'warn', Fulfilled: 'ok',
  Short: 'warn', Reserved: 'info', Issued: 'ok', None: '',
  Open: 'warn', Ordered: 'info', Covered: 'ok',
  Active: 'ok', Inactive: '', Rejected: 'bad', Accepted: 'ok', Expired: '', Received: 'ok',
  Scheduled: 'info', Preparing: 'warn', 'Out for Delivery': 'warn', Delivered: 'ok',
};
const badge = (s, label) => `<span class="badge ${BADGE[s] || ''}">${esc(label || s)}</span>`;

// ----- modal -----
// Returns a promise that resolves when the modal closes. onSubmit(formEl, close) runs when the form is submitted.
function modal({ title, body, wide = false, submitLabel = 'Save', cancelLabel = 'Cancel', hideSubmit = false, onSubmit, onOpen }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML = `
      <form class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="modal-head"><h2>${esc(title)}</h2><button type="button" class="x" aria-label="Close">&times;</button></div>
        <div class="modal-body">${body}</div>
        <div class="modal-foot">
          <button type="button" class="btn" data-cancel>${esc(cancelLabel)}</button>
          ${hideSubmit ? '' : `<button type="submit" class="btn primary">${esc(submitLabel)}</button>`}
        </div>
      </form>`;
    document.body.append(overlay);
    const form = $('form', overlay);
    let done = false;
    const close = (result) => {
      if (done) return;
      done = true;
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      if (prevFocus && prevFocus.focus) prevFocus.focus();
      resolve(result);
    };
    const onKey = (e) => { if (e.key === 'Escape' && overlay === $$('.overlay').pop()) close(false); };
    document.addEventListener('keydown', onKey);
    $('.x', overlay).onclick = () => close(false);
    $('[data-cancel]', overlay).onclick = () => close(false);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(false); });
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (!onSubmit) return close(true);
      const btn = $('button[type=submit]', form);
      if (btn) btn.disabled = true;
      try { await onSubmit(form, close); }
      catch (err) { fail(err); }
      finally { if (btn && !done) btn.disabled = false; }
    };
    if (onOpen) onOpen(form, close);
    const first = $('input:not([type=hidden]):not([readonly]), select, textarea', form);
    (first || $('button', form)).focus();
  });
}

function confirmBox(message, { okLabel = 'Yes', danger = false } = {}) {
  return modal({
    title: 'Please confirm',
    body: `<p style="margin:0;white-space:pre-line">${esc(message)}</p>`,
    submitLabel: okLabel, cancelLabel: 'No',
    onSubmit: (_f, close) => close(true),
  }).then((v) => v === true);
}

function askReason(title, label) {
  let value = null;
  return modal({
    title, submitLabel: 'Continue',
    body: `<label>${esc(label)}<textarea name="reason" required maxlength="300"></textarea></label>`,
    onSubmit: (f, close) => { value = new FormData(f).get('reason').trim(); if (!value) throw new Error('A reason is required.'); close(true); },
  }).then((ok) => (ok ? value : null));
}

// ----- tables -----
// cols: [{ h: 'Header', f: (row) => htmlString, cls: 'right' }]
function table(cols, rows, { empty = 'Nothing to show.', rowClass, rowAttr } = {}) {
  if (!rows.length) return `<div class="card empty">${esc(empty)}</div>`;
  return `<div class="card tablewrap"><table class="grid"><thead><tr>${cols.map((c) => `<th class="${c.cls || ''}">${esc(c.h)}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r, i) => `<tr class="${rowClass ? rowClass(r) : ''}" ${rowAttr ? rowAttr(r, i) : ''}>${cols.map((c) => `<td class="${c.cls || ''}">${c.f(r)}</td>`).join('')}</tr>`).join('')
  }</tbody></table></div>`;
}

function tabs(host, defs, initial) {
  host.innerHTML = `<div class="tabs" role="tablist">${defs.map((d) => `<button role="tab" data-tab="${d.id}" aria-selected="false">${esc(d.label)}</button>`).join('')}</div><div data-panel></div>`;
  const panel = $('[data-panel]', host);
  const show = async (id) => {
    $$('[data-tab]', host).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === id)));
    panel.innerHTML = '<p class="muted">Loading…</p>';
    const def = defs.find((d) => d.id === id);
    try { await def.render(panel); } catch (e) { panel.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; }
  };
  $$('[data-tab]', host).forEach((b) => (b.onclick = () => show(b.dataset.tab)));
  return { show: () => show($$('[data-tab]', host).find((b) => b.getAttribute('aria-selected') === 'true')?.dataset.tab || initial || defs[0].id), open: show };
}

function itemOptions(selected) {
  return `<option value="">Choose an item…</option>` + state.items.map((i) => `<option value="${i.ItemId}" ${i.ItemId === selected ? 'selected' : ''}>${esc(i.ItemName)}</option>`).join('');
}

// Editable list of item lines. mode: 'req' (qty + notes) or 'price' (qty + unit price + remarks).
function lineEditor(host, { mode, initial = [], onChange }) {
  const price = mode === 'price';
  host.innerHTML = `<table class="lines"><thead><tr>
      <th style="width:38%">Item</th><th>Unit</th><th style="width:14%">Quantity</th>
      ${price ? '<th style="width:16%">Unit price</th><th class="right">Subtotal</th>' : ''}
      <th>${price ? 'Remarks' : 'Notes'}</th><th></th></tr></thead><tbody></tbody></table>
    <div class="actions" style="justify-content:space-between"><button type="button" class="btn sm" data-add>+ Add item</button>${price ? '<div class="total" data-total></div>' : '<span></span>'}</div>`;
  const body = $('tbody', host);
  const recalc = () => {
    if (price) {
      let total = 0;
      $$('tr', body).forEach((tr) => {
        const sub = (Number($('[name=quantity]', tr).value) || 0) * (Number($('[name=unitPrice]', tr).value) || 0);
        total += sub; $('[data-sub]', tr).textContent = n2(sub);
      });
      $('[data-total]', host).textContent = 'Total: ' + peso(total);
    }
    if (onChange) onChange();
  };
  const addRow = (line = {}) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><select name="itemId" required aria-label="Item">${itemOptions(line.itemId)}</select></td>
      <td class="unit" data-unit>${esc(state.items.find((i) => i.ItemId === line.itemId)?.Unit || '')}</td>
      <td><input name="quantity" type="number" step="0.01" min="0.01" required value="${line.quantity ?? ''}" aria-label="Quantity"></td>
      ${price ? `<td><input name="unitPrice" type="number" step="0.01" min="0" required value="${line.unitPrice ?? ''}" aria-label="Unit price"></td><td class="unit right" data-sub>0.00</td>` : ''}
      <td><input name="notes" maxlength="200" value="${esc(line.notes ?? line.remarks ?? '')}" aria-label="Notes"></td>
      <td><button type="button" class="btn sm danger" data-rm aria-label="Remove row">&times;</button></td>`;
    $('select', tr).onchange = (e) => { $('[data-unit]', tr).textContent = state.items.find((i) => i.ItemId === Number(e.target.value))?.Unit || ''; };
    $('[data-rm]', tr).onclick = () => { tr.remove(); recalc(); };
    tr.addEventListener('input', recalc);
    body.append(tr);
  };
  $('[data-add]', host).onclick = () => { addRow(); recalc(); };
  (initial.length ? initial : [{}]).forEach(addRow);
  recalc();
  const rowsOf = () => $$('tr', body);
  const noteOf = (tr) => 'For ' + [...tr._src].join(', ');
  return {
    // Dish -> items: add the dish's items (merged with rows that already exist). The chef only types quantities.
    addFromDish(dishName, items) {
      // drop the empty starter row
      rowsOf().forEach((tr) => { if (!$('[name=itemId]', tr).value && !$('[name=quantity]', tr).value) tr.remove(); });
      let added = 0;
      for (const it of items) {
        const existing = rowsOf().find((tr) => Number($('[name=itemId]', tr).value) === it.ItemId);
        if (existing) {
          if (existing._auto) {
            const note = $('[name=notes]', existing);
            const wasAuto = note.value === noteOf(existing);
            existing._src.add(dishName);
            if (wasAuto) note.value = noteOf(existing);
          }
          continue;
        }
        addRow({ itemId: it.ItemId });
        const tr = rowsOf().at(-1);
        tr._auto = true; tr._src = new Set([dishName]);
        $('[name=notes]', tr).value = noteOf(tr);
        added++;
      }
      recalc();
      const firstEmpty = rowsOf().find((tr) => !$('[name=quantity]', tr).value);
      if (firstEmpty) $('[name=quantity]', firstEmpty).focus({ preventScroll: true });
      return added;
    },
    // Dish removed: remove the rows that only that dish brought in.
    removeDish(dishName) {
      for (const tr of rowsOf()) {
        if (!tr._auto || !tr._src.has(dishName)) continue;
        const note = $('[name=notes]', tr);
        const wasAuto = note.value === noteOf(tr);
        tr._src.delete(dishName);
        if (tr._src.size === 0) tr.remove();
        else if (wasAuto) note.value = noteOf(tr);
      }
      if (!rowsOf().length) addRow();
      recalc();
    },
    refreshItems() { $$('select[name=itemId]', host).forEach((s) => { const v = s.value; s.innerHTML = itemOptions(Number(v)); }); },
    get() {
      return $$('tr', body).map((tr) => ({
        itemId: Number($('[name=itemId]', tr).value) || null,
        quantity: Number($('[name=quantity]', tr).value),
        unitPrice: price ? Number($('[name=unitPrice]', tr).value) : undefined,
        notes: $('[name=notes]', tr).value, remarks: $('[name=notes]', tr).value,
      }));
    },
  };
}

const formData = (form) => Object.fromEntries(new FormData(form).entries());

async function loadCatalogs() {
  [state.items, state.dishes, state.recipes] = await Promise.all([GET('/api/items'), GET('/api/dishes'), GET('/api/recipes')]);
}

// "Add new item" dialog, shared by the requisition form.
async function addItemDialog() {
  let created = null;
  await modal({
    title: 'New item',
    body: `<label>Item name <input name="itemName" required maxlength="100"></label>
           <label>Unit <input name="unit" required maxlength="20" placeholder="kg, pcs, L, box…"></label>`,
    onSubmit: async (f, close) => { created = await POST('/api/items', formData(f)); close(true); },
  });
  if (created) await loadCatalogs();
  return created;
}
