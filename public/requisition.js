// Requisition module: list, create/edit form, review (approve / return / cancel).
'use strict';

const ORDER_LABEL = { PackedMeal: 'Packed meal', Catering: 'Catering' };

PAGES.requisition = async (main) => {
  const role = state.me.Role;
  const canCreate = role === 'Chef';
  main.innerHTML = `
    <div class="page-head"><h1>Requisitions</h1>${canCreate ? '<button class="btn primary" id="newRf">+ New requisition</button>' : ''}</div>
    <div class="toolbar">
      <label class="inline">Status
        <select id="rfStatus"><option value="">All</option>${['Pending', 'Approved', 'Returned', 'Cancelled', 'PendingFulfillment', 'Fulfilled'].map((s) => `<option>${s}</option>`).join('')}</select>
      </label>
      <button class="btn" id="rfRefresh">Refresh</button>
    </div>
    <div id="rfList"></div>`;

  const load = async () => {
    const status = $('#rfStatus').value;
    const rows = await GET('/api/requisitions' + (status ? `?status=${encodeURIComponent(status)}` : ''));
    $('#rfList').innerHTML = table([
      { h: 'RF', f: (r) => `<strong>${esc(r.RfNumber)}</strong>` },
      { h: 'Date', f: (r) => fmtDate(r.RequestDate) },
      { h: 'Requester', f: (r) => esc(r.Requester) },
      { h: 'Type', f: (r) => ORDER_LABEL[r.OrderType] },
      { h: 'Customer', f: (r) => esc(r.CustomerName) },
      { h: 'Event', f: (r) => fmtDate(r.EventDate) },
      { h: 'Pax', cls: 'right', f: (r) => esc(r.Pax) },
      { h: 'Status', f: (r) => badge(r.Status) },
      { h: '', cls: 'right', f: (r) => `<button class="btn sm" data-open="${r.RfId}">View / Review</button>` },
    ], rows, { empty: 'No requisitions yet.' });
    $$('[data-open]').forEach((b) => (b.onclick = () => openDetails(Number(b.dataset.open), load)));
  };
  $('#rfStatus').onchange = () => load().catch(fail);
  $('#rfRefresh').onclick = () => load().catch(fail);
  if (canCreate) $('#newRf').onclick = () => openForm(null, load);
  await load();
};

// ---------- details / review ----------
async function openDetails(rfId, reload) {
  const rf = await GET('/api/requisitions/' + rfId).catch((e) => { fail(e); return null; });
  if (!rf) return;
  const packed = rf.OrderType === 'PackedMeal';
  const role = state.me.Role;
  const canDecide = role === 'Owner' && rf.Status === 'Pending';
  const canEdit = role === 'Chef' && ['Pending', 'Returned'].includes(rf.Status);
  const canCancel = ['Chef', 'Owner'].includes(role) && ['Pending', 'Returned'].includes(rf.Status);

  const body = `
    <dl class="kv">
      <dt>Status</dt><dd>${badge(rf.Status)}</dd>
      <dt>Type</dt><dd>${ORDER_LABEL[rf.OrderType]}</dd>
      <dt>Customer</dt><dd>${esc(rf.CustomerName)}</dd>
      <dt>Event date</dt><dd>${fmtDate(rf.EventDate)} ${rf.Venue ? ' &middot; ' + esc(rf.Venue) : ''}</dd>
      <dt>${packed ? 'Total boxes' : 'Guests (pax)'}</dt><dd>${esc(rf.Pax)}</dd>
      <dt>Purpose</dt><dd>${esc(rf.Purpose)}</dd>
      <dt>Required date</dt><dd>${fmtDate(rf.RequiredDate)}</dd>
      <dt>Requested by</dt><dd>${esc(rf.Requester)} on ${fmtDate(rf.RequestDate)}</dd>
      ${rf.ApprovedBudget != null ? `<dt>Approved budget</dt><dd>${peso(rf.ApprovedBudget)} (by ${esc(rf.ApprovedBy)})</dd>` : ''}
      ${rf.Remarks ? `<dt>Remarks</dt><dd>${esc(rf.Remarks)}</dd>` : ''}
    </dl>
    <h3>Dishes</h3>
    ${table([
      { h: 'Dish', f: (d) => esc(d.DishName) }, { h: 'Category', f: (d) => esc(d.Category) },
      ...(packed ? [{ h: 'Boxes', cls: 'right', f: (d) => esc(d.Packs) }] : []),
    ], rf.Dishes)}
    <div class="section-title"><h3>Items</h3></div>
    ${table([
      { h: 'Item', f: (i) => esc(i.ItemName) }, { h: 'Unit', f: (i) => esc(i.Unit) },
      { h: 'Quantity', cls: 'right', f: (i) => qty(i.Quantity) }, { h: 'Notes', f: (i) => esc(i.Notes) },
    ], rf.Items)}
    ${canDecide ? `<div class="section-title"><h3>Decision</h3></div>
      <label>Approved budget (₱) <input name="budget" type="number" step="0.01" min="0.01" placeholder="Required to approve"></label>` : ''}
    <div class="actions" style="justify-content:flex-start;margin-top:10px">
      ${canEdit ? '<button type="button" class="btn" data-act="edit">Edit</button>' : ''}
      ${canDecide ? '<button type="button" class="btn primary" data-act="approve">Approve</button><button type="button" class="btn" data-act="return">Return</button>' : ''}
      ${canCancel ? '<button type="button" class="btn danger" data-act="cancel">Cancel requisition</button>' : ''}
    </div>`;

  await modal({
    title: `Requisition ${rf.RfNumber}`, body, wide: true, hideSubmit: true, cancelLabel: 'Close',
    onOpen: (form, close) => {
      form.addEventListener('click', async (e) => {
        const act = e.target.dataset?.act;
        if (!act) return;
        try {
          if (act === 'edit') { close(true); return openForm(rf, reload); }
          if (act === 'approve') {
            const budget = Number(form.elements.budget.value);
            if (!(budget > 0)) throw new Error('Enter the approved budget before approving.');
            if (!(await confirmBox(`Approve ${rf.RfNumber} with a budget of ${peso(budget)}?`))) return;
            await POST(`/api/requisitions/${rfId}/approve`, { budget });
            toast('Requisition approved.');
          }
          if (act === 'return') {
            const reason = await askReason('Return requisition', 'Reason for returning:');
            if (!reason) return;
            await POST(`/api/requisitions/${rfId}/return`, { reason });
            toast('Requisition returned to the chef.');
          }
          if (act === 'cancel') {
            const reason = await askReason('Cancel requisition', 'Reason for cancelling:');
            if (!reason) return;
            await POST(`/api/requisitions/${rfId}/cancel`, { reason });
            toast('Requisition cancelled.');
          }
          close(true); reload();
        } catch (err) { fail(err); }
      });
    },
  });
}

