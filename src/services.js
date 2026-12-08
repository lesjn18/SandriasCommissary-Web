// Business logic. Port of the stored procedures and the C# services of the desktop app.
const { db } = require('./db');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => new HttpError(400, msg);
const notFound = (msg) => new HttpError(404, msg);

// ---------- helpers ----------
const pad = (n, w = 2) => String(n).padStart(w, '0');
const nowStr = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const stamp = (d = new Date()) =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
const round2 = (x) => Math.round((Number(x) + Number.EPSILON) * 100) / 100;

const str = (v, max) => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (s === '') return null;
  return max ? s.slice(0, max) : s;
};
const reqStr = (v, label, max) => {
  const s = str(v, max);
  if (!s) throw bad(`${label} is required.`);
  return s;
};
const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
const dateOnly = (v) => {
  const s = str(v);
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) throw bad('Invalid date.');
  return s.slice(0, 10);
};

// ---------- catalogs ----------
const catalog = {
  items: () => db.prepare('SELECT ItemId, ItemName, Unit FROM Items ORDER BY ItemName COLLATE NOCASE').all(),
  addItem(name, unit) {
    const n = reqStr(name, 'Item name', 100);
    const u = reqStr(unit, 'Unit', 20);
    const existing = db.prepare('SELECT ItemId, ItemName, Unit FROM Items WHERE ItemName = ? COLLATE NOCASE').get(n);
    if (existing) return existing;
    const r = db.prepare('INSERT INTO Items (ItemName, Unit) VALUES (?,?)').run(n, u);
    return { ItemId: Number(r.lastInsertRowid), ItemName: n, Unit: u };
  },
  dishes: () => db.prepare('SELECT DishId, DishName, Category FROM Dishes ORDER BY Category, DishName').all(),
  // { "<DishId>": [{ ItemId, ItemName, Unit }, ...] }: the items a dish normally needs (sample recipes).
  recipes() {
    const rows = db.prepare(`SELECT r.DishId, i.ItemId, i.ItemName, i.Unit
                             FROM Recipes r JOIN Items i ON i.ItemId = r.ItemId
                             ORDER BY r.DishId, i.ItemName COLLATE NOCASE`).all();
    const out = {};
    for (const r of rows) (out[r.DishId] ||= []).push({ ItemId: r.ItemId, ItemName: r.ItemName, Unit: r.Unit });
    return out;
  },
};

// ---------- requisition ----------
const RF_STATUSES = ['Pending', 'Approved', 'Returned', 'Cancelled', 'PendingFulfillment', 'Fulfilled'];

function loadRf(rfId) {
  const rf = db.prepare('SELECT * FROM RF WHERE RfId = ?').get(rfId);
  if (!rf) return null;
  rf.Dishes = db.prepare('SELECT * FROM RFDish WHERE RfId = ? ORDER BY RfDishId').all(rfId);
  rf.Items = db.prepare('SELECT * FROM RFItem WHERE RfId = ? ORDER BY RfItemId').all(rfId);
  return rf;
}

function cleanRfInput(b) {
  const orderType = b.orderType;
  if (!['PackedMeal', 'Catering'].includes(orderType)) throw bad('Invalid order type.');
  const packed = orderType === 'PackedMeal';
  const customer = reqStr(b.customerName, 'Customer name', 100);
  const purpose = reqStr(b.purpose, 'Purpose', 200);

  const dishes = [];
  const seen = new Set();
  for (const d of Array.isArray(b.dishes) ? b.dishes : []) {
    const name = reqStr(d.dishName, 'Dish name', 100);
    if (seen.has(name.toLowerCase())) throw bad(`"${name}" is already in the dish list.`);
    seen.add(name.toLowerCase());
    let packs = null;
    if (packed) {
      packs = Number(d.packs);
      if (!Number.isInteger(packs) || packs <= 0) throw bad('Enter the number of boxes (more than zero) for every dish.');
    }
    dishes.push({ dishId: d.dishId ? Number(d.dishId) : null, dishName: name, category: str(d.category, 30), packs });
  }
  if (dishes.length === 0) throw bad('Add at least one main dish.');

  let pax = num(b.pax);
  if (packed) pax = dishes.reduce((s, d) => s + d.packs, 0);
  else if (!Number.isInteger(pax) || pax <= 0) throw bad('Enter the number of guests (pax).');

  const items = [];
  for (const it of Array.isArray(b.items) ? b.items : []) {
    const item = db.prepare('SELECT ItemId, ItemName, Unit FROM Items WHERE ItemId = ?').get(Number(it.itemId));
    if (!item) throw bad('Choose an item on every row.');
    const qty = round2(it.quantity);
    if (!(qty > 0)) throw bad('Enter a quantity greater than zero on every row.');
    items.push({ ...item, quantity: qty, notes: str(it.notes, 200) });
  }
  if (items.length === 0) throw bad('Add at least one item.');

  return {
    orderType, customer, purpose, pax, dishes, items,
    eventDate: dateOnly(b.eventDate), venue: str(b.venue, 150), requiredDate: dateOnly(b.requiredDate),
  };
}

function writeRfLines(rfId, c) {
  const insDish = db.prepare('INSERT INTO RFDish (RfId, DishId, DishName, Category, Packs) VALUES (?,?,?,?,?)');
  const insItem = db.prepare('INSERT INTO RFItem (RfId, ItemId, ItemName, Unit, Quantity, Notes) VALUES (?,?,?,?,?,?)');
  for (const d of c.dishes) insDish.run(rfId, d.dishId, d.dishName, d.category, d.packs);
  for (const i of c.items) insItem.run(rfId, i.ItemId, i.ItemName, i.Unit, i.quantity, i.notes);
}

