// Sandria's Commissary System - web server (Express + SQLite).
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { db, verifyPassword } = require('./src/db');
const S = require('./src/services');

const app = express();
app.disable('x-powered-by');
// Behind a host's proxy (Render, etc.) the real client address comes from X-Forwarded-For; needed for the login limit.
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

// ---------- sessions (HttpOnly cookie) ----------
const COOKIE = 'sid';
const SESSION_DAYS = 7;

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function currentUser(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  return db.prepare(`SELECT u.UserId, u.Username, u.FullName, u.Role
                     FROM Sessions s JOIN Users u ON u.UserId = s.UserId
                     WHERE s.Token = ? AND s.CreatedAt > datetime('now', ?)`).get(token, `-${SESSION_DAYS} days`) || null;
}

function requireLogin(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Please sign in.' });
  req.user = user;
  next();
}

// Same access rules as the desktop main menu. Owner can open everything.
const MODULE_ROLES = {
  requisition: ['Owner', 'Chef'],
  inventory: ['Owner', 'InventoryClerk'],
  purchasing: ['Owner', 'Purchaser'],
  delivery: ['Owner', 'InventoryClerk', 'Purchaser'],
};
const allow = (...roles) => (req, res, next) =>
  roles.includes(req.user.Role) ? next() : res.status(403).json({ error: 'Your role is not allowed to do that.' });
const moduleAccess = (name) => allow(...MODULE_ROLES[name]);

// wrap handlers so thrown errors become JSON responses
const h = (fn) => (req, res) => {
  try {
    const out = fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) {
    if (e instanceof S.HttpError) return res.status(e.status).json({ error: e.message });
    if (e && /CHECK constraint|UNIQUE constraint|FOREIGN KEY/.test(String(e.message))) {
      return res.status(400).json({ error: 'That change is not allowed: ' + e.message });
    }
    console.error(e);
    res.status(500).json({ error: 'Something went wrong on the server.' });
  }
};
const id = (req, name = 'id') => {
  const n = Number(req.params[name]);
  if (!Number.isInteger(n) || n <= 0) throw S.bad('Invalid id.');
  return n;
};