// ---------- create / edit form ----------
async function openForm(existing, reload) {
  await loadCatalogs();
  const rf = existing || { OrderType: 'Catering', Dishes: [], Items: [] };
  const dishes = rf.Dishes.map((d) => ({ dishId: d.DishId, dishName: d.DishName, category: d.Category || 'Custom', packs: d.Packs }));
  let editor;

  const body = `
    <div class="note" data-note></div>
    <div class="row3">
      <label>Order type <select name="orderType"><option value="PackedMeal">Packed meal</option><option value="Catering">Catering</option></select></label>
      <label>Customer name <input name="customerName" required maxlength="100" value="${esc(rf.CustomerName)}"></label>
      <label><span data-paxlabel>Guests</span> <input name="pax" type="number" min="1" step="1" value="${rf.Pax ?? ''}"></label>
    </div>
    <div class="row3">
      <label>Event date <input name="eventDate" type="date" value="${fmtDate(rf.EventDate)}"></label>
      <label>Venue <input name="venue" maxlength="150" value="${esc(rf.Venue)}"></label>
      <label>Required date <input name="requiredDate" type="date" value="${fmtDate(rf.RequiredDate)}"></label>
    </div>
    <label>Purpose <input name="purpose" required maxlength="200" value="${esc(rf.Purpose)}"></label>

    <div class="section-title"><h3>Main dishes</h3></div>
    <div class="toolbar">
      <select id="dishPick" style="min-width:260px"><option value="">Choose a dish…</option>${state.dishes.map((d) => `<option value="${d.DishId}">${esc(d.Category)}: ${esc(d.DishName)}</option>`).join('')}</select>
      <button type="button" class="btn sm" id="addDish">Add dish</button>
      <input id="customDish" placeholder="Custom dish name" maxlength="100">
      <button type="button" class="btn sm" id="addCustom">Add custom</button>
    </div>
    <div id="dishList"></div>

    <div class="section-title"><h3>Items needed</h3><button type="button" class="btn sm" id="newItem">New item…</button></div>
    <div id="itemEditor"></div>`;

  await modal({
    title: existing ? `Edit ${rf.RfNumber}` : 'New requisition', body, wide: true, submitLabel: existing ? 'Save changes' : 'Submit requisition',
    onOpen: (form) => {
      const typeSel = form.elements.orderType;
      typeSel.value = rf.OrderType;
      const isPacked = () => typeSel.value === 'PackedMeal';

      const renderDishes = () => {
        const packed = isPacked();
        $('#dishList', form).innerHTML = dishes.length ? `<table class="lines"><thead><tr><th>Dish</th><th>Category</th>${packed ? '<th style="width:110px">Boxes</th>' : ''}<th></th></tr></thead><tbody>${
          dishes.map((d, i) => `<tr><td>${esc(d.dishName)}</td><td class="unit">${esc(d.category)}</td>${packed ? `<td><input type="number" min="1" step="1" value="${d.packs ?? 1}" data-packs="${i}" aria-label="Boxes"></td>` : ''}<td><button type="button" class="btn sm danger" data-rmdish="${i}" aria-label="Remove dish">&times;</button></td></tr>`).join('')
        }</tbody></table>` : '<p class="muted" style="margin:0 0 8px">No dishes added yet.</p>';
        $$('[data-rmdish]', form).forEach((b) => (b.onclick = () => {
          const [gone] = dishes.splice(Number(b.dataset.rmdish), 1);
          editor.removeDish(gone.dishName);   // also removes the items only this dish brought in
          renderDishes(); syncPacked();
        }));
        $$('[data-packs]', form).forEach((inp) => (inp.oninput = () => { dishes[Number(inp.dataset.packs)].packs = Number(inp.value); syncPacked(); }));
      };
      const syncPacked = () => {
        if (!isPacked()) return;
        form.elements.pax.value = dishes.reduce((s, d) => s + (Number(d.packs) > 0 ? Number(d.packs) : 0), 0) || '';
      };
      const applyType = () => {
        const packed = isPacked();
        for (const d of dishes) d.packs = packed ? (d.packs || 1) : null;
        form.elements.pax.readOnly = packed;
        $('[data-paxlabel]', form).textContent = packed ? 'Total boxes (from dishes)' : 'Guests (pax)';
        $('[data-note]', form).textContent = packed
          ? 'Packed meal: 1 main dish per box. Steamed rice and 1 drink (bottled water or iced tea) come with every box. You can split the order across dishes.'
          : "Catering: 5 main dishes of the customer's choice, from any category. Steamed rice, dessert, and drinks are included.";
        renderDishes(); syncPacked();
      };
      const addDish = (dish) => {
        if (dishes.some((d) => d.dishName.toLowerCase() === dish.dishName.toLowerCase())) return toast('That dish is already in the list.', true);
        dishes.push({ ...dish, packs: isPacked() ? 1 : null });
        renderDishes(); syncPacked();
        // Recipe: fill in the items for this dish; the chef only types the quantities.
        const recipe = dish.dishId ? (state.recipes?.[dish.dishId] || []) : [];
        if (recipe.length) {
          const n = editor.addFromDish(dish.dishName, recipe);
          toast(n ? `Added ${n} item${n > 1 ? 's' : ''} for ${dish.dishName}. Type the quantities.` : `${dish.dishName}: its items are already in the list.`);
        } else if (!dish.dishId) {
          toast('Custom dish: add its items below with "+ Add item".');
        }
      };
      typeSel.onchange = applyType;
      $('#addDish', form).onclick = () => {
        const id = Number($('#dishPick', form).value);
        const d = state.dishes.find((x) => x.DishId === id);
        if (d) addDish({ dishId: d.DishId, dishName: d.DishName, category: d.Category });
      };
      $('#addCustom', form).onclick = () => {
        const inp = $('#customDish', form), name = inp.value.trim();
        if (!name) return toast('Type the name of the custom dish.', true);
        addDish({ dishId: null, dishName: name, category: 'Custom' }); inp.value = '';
      };
      $('#customDish', form).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#addCustom', form).click(); } });

      editor = lineEditor($('#itemEditor', form), {
        mode: 'req',
        initial: rf.Items.map((i) => ({ itemId: i.ItemId, quantity: i.Quantity, notes: i.Notes })),
      });
      $('#newItem', form).onclick = async () => { if (await addItemDialog()) editor.refreshItems(); };
      applyType();
    },
    onSubmit: async (form, close) => {
      const packed = form.elements.orderType.value === 'PackedMeal';
      if (!packed && dishes.length !== 5 && dishes.length > 0 &&
          !(await confirmBox(`A catering package normally has 5 main dishes, and this order has ${dishes.length}. Continue?`))) return;
      const payload = {
        ...formData(form),
        dishes: dishes.map((d) => ({ ...d, packs: packed ? d.packs : null })),
        items: editor.get(),
      };
      if (existing) { await PUT('/api/requisitions/' + existing.RfId, payload); toast('Requisition updated and sent back for review.'); }
      else { await POST('/api/requisitions', payload); toast('Requisition submitted.'); }
      close(true); reload();
    },
  });
}
