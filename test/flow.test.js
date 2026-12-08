// End-to-end test of the main flow through the HTTP API. Run with: npm test
process.env.DB_FILE = ':memory:';
const assert = require('assert');
const http = require('http');
const app = require('../server');

const server = http.createServer(app).listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

async function client(username, password) {
  let cookie = '';
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    let data = null; try { data = await res.json(); } catch {}
    return { status: res.status, data };
  };
  if (username) {
    const r = await call('POST', '/api/login', { username, password });
    assert.strictEqual(r.status, 200, `login ${username}`);
  }
  const ok = async (m, u, b) => { const r = await call(m, u, b); assert.ok(r.status < 300, `${m} ${u} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
  return { call, ok };
}
let passed = 0;
const check = (name, fn) => fn().then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.error('FAIL  ' + name + '\n      ' + e.message); process.exitCode = 1; });

(async () => {
  const anon = await client();
  const chef = await client('chef', 'chef123');
  const owner = await client('owner', 'owner123');
  const clerk = await client('clerk', 'clerk123');
  const buyer = await client('purchaser', 'purchaser123');
  const ctx = {};

  await check('rejects anonymous and wrong password', async () => {
    assert.strictEqual((await anon.call('GET', '/api/items')).status, 401);
    assert.strictEqual((await anon.call('POST', '/api/login', { username: 'chef', password: 'nope' })).status, 401);
  });

  await check('role access matches the desktop menu', async () => {
    assert.strictEqual((await chef.call('GET', '/api/inventory/stock')).status, 403);
    assert.strictEqual((await chef.call('GET', '/api/purchasing/suppliers')).status, 403);
    assert.strictEqual((await clerk.call('GET', '/api/requisitions')).status, 403);
    assert.strictEqual((await buyer.call('GET', '/api/deliveries')).status, 200);
    assert.strictEqual((await owner.call('GET', '/api/inventory/stock')).status, 200);
    assert.strictEqual((await owner.call('POST', '/api/requisitions', {})).status, 403, 'only the chef creates');
  });

  await check('seed data loaded', async () => {
    ctx.items = await chef.ok('GET', '/api/items'); ctx.dishes = await chef.ok('GET', '/api/dishes');
    assert.strictEqual(ctx.dishes.length, 20); assert.ok(ctx.items.length >= 90);
    ctx.rice = ctx.items.find((i) => i.ItemName === 'Rice'); ctx.pork = ctx.items.find((i) => i.ItemName === 'Pork');
  });

  await check('requisition validation', async () => {
    const r = await chef.call('POST', '/api/requisitions', { orderType: 'Catering', customerName: 'X', purpose: 'Y', pax: 50, dishes: [], items: [] });
    assert.strictEqual(r.status, 400); assert.match(r.data.error, /main dish/);
  });

  await check('chef creates a catering requisition', async () => {
    const r = await chef.ok('POST', '/api/requisitions', {
      orderType: 'Catering', customerName: 'Acme Corp', purpose: 'Company lunch', pax: 50, venue: 'Cebu City',
      eventDate: '2027-01-15', requiredDate: '2027-01-14',
      dishes: ctx.dishes.slice(0, 5).map((d) => ({ dishId: d.DishId, dishName: d.DishName, category: d.Category })),
      items: [{ itemId: ctx.rice.ItemId, quantity: 10 }, { itemId: ctx.pork.ItemId, quantity: 5, notes: 'sliced' }, { itemId: ctx.rice.ItemId, quantity: 2 }],
    });
    ctx.rf = r.rfId;
    const rf = await chef.ok('GET', '/api/requisitions/' + ctx.rf);
    assert.match(rf.RfNumber, /^RF-\d{4}-00001$/); assert.strictEqual(rf.Status, 'Pending'); assert.strictEqual(rf.Items.length, 3);
  });

  await check('owner must give a budget, then approves; chef cannot approve', async () => {
    assert.strictEqual((await chef.call('POST', `/api/requisitions/${ctx.rf}/approve`, { budget: 5 })).status, 403);
    assert.strictEqual((await owner.call('POST', `/api/requisitions/${ctx.rf}/approve`, {})).status, 400);
    await owner.ok('POST', `/api/requisitions/${ctx.rf}/approve`, { budget: 25000 });
    assert.strictEqual((await owner.call('POST', `/api/requisitions/${ctx.rf}/approve`, { budget: 1 })).status, 400, 'cannot approve twice');
    const rf = await owner.ok('GET', '/api/requisitions/' + ctx.rf);
    assert.strictEqual(rf.Status, 'Approved'); assert.strictEqual(rf.ApprovedBudget, 25000);
  });

  await check('partial reserve creates shortages and sets PendingFulfillment', async () => {
    await clerk.ok('POST', '/api/inventory/receive', { itemId: ctx.rice.ItemId, quantity: 8, remarks: 'delivery' });
    const r = await clerk.ok('POST', `/api/inventory/requests/${ctx.rf}/reserve`);
    assert.strictEqual(r.fullyReserved, false);
    const rice = r.shortages.find((s) => s.itemName === 'Rice'); const pork = r.shortages.find((s) => s.itemName === 'Pork');
    assert.strictEqual(rice.shortBy, 4, 'rice: 12 needed (10+2 merged), 8 on hand'); assert.strictEqual(pork.shortBy, 5);
    assert.strictEqual((await owner.ok('GET', '/api/requisitions/' + ctx.rf)).Status, 'PendingFulfillment');
    const stock = (await clerk.ok('GET', '/api/inventory/stock')).find((s) => s.ItemName === 'Rice');
    assert.deepStrictEqual([stock.OnHand, stock.Reserved, stock.Available], [8, 8, 0]);
    assert.strictEqual((await clerk.call('POST', `/api/inventory/requests/${ctx.rf}/issue`)).status, 400, 'cannot issue while short');
  });

  await check('reserving again does not double-reserve', async () => {
    await clerk.ok('POST', `/api/inventory/requests/${ctx.rf}/reserve`);
    const stock = (await clerk.ok('GET', '/api/inventory/stock')).find((s) => s.ItemName === 'Rice');
    assert.strictEqual(stock.Reserved, 8);
  });

  await check('purchaser turns the shortage into a purchase request', async () => {
    const groups = await buyer.ok('GET', '/api/purchasing/shortages');
    assert.strictEqual(groups.length, 1); assert.strictEqual(groups[0].Items.length, 2);
    const r = await buyer.ok('POST', `/api/purchasing/shortages/${ctx.rf}/purchase-request`);
    assert.strictEqual(r.items, 2);
    const pr = await buyer.ok('GET', '/api/purchasing/requests/' + r.id);
    assert.strictEqual(pr.RequisitionReference, 'RF-' + new Date().getFullYear() + '-00001'); assert.strictEqual(pr.EstimatedBudget, 25000); assert.strictEqual(pr.Items.length, 2);
    assert.strictEqual((await buyer.ok('GET', '/api/purchasing/shortages')).length, 0, 'no longer open');
    assert.ok((await clerk.ok('GET', '/api/inventory/shortages')).every((s) => s.Status === 'Ordered'));
    assert.strictEqual((await buyer.call('POST', `/api/purchasing/shortages/${ctx.rf}/purchase-request`)).status, 400, 'no duplicate PR');
    ctx.pr = r.id;
  });

  await check('receive stock, reserve in full, issue', async () => {
    const rcv = await clerk.ok('POST', '/api/inventory/receive', { itemId: ctx.rice.ItemId, quantity: 4 });
    assert.strictEqual(rcv.waitingForStock, true);
    await clerk.ok('POST', '/api/inventory/receive', { itemId: ctx.pork.ItemId, quantity: 5 });
    const r = await clerk.ok('POST', `/api/inventory/requests/${ctx.rf}/reserve`);
    assert.strictEqual(r.fullyReserved, true);
    assert.strictEqual((await clerk.ok('GET', '/api/inventory/shortages')).length, 0);
    assert.strictEqual((await clerk.ok('GET', '/api/inventory/requests'))[0].StockStatus, 'Reserved');
    await clerk.ok('POST', `/api/inventory/requests/${ctx.rf}/issue`);
    assert.strictEqual((await owner.ok('GET', '/api/requisitions/' + ctx.rf)).Status, 'Fulfilled');
    const stock = await clerk.ok('GET', '/api/inventory/stock');
    assert.strictEqual(stock.find((s) => s.ItemName === 'Rice').OnHand, 0); assert.strictEqual(stock.find((s) => s.ItemName === 'Pork').OnHand, 0);
    const mv = await clerk.ok('GET', '/api/inventory/movements');
    assert.ok(mv.some((m) => m.MovementType === 'Issue' && m.Quantity === -12 && m.RfNumber));
  });

  await check('adjust needs a reason and cannot go below reserved', async () => {
    assert.strictEqual((await clerk.call('POST', '/api/inventory/adjust', { itemId: ctx.rice.ItemId, newOnHand: 5 })).status, 400);
    await clerk.ok('POST', '/api/inventory/adjust', { itemId: ctx.rice.ItemId, newOnHand: 5, remarks: 'recount' });
    await clerk.ok('POST', '/api/inventory/reorder-level', { itemId: ctx.rice.ItemId, level: 10 });
    const rice = (await clerk.ok('GET', '/api/inventory/stock')).find((s) => s.ItemName === 'Rice');
    assert.deepStrictEqual([rice.OnHand, rice.ReorderLevel], [5, 10]);
  });

  await check('return / edit / cancel flow', async () => {
    const mk = () => chef.ok('POST', '/api/requisitions', { orderType: 'PackedMeal', customerName: 'Bob', purpose: 'Boxes', pax: 1,
      dishes: [{ dishId: ctx.dishes[0].DishId, dishName: ctx.dishes[0].DishName, packs: 20 }, { dishName: 'Custom adobo', category: 'Custom', packs: 10 }],
      items: [{ itemId: ctx.rice.ItemId, quantity: 3 }] }).then((r) => r.rfId);
    const id = await mk();
    assert.strictEqual((await chef.ok('GET', '/api/requisitions/' + id)).Pax, 30, 'packed meal pax = total boxes');
    assert.strictEqual((await owner.call('POST', `/api/requisitions/${id}/return`, {})).status, 400, 'reason required');
    await owner.ok('POST', `/api/requisitions/${id}/return`, { reason: 'Add vegetables' });
    let rf = await chef.ok('GET', '/api/requisitions/' + id);
    assert.strictEqual(rf.Status, 'Returned'); assert.strictEqual(rf.Remarks, 'Add vegetables');
    await chef.ok('PUT', '/api/requisitions/' + id, { orderType: 'PackedMeal', customerName: 'Bob', purpose: 'Boxes', dishes: [{ dishName: 'Only dish', packs: 7 }], items: [{ itemId: ctx.rice.ItemId, quantity: 1 }] });
    rf = await chef.ok('GET', '/api/requisitions/' + id);
    assert.strictEqual(rf.Status, 'Pending'); assert.strictEqual(rf.Pax, 7); assert.strictEqual(rf.Dishes.length, 1);
    await chef.ok('POST', `/api/requisitions/${id}/cancel`, { reason: 'customer cancelled' });
    assert.strictEqual((await chef.call('PUT', '/api/requisitions/' + id, {})).status, 400);
    assert.strictEqual((await chef.ok('GET', '/api/requisitions?status=Cancelled')).length, 1);
  });

  await check('purchasing: supplier, quotation, purchase order, history', async () => {
    const sid = (await buyer.ok('POST', '/api/purchasing/suppliers', { supplierName: 'Cebu Fresh Meats', contactNumber: '0917' })).id;
    assert.strictEqual((await buyer.call('POST', '/api/purchasing/suppliers', { supplierName: '  ' })).status, 400);
    await buyer.ok('PUT', '/api/purchasing/suppliers/' + sid, { supplierName: 'Cebu Fresh Meats Inc', contactPerson: 'Ana' });
    const q = await buyer.ok('POST', '/api/purchasing/quotations', { supplierId: sid, items: [{ itemId: ctx.pork.ItemId, quantity: 10, unitPrice: 320.5 }] });
    assert.match(q.number, /^QT-/);
    const qd = await buyer.ok('GET', '/api/purchasing/quotations/' + q.id); assert.strictEqual(qd.Items[0].Subtotal, 3205);
    const po = await buyer.ok('POST', '/api/purchasing/orders', { supplierId: sid, quotationId: q.id, items: [{ itemId: ctx.pork.ItemId, quantity: 10, unitPrice: 320.5 }, { itemId: ctx.rice.ItemId, quantity: 4, unitPrice: 55 }] });
    const pod = await buyer.ok('GET', '/api/purchasing/orders/' + po.id); assert.strictEqual(pod.TotalAmount, 3425);
    assert.strictEqual((await buyer.ok('GET', '/api/purchasing/quotations/' + q.id)).Status, 'Accepted');
    await buyer.ok('POST', `/api/purchasing/orders/${po.id}/status`, { status: 'Ordered' });
    assert.strictEqual((await buyer.call('POST', `/api/purchasing/orders/${po.id}/status`, { status: 'Bogus' })).status, 400);
    assert.strictEqual((await buyer.ok('GET', '/api/purchasing/history')).length, 2);
    await buyer.ok('POST', `/api/purchasing/suppliers/${sid}/status`, { status: 'Inactive' });
    assert.strictEqual((await buyer.ok('GET', '/api/purchasing/suppliers?q=cebu'))[0].Status, 'Inactive');
  });

  await check('purchase request items and delete', async () => {
    await buyer.ok('POST', `/api/purchasing/requests/${ctx.pr}/items`, { itemName: 'Extra', quantity: 2, unit: 'kg', estimatedUnitPrice: 10 });
    let pr = await buyer.ok('GET', '/api/purchasing/requests/' + ctx.pr);
    assert.strictEqual(pr.Items.length, 3); assert.strictEqual(pr.Items[2].EstimatedSubtotal, 20);
    await buyer.ok('DELETE', `/api/purchasing/requests/${ctx.pr}/items/${pr.Items[2].RequestItemID}`);
    await buyer.ok('POST', `/api/purchasing/requests/${ctx.pr}/status`, { status: 'Approved' });
    await buyer.ok('DELETE', '/api/purchasing/requests/' + ctx.pr);
    assert.strictEqual((await buyer.call('GET', '/api/purchasing/requests/' + ctx.pr)).status, 404);
  });

  await check('delivery: schedule, status flow, history, locks', async () => {
    const avail = await owner.ok('GET', '/api/deliveries/approved-requests');
    assert.ok(avail.some((r) => r.RfId === ctx.rf), 'fulfilled RF can still be scheduled');
    const people = await owner.ok('GET', '/api/deliveries/personnel');
    const when = new Date(Date.now() + 86400000).toISOString().slice(0, 16);
    assert.strictEqual((await owner.call('POST', '/api/deliveries', { rfId: ctx.rf, assignedUserId: people[0].UserId, scheduledDate: when })).status, 400, 'address required');
    assert.strictEqual((await owner.call('POST', '/api/deliveries', { rfId: ctx.rf, assignedUserId: people[0].UserId, scheduledDate: '2020-01-01T10:00', deliveryAddress: 'x' })).status, 400, 'not in the past');
    const d = await owner.ok('POST', '/api/deliveries', { rfId: ctx.rf, assignedUserId: people[0].UserId, vehicle: 'Van', scheduledDate: when, deliveryAddress: 'Cebu City' });
    assert.match(d.number, /^DLV-[0-9A-F]{8}$/);
    assert.strictEqual((await owner.call('POST', '/api/deliveries', { rfId: ctx.rf, assignedUserId: people[0].UserId, scheduledDate: when, deliveryAddress: 'x' })).status, 400, 'one active delivery per RF');
    await clerk.ok('POST', `/api/deliveries/${d.id}/status`, { status: 'Preparing' });
    await clerk.ok('POST', `/api/deliveries/${d.id}/status`, { status: 'Out for Delivery', remarks: 'left 9am' });
    await clerk.ok('POST', `/api/deliveries/${d.id}/status`, { status: 'Delivered' });
    const dd = await clerk.ok('GET', '/api/deliveries/' + d.id);
    assert.strictEqual(dd.Status, 'Delivered'); assert.ok(dd.ActualDeliveryDate);
    assert.strictEqual((await clerk.ok('GET', `/api/deliveries/${d.id}/history`)).length, 4);
    assert.strictEqual((await clerk.call('POST', `/api/deliveries/${d.id}/status`, { status: 'Cancelled' })).status, 400, 'delivered is final');
    assert.strictEqual((await clerk.call('PUT', '/api/deliveries/' + d.id, { assignedUserId: people[0].UserId, scheduledDate: when, deliveryAddress: 'y' })).status, 400);
    assert.strictEqual((await owner.ok('GET', '/api/deliveries?q=acme')).length, 1);
  });

  await check('recipes: every dish lists its items, and a recipe-based requisition works', async () => {
    assert.strictEqual((await anon.call('GET', '/api/recipes')).status, 401);
    const rec = await chef.ok('GET', '/api/recipes');
    const itemIds = new Set((await chef.ok('GET', '/api/items')).map((i) => i.ItemId));
    for (const d of ctx.dishes) {
      const list = rec[d.DishId];
      assert.ok(list && list.length >= 5, `${d.DishName} has no recipe`);
      assert.strictEqual(new Set(list.map((x) => x.ItemId)).size, list.length, `${d.DishName} repeats an item`);
      for (const x of list) assert.ok(itemIds.has(x.ItemId), `${d.DishName}: unknown item ${x.ItemName}`);
    }
    const humba = ctx.dishes.find((d) => d.DishName === 'Pork Humba');
    const names = rec[humba.DishId].map((x) => x.ItemName);
    for (const n of ['Pork belly (liempo)', 'Soy sauce', 'Vinegar', 'Bay leaves', 'Fermented black beans (tausi)']) assert.ok(names.includes(n), 'Pork Humba is missing ' + n);
    // the chef submits a requisition built from the recipe, typing only the quantities
    const items = rec[humba.DishId].map((x) => ({ itemId: x.ItemId, quantity: 2, notes: 'For Pork Humba' }));
    const made = await chef.ok('POST', '/api/requisitions', {
      orderType: 'Catering', customerName: 'Recipe test', purpose: 'Recipe test', pax: 20,
      dishes: [{ dishId: humba.DishId, dishName: humba.DishName, category: humba.Category }], items });
    const rf = await chef.ok('GET', '/api/requisitions/' + made.rfId);
    assert.strictEqual(rf.Items.length, items.length);
    await chef.ok('POST', `/api/requisitions/${made.rfId}/cancel`, { reason: 'recipe test' });
  });

  await check('logout ends the session', async () => {
    await chef.ok('POST', '/api/logout');
    assert.strictEqual((await chef.call('GET', '/api/me')).status, 401);
  });

  server.close();
  console.log(`\n${passed} checks passed${process.exitCode ? ', some FAILED' : ''}`);
})();