const requisition = {
  list(status) {
    if (status && !RF_STATUSES.includes(status)) throw bad('Invalid status.');
    return db.prepare('SELECT * FROM RF WHERE (? IS NULL OR Status = ?) ORDER BY RfId DESC').all(status || null, status || null);
  },
  get: (id) => loadRf(id),

  create(user, body) {
    const c = cleanRfInput(body);
    return db.transaction(() => {
      const tmp = 'TMP-' + Math.random().toString(36).slice(2, 12);
      const r = db.prepare(`INSERT INTO RF (RfNumber, Requester, OrderType, CustomerName, EventDate, Venue, Pax, Purpose, RequiredDate)
                            VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(tmp, user.FullName, c.orderType, c.customer, c.eventDate, c.venue, c.pax, c.purpose, c.requiredDate);
      const rfId = Number(r.lastInsertRowid);
      db.prepare('UPDATE RF SET RfNumber = ? WHERE RfId = ?')
        .run(`RF-${new Date().getFullYear()}-${String(rfId).padStart(5, '0')}`, rfId);
      writeRfLines(rfId, c);
      return rfId;
    })();
  },

  update(rfId, body) {
    const c = cleanRfInput(body);
    db.transaction(() => {
      const r = db.prepare(`UPDATE RF SET OrderType=?, CustomerName=?, EventDate=?, Venue=?, Pax=?, Purpose=?, RequiredDate=?,
                              Status='Pending', Remarks=NULL
                            WHERE RfId=? AND Status IN ('Pending','Returned')`)
        .run(c.orderType, c.customer, c.eventDate, c.venue, c.pax, c.purpose, c.requiredDate, rfId);
      if (r.changes === 0) throw bad('Only a pending or returned requisition can be edited.');
      db.prepare('DELETE FROM RFItem WHERE RfId = ?').run(rfId);
      db.prepare('DELETE FROM RFDish WHERE RfId = ?').run(rfId);
      writeRfLines(rfId, c);
    })();
  },

  approve(rfId, user, budget) {
    const b = round2(budget);
    if (!(b > 0)) throw bad('Enter the approved budget before approving.');
    const r = db.prepare(`UPDATE RF SET Status='Approved', ApprovedBy=?, ApprovedDate=?, ApprovedBudget=?
                          WHERE RfId=? AND Status='Pending'`).run(user.FullName, nowStr(), b, rfId);
    if (r.changes === 0) throw bad('Only a pending requisition can be approved.');
  },

  returnRf(rfId, reason) {
    const why = reqStr(reason, 'A reason', 300);
    const r = db.prepare("UPDATE RF SET Status='Returned', Remarks=? WHERE RfId=? AND Status='Pending'").run(why, rfId);
    if (r.changes === 0) throw bad('Only a pending requisition can be returned.');
  },

  cancel(rfId, reason) {
    const why = reqStr(reason, 'A reason', 300);
    const r = db.prepare("UPDATE RF SET Status='Cancelled', Remarks=? WHERE RfId=? AND Status IN ('Pending','Returned')").run(why, rfId);
    if (r.changes === 0) throw bad('Only a pending or returned requisition can be cancelled.');
  },

  setStatus(rfId, status) {
    if (!RF_STATUSES.includes(status)) throw bad('Invalid status.');
    const r = db.prepare('UPDATE RF SET Status = ? WHERE RfId = ?').run(status, rfId);
    if (r.changes === 0) throw notFound('Requisition not found.');
  },
};

// ---------- inventory ----------
const inventory = {
  stock() {
    return db.prepare(`
      SELECT i.ItemId, i.ItemName, i.Unit,
             IFNULL(s.OnHand, 0) AS OnHand,
             IFNULL(r.Reserved, 0) AS Reserved,
             IFNULL(s.OnHand, 0) - IFNULL(r.Reserved, 0) AS Available,
             IFNULL(s.ReorderLevel, 0) AS ReorderLevel
      FROM Items i
      LEFT JOIN InventoryStock s ON s.ItemId = i.ItemId
      LEFT JOIN (SELECT ItemId, SUM(Quantity) AS Reserved FROM StockReservations WHERE Status = 'Reserved' GROUP BY ItemId) r
             ON r.ItemId = i.ItemId
      ORDER BY i.ItemName COLLATE NOCASE`).all()
      .map((r) => ({ ...r, OnHand: round2(r.OnHand), Reserved: round2(r.Reserved), Available: round2(r.Available) }));
  },

  movements() {
    return db.prepare(`
      SELECT m.MovementDate, i.ItemName, m.MovementType, m.Quantity, i.Unit, f.RfNumber, m.Remarks, m.PerformedBy
      FROM StockMovements m
      JOIN Items i ON i.ItemId = m.ItemId
      LEFT JOIN RF f ON f.RfId = m.RfId
      ORDER BY m.MovementId DESC LIMIT 200`).all();
  },

  shortages() {
    return db.prepare(`
      SELECT sh.RfId, f.RfNumber, f.CustomerName, sh.ItemId, i.ItemName, i.Unit, sh.ShortQuantity, sh.Status, sh.CreatedDate
      FROM StockShortages sh
      JOIN Items i ON i.ItemId = sh.ItemId
      JOIN RF f ON f.RfId = sh.RfId
      WHERE sh.Status IN ('Open','Ordered')
      ORDER BY sh.CreatedDate DESC, f.RfNumber, i.ItemName`).all();
  },

  openShortages() {
    return db.prepare(`
      SELECT sh.RfId, f.RfNumber, f.CustomerName, f.Requester, f.RequiredDate, f.ApprovedBudget,
             sh.ItemId, i.ItemName, i.Unit, sh.ShortQuantity, sh.CreatedDate
      FROM StockShortages sh
      JOIN Items i ON i.ItemId = sh.ItemId
      JOIN RF f ON f.RfId = sh.RfId
      WHERE sh.Status = 'Open'
      ORDER BY f.RfNumber, i.ItemName`).all();
  },

  rfStockStatus(rfId) {
    const has = (sql) => !!db.prepare(sql).get(rfId);
    if (has("SELECT 1 FROM StockShortages WHERE RfId = ? AND Status IN ('Open','Ordered')")) return 'Short';
    if (has("SELECT 1 FROM StockReservations WHERE RfId = ? AND Status = 'Reserved'")) return 'Reserved';
    if (has("SELECT 1 FROM StockReservations WHERE RfId = ? AND Status = 'Issued'")) return 'Issued';
    return 'None';
  },

  requests() {
    const label = { Short: 'Partly reserved - waiting for stock', Reserved: 'Fully reserved', Issued: 'Issued', None: 'Not reserved' };
    return db.prepare("SELECT * FROM RF WHERE Status IN ('Approved','PendingFulfillment') ORDER BY RfId DESC").all()
      .map((r) => {
        const s = inventory.rfStockStatus(r.RfId);
        return {
          RfId: r.RfId, RfNumber: r.RfNumber, CustomerName: r.CustomerName, RequiredDate: r.RequiredDate,
          Status: r.Status, StockStatus: s, StockLabel: label[s],
        };
      });
  },

  receive(itemId, quantity, user, remarks) {
    const q = round2(quantity);
    if (!(q > 0)) throw bad('Quantity received must be greater than zero.');
    if (!db.prepare('SELECT 1 FROM Items WHERE ItemId = ?').get(itemId)) throw notFound('Item not found.');
    db.transaction(() => {
      const r = db.prepare('UPDATE InventoryStock SET OnHand = OnHand + ? WHERE ItemId = ?').run(q, itemId);
      if (r.changes === 0) db.prepare('INSERT INTO InventoryStock (ItemId, OnHand) VALUES (?,?)').run(itemId, q);
      db.prepare("INSERT INTO StockMovements (ItemId, MovementType, Quantity, Remarks, PerformedBy) VALUES (?, 'Receive', ?, ?, ?)")
        .run(itemId, q, str(remarks, 200), user.FullName);
    })();
    return { waitingForStock: inventory.shortages().length > 0 };
  },

  adjust(itemId, newOnHand, user, remarks) {
    const why = str(remarks, 200);
    if (!why) throw bad('A reason is required for an adjustment.');
    const n = round2(newOnHand);
    if (!(n >= 0)) throw bad('The new count cannot be negative.');
    if (!db.prepare('SELECT 1 FROM Items WHERE ItemId = ?').get(itemId)) throw notFound('Item not found.');
    db.transaction(() => {
      const old = db.prepare('SELECT OnHand FROM InventoryStock WHERE ItemId = ?').get(itemId);
      const reserved = db.prepare("SELECT IFNULL(SUM(Quantity),0) q FROM StockReservations WHERE ItemId = ? AND Status = 'Reserved'").get(itemId).q;
      if (n < reserved) throw bad('The new count is lower than the reserved quantity.');
      if (!old) db.prepare('INSERT INTO InventoryStock (ItemId, OnHand) VALUES (?,?)').run(itemId, n);
      else db.prepare('UPDATE InventoryStock SET OnHand = ? WHERE ItemId = ?').run(n, itemId);
      db.prepare("INSERT INTO StockMovements (ItemId, MovementType, Quantity, Remarks, PerformedBy) VALUES (?, 'Adjust', ?, ?, ?)")
        .run(itemId, round2(n - (old ? old.OnHand : 0)), why, user.FullName);
    })();
  },

  setReorderLevel(itemId, level) {
    const l = round2(level);
    if (!(l >= 0)) throw bad('The reorder level cannot be negative.');
    if (!db.prepare('SELECT 1 FROM Items WHERE ItemId = ?').get(itemId)) throw notFound('Item not found.');
    const r = db.prepare('UPDATE InventoryStock SET ReorderLevel = ? WHERE ItemId = ?').run(l, itemId);
    if (r.changes === 0) db.prepare('INSERT INTO InventoryStock (ItemId, ReorderLevel) VALUES (?,?)').run(itemId, l);
  },

  // Reserves what is on hand for every item, records any shortage, and sets the RF status.
  reserve(rfId) {
    const rf = loadRf(rfId);
    if (!rf) throw notFound('Requisition not found.');
    if (!['Approved', 'PendingFulfillment'].includes(rf.Status))
      throw bad('Only an approved requisition can have its stock reserved.');

    // The same item can appear on two lines, so add the lines up first.
    const totals = new Map();
    for (const it of rf.Items) {
      const t = totals.get(it.ItemId) || { itemId: it.ItemId, name: it.ItemName, unit: it.Unit, qty: 0 };
      t.qty = round2(t.qty + it.Quantity);
      totals.set(it.ItemId, t);
    }

    const shortages = [];
    db.transaction(() => {
      for (const t of [...totals.values()].sort((a, b) => a.itemId - b.itemId)) {
        const onHand = db.prepare('SELECT OnHand FROM InventoryStock WHERE ItemId = ?').get(t.itemId)?.OnHand ?? 0;
        const reservedAll = db.prepare("SELECT IFNULL(SUM(Quantity),0) q FROM StockReservations WHERE ItemId = ? AND Status = 'Reserved'").get(t.itemId).q;
        const mine = db.prepare("SELECT IFNULL(SUM(Quantity),0) q FROM StockReservations WHERE RfId = ? AND ItemId = ? AND Status = 'Reserved'").get(rfId, t.itemId).q;

        const need = Math.max(0, round2(t.qty - mine));
        const free = Math.max(0, round2(onHand - reservedAll));
        const take = Math.min(free, need);

        if (take > 0) {
          const u = db.prepare("UPDATE StockReservations SET Quantity = Quantity + ? WHERE RfId = ? AND ItemId = ? AND Status = 'Reserved'").run(take, rfId, t.itemId);
          if (u.changes === 0) db.prepare('INSERT INTO StockReservations (RfId, ItemId, Quantity) VALUES (?,?,?)').run(rfId, t.itemId, take);
        }

        const short = round2(need - take);
        if (short > 0) {
          // An "Ordered" shortage stays Ordered while the amount is unchanged.
          const u = db.prepare(`UPDATE StockShortages
                                SET Status = CASE WHEN Status = 'Ordered' AND ShortQuantity = ? THEN 'Ordered' ELSE 'Open' END,
                                    ShortQuantity = ?
                                WHERE RfId = ? AND ItemId = ?`).run(short, short, rfId, t.itemId);
          if (u.changes === 0) db.prepare('INSERT INTO StockShortages (RfId, ItemId, ShortQuantity) VALUES (?,?,?)').run(rfId, t.itemId, short);
          shortages.push({ itemId: t.itemId, itemName: t.name, unit: t.unit, shortBy: short });
        } else {
          db.prepare("UPDATE StockShortages SET ShortQuantity = 0, Status = 'Covered' WHERE RfId = ? AND ItemId = ?").run(rfId, t.itemId);
        }
      }
      requisition.setStatus(rfId, shortages.length ? 'PendingFulfillment' : 'Approved');
    })();
    return { fullyReserved: shortages.length === 0, shortages };
  },

  issue(rfId, user) {
    const rf = db.prepare('SELECT Status FROM RF WHERE RfId = ?').get(rfId);
    if (!rf) throw notFound('Requisition not found.');
    if (inventory.rfStockStatus(rfId) !== 'Reserved')
      throw bad('Reserve the stock first. A requisition that is short can only be issued after the missing items are received and reserved.');
    db.transaction(() => {
      const rows = db.prepare("SELECT ItemId, Quantity FROM StockReservations WHERE RfId = ? AND Status = 'Reserved'").all(rfId);
      if (rows.length === 0) throw bad('There is no reserved stock for this requisition.');
      for (const r of rows) {
        db.prepare('UPDATE InventoryStock SET OnHand = OnHand - ? WHERE ItemId = ?').run(r.Quantity, r.ItemId);
        db.prepare("INSERT INTO StockMovements (ItemId, MovementType, Quantity, RfId, PerformedBy) VALUES (?, 'Issue', ?, ?, ?)")
          .run(r.ItemId, -r.Quantity, rfId, user.FullName);
      }
      db.prepare("UPDATE StockReservations SET Status = 'Issued' WHERE RfId = ? AND Status = 'Reserved'").run(rfId);
      requisition.setStatus(rfId, 'Fulfilled');
    })();
  },
};

// ---------- purchasing ----------
const PR_STATUSES = ['Pending', 'Approved', 'Rejected', 'Ordered', 'Cancelled'];
const QUOTATION_STATUSES = ['Pending', 'Accepted', 'Rejected', 'Expired'];
const PO_STATUSES = ['Pending', 'Ordered', 'Received', 'Cancelled'];

function uniqueNumber(prefix, table, column) {
  let n = prefix + stamp();
  let i = 1;
  while (db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ?`).get(n)) n = `${prefix}${stamp()}-${++i}`;
  return n;
}

function cleanLine(l, { priceRequired }) {
  const item = db.prepare('SELECT ItemId FROM Items WHERE ItemId = ?').get(Number(l.itemId));
  if (!item) throw bad('Choose an item on every row.');
  const quantity = round2(l.quantity);
  if (!(quantity > 0)) throw bad('Enter a quantity greater than zero on every row.');
  const unitPrice = round2(l.unitPrice ?? 0);
  if (priceRequired && !(unitPrice >= 0)) throw bad('Enter a valid unit price on every row.');
  return { itemId: item.ItemId, quantity, unitPrice, remarks: str(l.remarks, 300) };
}

const purchasing = {
  // ----- suppliers -----
  suppliers(search) {
    const rows = db.prepare('SELECT * FROM Suppliers ORDER BY SupplierName COLLATE NOCASE').all();
    const k = (search || '').toLowerCase();
    return k
      ? rows.filter((s) => [s.SupplierName, s.ContactPerson, s.ContactNumber, s.Email, s.Address, s.Status].some((v) => (v || '').toLowerCase().includes(k)))
      : rows;
  },
  addSupplier(b) {
    const r = db.prepare('INSERT INTO Suppliers (SupplierName, ContactPerson, ContactNumber, Email, Address) VALUES (?,?,?,?,?)')
      .run(reqStr(b.supplierName, 'Supplier name', 150), str(b.contactPerson, 100), str(b.contactNumber, 30), str(b.email, 100), str(b.address, 250));
    return Number(r.lastInsertRowid);
  },
  updateSupplier(id, b) {
    const r = db.prepare('UPDATE Suppliers SET SupplierName=?, ContactPerson=?, ContactNumber=?, Email=?, Address=? WHERE SupplierID=?')
      .run(reqStr(b.supplierName, 'Supplier name', 150), str(b.contactPerson, 100), str(b.contactNumber, 30), str(b.email, 100), str(b.address, 250), id);
    if (r.changes === 0) throw notFound('Supplier not found.');
  },
  setSupplierStatus(id, status) {
    if (!['Active', 'Inactive'].includes(status)) throw bad('Invalid status.');
    const r = db.prepare('UPDATE Suppliers SET Status = ? WHERE SupplierID = ?').run(status, id);
    if (r.changes === 0) throw notFound('Supplier not found.');
  },

  // ----- purchase requests -----
  purchaseRequests(search) {
    const rows = db.prepare('SELECT * FROM PurchaseRequests ORDER BY PurchaseRequestID DESC').all();
    const k = (search || '').toLowerCase();
    return k
      ? rows.filter((r) => [r.PRNumber, r.RequestedBy, r.RequisitionReference, r.RequestStatus].some((v) => (v || '').toLowerCase().includes(k)))
      : rows;
  },
  purchaseRequest(id) {
    const pr = db.prepare('SELECT * FROM PurchaseRequests WHERE PurchaseRequestID = ?').get(id);
    if (!pr) return null;
    pr.Items = db.prepare('SELECT * FROM PurchaseRequestItems WHERE PurchaseRequestID = ? ORDER BY RequestItemID').all(id);
    return pr;
  },
  addPurchaseRequest(b) {
    const budget = num(b.estimatedBudget);
    if (budget !== null && !(budget >= 0)) throw bad('Please enter a valid estimated budget.');
    const prNumber = uniqueNumber('PR-', 'PurchaseRequests', 'PRNumber');
    const r = db.prepare(`INSERT INTO PurchaseRequests (PRNumber, RequisitionReference, RFId, RequestedBy, RequestDate, RequiredDate, Purpose, EstimatedBudget)
                          VALUES (?,?,?,?,?,?,?,?)`)
      .run(prNumber, str(b.requisitionReference, 100), b.rfId || null, reqStr(b.requestedBy, 'Requested by', 200),
        nowStr(), dateOnly(b.requiredDate), str(b.purpose, 500), budget === null ? null : round2(budget));
    return { id: Number(r.lastInsertRowid), prNumber };
  },
  updatePurchaseRequest(id, b) {
    const budget = num(b.estimatedBudget);
    if (budget !== null && !(budget >= 0)) throw bad('Please enter a valid estimated budget.');
    const r = db.prepare(`UPDATE PurchaseRequests SET RequisitionReference=?, RequestedBy=?, RequiredDate=?, Purpose=?, EstimatedBudget=?
                          WHERE PurchaseRequestID=?`)
      .run(str(b.requisitionReference, 100), reqStr(b.requestedBy, 'Requested by', 200), dateOnly(b.requiredDate), str(b.purpose, 500),
        budget === null ? null : round2(budget), id);
    if (r.changes === 0) throw notFound('Purchase request not found.');
  },
  setPurchaseRequestStatus(id, status) {
    if (!PR_STATUSES.includes(status)) throw bad('Invalid status.');
    const r = db.prepare('UPDATE PurchaseRequests SET RequestStatus = ? WHERE PurchaseRequestID = ?').run(status, id);
    if (r.changes === 0) throw notFound('Purchase request not found.');
  },
  deletePurchaseRequest(id) {
    db.transaction(() => {
      db.prepare('DELETE FROM PurchaseRequestItems WHERE PurchaseRequestID = ?').run(id);
      const r = db.prepare('DELETE FROM PurchaseRequests WHERE PurchaseRequestID = ?').run(id);
      if (r.changes === 0) throw notFound('Purchase request not found.');
    })();
  },
  addPurchaseRequestItem(prId, b) {
    if (!db.prepare('SELECT 1 FROM PurchaseRequests WHERE PurchaseRequestID = ?').get(prId)) throw notFound('Purchase request does not exist.');
    const qty = round2(b.quantity);
    if (!(qty > 0)) throw bad('Quantity must be greater than zero.');
    const price = num(b.estimatedUnitPrice);
    db.prepare(`INSERT INTO PurchaseRequestItems (PurchaseRequestID, ItemCode, ItemName, Quantity, Unit, EstimatedUnitPrice, EstimatedSubtotal, Remarks)
                VALUES (?,?,?,?,?,?,?,?)`)
      .run(prId, str(b.itemCode, 100), reqStr(b.itemName, 'Item name', 300), qty, reqStr(b.unit, 'Unit', 60),
        price === null ? null : round2(price), price === null ? null : round2(qty * price), str(b.remarks, 500));
  },
  deletePurchaseRequestItem(prId, itemId) {
    const r = db.prepare('DELETE FROM PurchaseRequestItems WHERE RequestItemID = ? AND PurchaseRequestID = ?').run(itemId, prId);
    if (r.changes === 0) throw notFound('Purchase request item not found.');
  },

  // Shortages grouped by requisition, ready to be turned into a purchase request.
  shortageGroups() {
    const groups = new Map();
    for (const s of inventory.openShortages()) {
      if (!groups.has(s.RfId)) {
        groups.set(s.RfId, { RfId: s.RfId, RfNumber: s.RfNumber, CustomerName: s.CustomerName, Requester: s.Requester,
          RequiredDate: s.RequiredDate, ApprovedBudget: s.ApprovedBudget, Items: [] });
      }
      groups.get(s.RfId).Items.push({ ItemName: s.ItemName, Unit: s.Unit, ShortQuantity: s.ShortQuantity });
    }
    return [...groups.values()];
  },
  purchaseRequestFromShortage(rfId) {
    const group = purchasing.shortageGroups().find((g) => g.RfId === rfId);
    if (!group) throw bad('That requisition has no open shortage.');
    const rf = db.prepare('SELECT * FROM RF WHERE RfId = ?').get(rfId);
    return db.transaction(() => {
      const { id, prNumber } = purchasing.addPurchaseRequest({
        requisitionReference: rf.RfNumber, rfId, requestedBy: rf.Requester || 'Requisition',
        requiredDate: rf.RequiredDate, purpose: rf.Purpose, estimatedBudget: rf.ApprovedBudget,
      });
      for (const s of group.Items) {
        purchasing.addPurchaseRequestItem(id, {
          itemName: s.ItemName, quantity: s.ShortQuantity, unit: s.Unit, remarks: 'Shortage from Inventory',
        });
      }
      db.prepare("UPDATE StockShortages SET Status = 'Ordered' WHERE RfId = ? AND Status = 'Open'").run(rfId);
      return { id, prNumber, items: group.Items.length };
    })();
  },

  // ----- quotations -----
  quotations() {
    return db.prepare(`SELECT q.*, s.SupplierName,
                         (SELECT IFNULL(SUM(Quantity*UnitPrice),0) FROM QuotationItems WHERE QuotationID = q.QuotationID) AS Total
                       FROM SupplierQuotations q JOIN Suppliers s ON s.SupplierID = q.SupplierID
                       ORDER BY q.QuotationDate DESC, q.QuotationID DESC`).all();
  },
  quotation(id) {
    const q = db.prepare('SELECT q.*, s.SupplierName FROM SupplierQuotations q JOIN Suppliers s ON s.SupplierID = q.SupplierID WHERE q.QuotationID = ?').get(id);
    if (!q) return null;
    q.Items = db.prepare(`SELECT qi.*, i.ItemName, i.Unit, (qi.Quantity*qi.UnitPrice) AS Subtotal
                          FROM QuotationItems qi JOIN Items i ON i.ItemId = qi.ItemID WHERE qi.QuotationID = ?`).all(id);
    return q;
  },
  addQuotation(b) {
    if (!db.prepare('SELECT 1 FROM Suppliers WHERE SupplierID = ?').get(Number(b.supplierId))) throw bad('Choose a supplier.');
    const lines = (Array.isArray(b.items) ? b.items : []).map((l) => cleanLine(l, { priceRequired: true }));
    if (lines.length === 0) throw bad('Add at least one item.');
    return db.transaction(() => {
      const number = uniqueNumber('QT-', 'SupplierQuotations', 'QuotationNumber');
      const r = db.prepare('INSERT INTO SupplierQuotations (QuotationNumber, SupplierID, QuotationDate, ValidUntil, Remarks) VALUES (?,?,?,?,?)')
        .run(number, Number(b.supplierId), dateOnly(b.quotationDate) || nowStr().slice(0, 10), dateOnly(b.validUntil), str(b.remarks, 300));
      const id = Number(r.lastInsertRowid);
      const ins = db.prepare('INSERT INTO QuotationItems (QuotationID, ItemID, Quantity, UnitPrice, Remarks) VALUES (?,?,?,?,?)');
      for (const l of lines) ins.run(id, l.itemId, l.quantity, l.unitPrice, l.remarks);
      return { id, number };
    })();
  },
  setQuotationStatus(id, status) {
    if (!QUOTATION_STATUSES.includes(status)) throw bad('Invalid status.');
    const r = db.prepare('UPDATE SupplierQuotations SET Status = ? WHERE QuotationID = ?').run(status, id);
    if (r.changes === 0) throw notFound('Quotation not found.');
  },

  // ----- purchase orders -----
  purchaseOrders() {
    return db.prepare(`SELECT po.*, s.SupplierName FROM PurchaseOrders po JOIN Suppliers s ON s.SupplierID = po.SupplierID
                       ORDER BY po.OrderDate DESC, po.PurchaseOrderID DESC`).all();
  },
  purchaseOrder(id) {
    const po = db.prepare('SELECT po.*, s.SupplierName FROM PurchaseOrders po JOIN Suppliers s ON s.SupplierID = po.SupplierID WHERE po.PurchaseOrderID = ?').get(id);
    if (!po) return null;
    po.Items = db.prepare(`SELECT poi.*, i.ItemName, i.Unit, (poi.Quantity*poi.UnitPrice) AS Subtotal
                           FROM PurchaseOrderItems poi JOIN Items i ON i.ItemId = poi.ItemID WHERE poi.PurchaseOrderID = ?`).all(id);
    return po;
  },
  addPurchaseOrder(b, user) {
    if (!db.prepare('SELECT 1 FROM Suppliers WHERE SupplierID = ?').get(Number(b.supplierId))) throw bad('Choose a supplier.');
    const lines = (Array.isArray(b.items) ? b.items : []).map((l) => cleanLine(l, { priceRequired: true }));
    if (lines.length === 0) throw bad('Add at least one item.');
    return db.transaction(() => {
      const number = uniqueNumber('PO-', 'PurchaseOrders', 'PONumber');
      const total = round2(lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0));
      const r = db.prepare('INSERT INTO PurchaseOrders (PONumber, SupplierID, OrderDate, ExpectedDeliveryDate, TotalAmount, Remarks) VALUES (?,?,?,?,?,?)')
        .run(number, Number(b.supplierId), dateOnly(b.orderDate) || nowStr().slice(0, 10), dateOnly(b.expectedDeliveryDate), total, str(b.remarks, 300));
      const id = Number(r.lastInsertRowid);
      const ins = db.prepare('INSERT INTO PurchaseOrderItems (PurchaseOrderID, ItemID, Quantity, UnitPrice, Remarks) VALUES (?,?,?,?,?)');
      for (const l of lines) ins.run(id, l.itemId, l.quantity, l.unitPrice, l.remarks);
      purchasing.log(id, 'PO Created', `Purchase order ${number} created (${lines.length} item${lines.length > 1 ? 's' : ''}, total ${total.toFixed(2)}).`, user.FullName, lines);
      if (b.quotationId) db.prepare("UPDATE SupplierQuotations SET Status = 'Accepted' WHERE QuotationID = ?").run(Number(b.quotationId));
      return { id, number };
    })();
  },
  setPurchaseOrderStatus(id, status, user) {
    if (!PO_STATUSES.includes(status)) throw bad('Invalid status.');
    const po = db.prepare('SELECT PONumber, Status FROM PurchaseOrders WHERE PurchaseOrderID = ?').get(id);
    if (!po) throw notFound('Purchase order not found.');
    db.prepare('UPDATE PurchaseOrders SET Status = ? WHERE PurchaseOrderID = ?').run(status, id);
    purchasing.log(id, 'PO Status', `Purchase order ${po.PONumber} changed from ${po.Status} to ${status}.`, user.FullName);
  },

  // ----- purchase history (activity log) -----
  log(poId, type, description, by, lines) {
    const r = db.prepare('INSERT INTO PurchaseLogs (PurchaseOrderID, ActivityType, Description, PerformedBy) VALUES (?,?,?,?)')
      .run(poId, type, description.slice(0, 300), by);
    if (lines) {
      const ins = db.prepare('INSERT INTO PurchaseLogItems (PurchaseLogID, ItemID, Quantity, UnitPrice) VALUES (?,?,?,?)');
      for (const l of lines) ins.run(Number(r.lastInsertRowid), l.itemId, l.quantity, l.unitPrice);
    }
  },
  history() {
    return db.prepare(`SELECT pl.*, po.PONumber FROM PurchaseLogs pl LEFT JOIN PurchaseOrders po ON po.PurchaseOrderID = pl.PurchaseOrderID
                       ORDER BY pl.PurchaseLogID DESC LIMIT 300`).all();
  },
};
// The PurchaseLogItems table needs to exist for log lines.
db.exec(`CREATE TABLE IF NOT EXISTS PurchaseLogItems (
  PurchaseLogItemID INTEGER PRIMARY KEY AUTOINCREMENT,
  PurchaseLogID INTEGER NOT NULL REFERENCES PurchaseLogs(PurchaseLogID) ON DELETE CASCADE,
  ItemID INTEGER NOT NULL REFERENCES Items(ItemId),
  Quantity REAL NOT NULL CHECK (Quantity > 0),
  UnitPrice REAL NOT NULL CHECK (UnitPrice >= 0)
);`);

// ---------- delivery ----------
const DELIVERY_STATUSES = ['Scheduled', 'Preparing', 'Out for Delivery', 'Delivered', 'Cancelled'];
// The desktop app only lists requisitions whose status is "Approved". Issuing stock sets a requisition to
// "Fulfilled", which would make it impossible to schedule its delivery afterwards, so Fulfilled is allowed too.
const DELIVERABLE_RF_STATUSES = ['Approved', 'Fulfilled'];

const DELIVERY_SELECT = `
  SELECT d.DeliveryId, d.DeliveryNumber, d.RfId, r.RfNumber, r.Requester, r.CustomerName, r.EventDate, r.Venue,
         d.AssignedUserId, u.FullName AS AssignedPersonnel, u.Role AS PersonnelRole,
         d.Vehicle, d.ScheduledDate, d.ActualDeliveryDate, d.DeliveryAddress, d.Status, d.Remarks
  FROM Delivery d
  JOIN RF r ON r.RfId = d.RfId
  JOIN Users u ON u.UserId = d.AssignedUserId`;

const delivery = {
  list(search) {
    const rows = db.prepare(DELIVERY_SELECT + ' ORDER BY d.ScheduledDate DESC').all();
    const k = (search || '').toLowerCase();
    return k
      ? rows.filter((d) => [d.DeliveryNumber, d.RfNumber, d.CustomerName, d.AssignedPersonnel, d.Status].some((v) => (v || '').toLowerCase().includes(k)))
      : rows;
  },
  get: (id) => db.prepare(DELIVERY_SELECT + ' WHERE d.DeliveryId = ?').get(id),
  approvedRequests() {
    const marks = DELIVERABLE_RF_STATUSES.map(() => '?').join(',');
    return db.prepare(`SELECT RfId, RfNumber, Requester, CustomerName, EventDate, Venue, RequiredDate, Status FROM RF
                       WHERE Status IN (${marks})
                         AND NOT EXISTS (SELECT 1 FROM Delivery d WHERE d.RfId = RF.RfId AND d.Status <> 'Cancelled')
                       ORDER BY RequiredDate`).all(...DELIVERABLE_RF_STATUSES);
  },
  personnel: () => db.prepare('SELECT UserId, FullName, Username, Role FROM Users ORDER BY FullName').all(),
  history(id) {
    return db.prepare(`SELECT h.*, u.FullName AS ChangedByName FROM DeliveryStatusHistory h
                       LEFT JOIN Users u ON u.UserId = h.ChangedBy WHERE h.DeliveryId = ? ORDER BY h.HistoryId DESC`).all(id);
  },

  schedule(user, b) {
    const rfId = Number(b.rfId);
    const marks = DELIVERABLE_RF_STATUSES.map(() => '?').join(',');
    if (!db.prepare(`SELECT 1 FROM RF WHERE RfId = ? AND Status IN (${marks})`).get(rfId, ...DELIVERABLE_RF_STATUSES))
      throw bad('Only approved requisitions can be scheduled for delivery.');
    if (db.prepare("SELECT 1 FROM Delivery WHERE RfId = ? AND Status <> 'Cancelled'").get(rfId))
      throw bad('This requisition already has an active delivery.');
    if (!db.prepare('SELECT 1 FROM Users WHERE UserId = ?').get(Number(b.assignedUserId))) throw bad('Please assign delivery personnel.');
    const address = reqStr(b.deliveryAddress, 'Delivery address', 250);
    const when = str(b.scheduledDate);
    if (!when || Number.isNaN(Date.parse(when))) throw bad('Enter the scheduled delivery date and time.');
    if (Date.parse(when) < Date.now() - 5 * 60 * 1000) throw bad('The scheduled delivery date and time cannot be in the past.');

    return db.transaction(() => {
      let number;
      do { number = 'DLV-' + require('crypto').randomBytes(4).toString('hex').toUpperCase(); }
      while (db.prepare('SELECT 1 FROM Delivery WHERE DeliveryNumber = ?').get(number));
      const r = db.prepare(`INSERT INTO Delivery (DeliveryNumber, RfId, AssignedUserId, Vehicle, ScheduledDate, DeliveryAddress, Remarks, CreatedBy)
                            VALUES (?,?,?,?,?,?,?,?)`)
        .run(number, rfId, Number(b.assignedUserId), str(b.vehicle, 100), when.replace('T', ' ').slice(0, 19), address, str(b.remarks, 300), user.UserId);
      const id = Number(r.lastInsertRowid);
      db.prepare("INSERT INTO DeliveryStatusHistory (DeliveryId, PreviousStatus, NewStatus, ChangedBy, Remarks) VALUES (?, NULL, 'Scheduled', ?, 'Delivery scheduled.')")
        .run(id, user.UserId);
      return { id, number };
    })();
  },

  update(id, b) {
    if (!db.prepare("SELECT 1 FROM Delivery WHERE DeliveryId = ? AND Status NOT IN ('Delivered','Cancelled')").get(id))
      throw bad('Delivery cannot be edited.');
    if (!db.prepare('SELECT 1 FROM Users WHERE UserId = ?').get(Number(b.assignedUserId))) throw bad('Please assign delivery personnel.');
    const when = str(b.scheduledDate);
    if (!when || Number.isNaN(Date.parse(when))) throw bad('Enter the scheduled delivery date and time.');
    db.prepare('UPDATE Delivery SET AssignedUserId=?, Vehicle=?, ScheduledDate=?, DeliveryAddress=?, Remarks=? WHERE DeliveryId=?')
      .run(Number(b.assignedUserId), str(b.vehicle, 100), when.replace('T', ' ').slice(0, 19), reqStr(b.deliveryAddress, 'Delivery address', 250), str(b.remarks, 300), id);
  },

  setStatus(id, newStatus, user, remarks) {
    if (!DELIVERY_STATUSES.includes(newStatus)) throw bad('Invalid delivery status.');
    db.transaction(() => {
      const cur = db.prepare('SELECT Status FROM Delivery WHERE DeliveryId = ?').get(id);
      if (!cur) throw notFound('Delivery record not found.');
      if (['Delivered', 'Cancelled'].includes(cur.Status)) throw bad('Completed or cancelled delivery cannot be changed.');
      if (cur.Status === newStatus) throw bad(`The delivery is already "${newStatus}".`);
      db.prepare('UPDATE Delivery SET Status = ?, ActualDeliveryDate = CASE WHEN ? = ? THEN ? ELSE ActualDeliveryDate END WHERE DeliveryId = ?')
        .run(newStatus, newStatus, 'Delivered', nowStr(), id);
      db.prepare('INSERT INTO DeliveryStatusHistory (DeliveryId, PreviousStatus, NewStatus, ChangedBy, Remarks) VALUES (?,?,?,?,?)')
        .run(id, cur.Status, newStatus, user.UserId, str(remarks, 300));
    })();
  },
};

module.exports = {
  HttpError, bad, notFound, catalog, requisition, inventory, purchasing, delivery,
  RF_STATUSES, PR_STATUSES, QUOTATION_STATUSES, PO_STATUSES, DELIVERY_STATUSES,
};