// ---------- auth ----------
const attempts = new Map(); // ip -> { count, since }
app.post('/api/login', h((req, res) => {
  const ip = req.ip;
  const a = attempts.get(ip);
  if (a && Date.now() - a.since < 5 * 60 * 1000 && a.count >= 10)
    throw new S.HttpError(429, 'Too many failed attempts. Try again in a few minutes.');

  const row = db.prepare('SELECT * FROM Users WHERE Username = ? COLLATE NOCASE').get(String(req.body.username || '').trim());
  const ok = row && verifyPassword(String(req.body.password || ''), row.PasswordSalt, row.PasswordHash);
  if (!ok) {
    const fresh = !a || Date.now() - a.since >= 5 * 60 * 1000;
    attempts.set(ip, { count: fresh ? 1 : a.count + 1, since: fresh ? Date.now() : a.since });
    throw new S.HttpError(401, 'Invalid username or password.');
  }
  attempts.delete(ip);

  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO Sessions (Token, UserId) VALUES (?,?)').run(token, row.UserId);
  db.prepare("DELETE FROM Sessions WHERE CreatedAt < datetime('now', ?)").run(`-${SESSION_DAYS} days`);
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`);
  return { user: { UserId: row.UserId, Username: row.Username, FullName: row.FullName, Role: row.Role } };
}));

app.post('/api/logout', h((req, res) => {
  const token = parseCookies(req)[COOKIE];
  if (token) db.prepare('DELETE FROM Sessions WHERE Token = ?').run(token);
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  return { ok: true };
}));

app.get('/api/me', h((req) => {
  const user = currentUser(req);
  if (!user) throw new S.HttpError(401, 'Not signed in.');
  const modules = Object.keys(MODULE_ROLES).filter((m) => MODULE_ROLES[m].includes(user.Role));
  return { user, modules };
}));

// Everything below needs a signed-in user.
app.use('/api', requireLogin);

// ---------- catalogs ----------
app.get('/api/items', h(() => S.catalog.items()));
app.get('/api/dishes', h(() => S.catalog.dishes()));
app.get('/api/recipes', h(() => S.catalog.recipes()));
app.post('/api/items', allow('Chef', 'Owner', 'InventoryClerk'), h((req) => S.catalog.addItem(req.body.itemName, req.body.unit)));

// ---------- requisition ----------
const rq = express.Router();
rq.use(moduleAccess('requisition'));
rq.get('/', h((req) => S.requisition.list(req.query.status || null)));
rq.get('/:id', h((req) => S.requisition.get(id(req)) || (() => { throw S.notFound('Requisition not found.'); })()));
rq.post('/', allow('Chef'), h((req) => ({ rfId: S.requisition.create(req.user, req.body) })));
rq.put('/:id', allow('Chef'), h((req) => { S.requisition.update(id(req), req.body); return { ok: true }; }));
rq.post('/:id/approve', allow('Owner'), h((req) => { S.requisition.approve(id(req), req.user, req.body.budget); return { ok: true }; }));
rq.post('/:id/return', allow('Owner'), h((req) => { S.requisition.returnRf(id(req), req.body.reason); return { ok: true }; }));
rq.post('/:id/cancel', allow('Chef', 'Owner'), h((req) => { S.requisition.cancel(id(req), req.body.reason); return { ok: true }; }));
app.use('/api/requisitions', rq);

// ---------- inventory ----------
const inv = express.Router();
inv.use(moduleAccess('inventory'));
inv.get('/stock', h(() => S.inventory.stock()));
inv.get('/movements', h(() => S.inventory.movements()));
inv.get('/shortages', h(() => S.inventory.shortages()));
inv.get('/requests', h(() => S.inventory.requests()));
inv.post('/receive', h((req) => S.inventory.receive(Number(req.body.itemId), req.body.quantity, req.user, req.body.remarks)));
inv.post('/adjust', h((req) => { S.inventory.adjust(Number(req.body.itemId), req.body.newOnHand, req.user, req.body.remarks); return { ok: true }; }));
inv.post('/reorder-level', h((req) => { S.inventory.setReorderLevel(Number(req.body.itemId), req.body.level); return { ok: true }; }));
inv.post('/requests/:id/reserve', h((req) => S.inventory.reserve(id(req))));
inv.post('/requests/:id/issue', h((req) => { S.inventory.issue(id(req), req.user); return { ok: true }; }));
app.use('/api/inventory', inv);

// ---------- purchasing ----------
const pu = express.Router();
pu.use(moduleAccess('purchasing'));
pu.get('/suppliers', h((req) => S.purchasing.suppliers(req.query.q)));
pu.post('/suppliers', h((req) => ({ id: S.purchasing.addSupplier(req.body) })));
pu.put('/suppliers/:id', h((req) => { S.purchasing.updateSupplier(id(req), req.body); return { ok: true }; }));
pu.post('/suppliers/:id/status', h((req) => { S.purchasing.setSupplierStatus(id(req), req.body.status); return { ok: true }; }));

pu.get('/requests', h((req) => S.purchasing.purchaseRequests(req.query.q)));
pu.get('/requests/:id', h((req) => S.purchasing.purchaseRequest(id(req)) || (() => { throw S.notFound('Purchase request not found.'); })()));
pu.post('/requests', h((req) => S.purchasing.addPurchaseRequest({ ...req.body, rfId: null })));
pu.put('/requests/:id', h((req) => { S.purchasing.updatePurchaseRequest(id(req), req.body); return { ok: true }; }));
pu.post('/requests/:id/status', h((req) => { S.purchasing.setPurchaseRequestStatus(id(req), req.body.status); return { ok: true }; }));
pu.delete('/requests/:id', h((req) => { S.purchasing.deletePurchaseRequest(id(req)); return { ok: true }; }));
pu.post('/requests/:id/items', h((req) => { S.purchasing.addPurchaseRequestItem(id(req), req.body); return { ok: true }; }));
pu.delete('/requests/:id/items/:itemId', h((req) => { S.purchasing.deletePurchaseRequestItem(id(req), id(req, 'itemId')); return { ok: true }; }));
pu.get('/shortages', h(() => S.purchasing.shortageGroups()));
pu.post('/shortages/:rfId/purchase-request', h((req) => S.purchasing.purchaseRequestFromShortage(id(req, 'rfId'))));

pu.get('/quotations', h(() => S.purchasing.quotations()));
pu.get('/quotations/:id', h((req) => S.purchasing.quotation(id(req)) || (() => { throw S.notFound('Quotation not found.'); })()));
pu.post('/quotations', h((req) => S.purchasing.addQuotation(req.body)));
pu.post('/quotations/:id/status', h((req) => { S.purchasing.setQuotationStatus(id(req), req.body.status); return { ok: true }; }));

pu.get('/orders', h(() => S.purchasing.purchaseOrders()));
pu.get('/orders/:id', h((req) => S.purchasing.purchaseOrder(id(req)) || (() => { throw S.notFound('Purchase order not found.'); })()));
pu.post('/orders', h((req) => S.purchasing.addPurchaseOrder(req.body, req.user)));
pu.post('/orders/:id/status', h((req) => { S.purchasing.setPurchaseOrderStatus(id(req), req.body.status, req.user); return { ok: true }; }));
pu.get('/history', h(() => S.purchasing.history()));
app.use('/api/purchasing', pu);

// ---------- delivery ----------
const dl = express.Router();
dl.use(moduleAccess('delivery'));
dl.get('/', h((req) => S.delivery.list(req.query.q)));
dl.get('/approved-requests', h(() => S.delivery.approvedRequests()));
dl.get('/personnel', h(() => S.delivery.personnel()));
dl.get('/:id', h((req) => S.delivery.get(id(req)) || (() => { throw S.notFound('Delivery not found.'); })()));
dl.get('/:id/history', h((req) => S.delivery.history(id(req))));
dl.post('/', h((req) => S.delivery.schedule(req.user, req.body)));
dl.put('/:id', h((req) => { S.delivery.update(id(req), req.body); return { ok: true }; }));
dl.post('/:id/status', h((req) => { S.delivery.setStatus(id(req), req.body.status, req.user, req.body.remarks); return { ok: true }; }));
app.use('/api/deliveries', dl);

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

// ---------- static front end ----------
app.use(express.static(path.join(__dirname, 'public')));

const PORT = Number(process.env.PORT) || 3000;
if (require.main === module) {
  app.listen(PORT, () => console.log(`Sandria's Commissary is running at http://localhost:${PORT}`));
}
module.exports = app;
