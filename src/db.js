// Database layer: SQLite schema + seed data. Port of the SQL Server scripts 001-042.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const DB_FILE = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'sandrias.db');
if (DB_FILE !== ':memory:') fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ---------- Schema ----------
db.exec(`
CREATE TABLE IF NOT EXISTS Users (
  UserId       INTEGER PRIMARY KEY AUTOINCREMENT,
  Username     TEXT NOT NULL UNIQUE,
  FullName     TEXT NOT NULL,
  Role         TEXT NOT NULL,            -- Chef, Owner, InventoryClerk, Purchaser
  PasswordSalt TEXT NOT NULL,
  PasswordHash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS Sessions (
  Token     TEXT PRIMARY KEY,
  UserId    INTEGER NOT NULL REFERENCES Users(UserId),
  CreatedAt TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS Items (
  ItemId   INTEGER PRIMARY KEY AUTOINCREMENT,
  ItemName TEXT NOT NULL UNIQUE,
  Unit     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS Dishes (
  DishId   INTEGER PRIMARY KEY AUTOINCREMENT,
  DishName TEXT NOT NULL UNIQUE,
  Category TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS Recipes (
  DishId INTEGER NOT NULL REFERENCES Dishes(DishId) ON DELETE CASCADE,
  ItemId INTEGER NOT NULL REFERENCES Items(ItemId),
  PRIMARY KEY (DishId, ItemId)
);
CREATE TABLE IF NOT EXISTS RF (
  RfId         INTEGER PRIMARY KEY AUTOINCREMENT,
  RfNumber     TEXT NOT NULL UNIQUE,
  RequestDate  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  Requester    TEXT NOT NULL,
  OrderType    TEXT NOT NULL DEFAULT 'Catering',
  CustomerName TEXT,
  EventDate    TEXT,
  Venue        TEXT,
  Pax          INTEGER,
  Purpose      TEXT NOT NULL,
  RequiredDate TEXT,
  Status       TEXT NOT NULL DEFAULT 'Pending',
  ApprovedBy   TEXT,
  ApprovedDate TEXT,
  ApprovedBudget REAL,
  Remarks      TEXT
);
CREATE TABLE IF NOT EXISTS RFItem (
  RfItemId INTEGER PRIMARY KEY AUTOINCREMENT,
  RfId     INTEGER NOT NULL REFERENCES RF(RfId) ON DELETE CASCADE,
  ItemId   INTEGER NOT NULL,
  ItemName TEXT NOT NULL,
  Unit     TEXT NOT NULL,
  Quantity REAL NOT NULL CHECK (Quantity > 0),
  Notes    TEXT
);
CREATE TABLE IF NOT EXISTS RFDish (
  RfDishId INTEGER PRIMARY KEY AUTOINCREMENT,
  RfId     INTEGER NOT NULL REFERENCES RF(RfId) ON DELETE CASCADE,
  DishId   INTEGER,
  DishName TEXT NOT NULL,
  Category TEXT,
  Packs    INTEGER CHECK (Packs IS NULL OR Packs > 0)
);

CREATE TABLE IF NOT EXISTS InventoryStock (
  ItemId       INTEGER PRIMARY KEY REFERENCES Items(ItemId),
  OnHand       REAL NOT NULL DEFAULT 0 CHECK (OnHand >= 0),
  ReorderLevel REAL NOT NULL DEFAULT 0 CHECK (ReorderLevel >= 0)
);
CREATE TABLE IF NOT EXISTS StockReservations (
  RfId     INTEGER NOT NULL REFERENCES RF(RfId),
  ItemId   INTEGER NOT NULL REFERENCES Items(ItemId),
  Quantity REAL NOT NULL CHECK (Quantity > 0),
  Status   TEXT NOT NULL DEFAULT 'Reserved',   -- Reserved, Issued
  PRIMARY KEY (RfId, ItemId)
);
CREATE TABLE IF NOT EXISTS StockMovements (
  MovementId   INTEGER PRIMARY KEY AUTOINCREMENT,
  ItemId       INTEGER NOT NULL REFERENCES Items(ItemId),
  MovementType TEXT NOT NULL,                  -- Receive, Adjust, Issue
  Quantity     REAL NOT NULL,                  -- positive = in, negative = out
  RfId         INTEGER,
  Remarks      TEXT,
  PerformedBy  TEXT NOT NULL,
  MovementDate TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS StockShortages (
  RfId          INTEGER NOT NULL REFERENCES RF(RfId),
  ItemId        INTEGER NOT NULL REFERENCES Items(ItemId),
  ShortQuantity REAL NOT NULL CHECK (ShortQuantity >= 0),
  Status        TEXT NOT NULL DEFAULT 'Open',  -- Open -> Ordered -> Covered
  CreatedDate   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (RfId, ItemId)
);

CREATE TABLE IF NOT EXISTS Suppliers (
  SupplierID    INTEGER PRIMARY KEY AUTOINCREMENT,
  SupplierName  TEXT NOT NULL,
  ContactPerson TEXT,
  ContactNumber TEXT,
  Email         TEXT,
  Address       TEXT,
  Status        TEXT NOT NULL DEFAULT 'Active',
  DateCreated   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS PurchaseRequests (
  PurchaseRequestID    INTEGER PRIMARY KEY AUTOINCREMENT,
  PRNumber             TEXT NOT NULL UNIQUE,
  RequisitionReference TEXT,
  RFId                 INTEGER REFERENCES RF(RfId),
  RequestedBy          TEXT NOT NULL,
  RequestDate          TEXT NOT NULL,
  RequiredDate         TEXT,
  Purpose              TEXT,
  EstimatedBudget      REAL,
  RequestStatus        TEXT NOT NULL DEFAULT 'Pending',
  DateCreated          TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS PurchaseRequestItems (
  RequestItemID      INTEGER PRIMARY KEY AUTOINCREMENT,
  PurchaseRequestID  INTEGER NOT NULL REFERENCES PurchaseRequests(PurchaseRequestID),
  RFItemId           INTEGER REFERENCES RFItem(RfItemId),
  ItemCode           TEXT,
  ItemName           TEXT NOT NULL,
  Quantity           REAL NOT NULL CHECK (Quantity > 0),
  Unit               TEXT NOT NULL,
  EstimatedUnitPrice REAL,
  EstimatedSubtotal  REAL,
  Remarks            TEXT
);
CREATE TABLE IF NOT EXISTS SupplierQuotations (
  QuotationID     INTEGER PRIMARY KEY AUTOINCREMENT,
  QuotationNumber TEXT NOT NULL UNIQUE,
  SupplierID      INTEGER NOT NULL REFERENCES Suppliers(SupplierID),
  QuotationDate   TEXT NOT NULL,
  ValidUntil      TEXT,
  Status          TEXT NOT NULL DEFAULT 'Pending',
  Remarks         TEXT,
  DateCreated     TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS QuotationItems (
  QuotationItemID INTEGER PRIMARY KEY AUTOINCREMENT,
  QuotationID     INTEGER NOT NULL REFERENCES SupplierQuotations(QuotationID) ON DELETE CASCADE,
  ItemID          INTEGER NOT NULL REFERENCES Items(ItemId),
  Quantity        REAL NOT NULL CHECK (Quantity > 0),
  UnitPrice       REAL NOT NULL CHECK (UnitPrice >= 0),
  Remarks         TEXT
);
CREATE TABLE IF NOT EXISTS PurchaseOrders (
  PurchaseOrderID      INTEGER PRIMARY KEY AUTOINCREMENT,
  PONumber             TEXT NOT NULL UNIQUE,
  SupplierID           INTEGER NOT NULL REFERENCES Suppliers(SupplierID),
  OrderDate            TEXT NOT NULL,
  ExpectedDeliveryDate TEXT,
  Status               TEXT NOT NULL DEFAULT 'Pending',
  TotalAmount          REAL NOT NULL DEFAULT 0,
  Remarks              TEXT,
  DateCreated          TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS PurchaseOrderItems (
  POItemID        INTEGER PRIMARY KEY AUTOINCREMENT,
  PurchaseOrderID INTEGER NOT NULL REFERENCES PurchaseOrders(PurchaseOrderID) ON DELETE CASCADE,
  ItemID          INTEGER NOT NULL REFERENCES Items(ItemId),
  Quantity        REAL NOT NULL CHECK (Quantity > 0),
  UnitPrice       REAL NOT NULL CHECK (UnitPrice >= 0),
  Remarks         TEXT
);
CREATE TABLE IF NOT EXISTS PurchaseLogs (
  PurchaseLogID   INTEGER PRIMARY KEY AUTOINCREMENT,
  PurchaseOrderID INTEGER REFERENCES PurchaseOrders(PurchaseOrderID),
  ActivityType    TEXT NOT NULL,
  Description     TEXT NOT NULL,
  PerformedBy     TEXT NOT NULL,
  ActivityDate    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS Delivery (
  DeliveryId         INTEGER PRIMARY KEY AUTOINCREMENT,
  DeliveryNumber     TEXT NOT NULL UNIQUE,
  RfId               INTEGER NOT NULL REFERENCES RF(RfId),
  AssignedUserId     INTEGER NOT NULL REFERENCES Users(UserId),
  Vehicle            TEXT,
  ScheduledDate      TEXT NOT NULL,
  ActualDeliveryDate TEXT,
  DeliveryAddress    TEXT,
  Status             TEXT NOT NULL DEFAULT 'Scheduled'
    CHECK (Status IN ('Scheduled','Preparing','Out for Delivery','Delivered','Cancelled')),
  Remarks            TEXT,
  CreatedAt          TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  CreatedBy          INTEGER REFERENCES Users(UserId)
);
CREATE TABLE IF NOT EXISTS DeliveryStatusHistory (
  HistoryId      INTEGER PRIMARY KEY AUTOINCREMENT,
  DeliveryId     INTEGER NOT NULL REFERENCES Delivery(DeliveryId) ON DELETE CASCADE,
  PreviousStatus TEXT,
  NewStatus      TEXT NOT NULL,
  ChangedBy      INTEGER REFERENCES Users(UserId),
  Remarks        TEXT,
  ChangedAt      TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
`);

// ---------- Passwords (scrypt) ----------
function hashPassword(password, saltHex) {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 32);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

function verifyPassword(password, saltHex, hashHex) {
  const { hash } = hashPassword(password, saltHex);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(hashHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- Seed data (only runs on an empty database) ----------
// Passwords can come from environment variables (set them on the host, never in the code):
//   OWNER_PASSWORD, CHEF_PASSWORD, CLERK_PASSWORD, PURCHASER_PASSWORD
// Without them the demo password is "<username>123". In production (NODE_ENV=production) the demo passwords are
// refused, so a live site can never start with them.
const ACCOUNTS = [
  ['chef', 'Chef', 'Chef', 'CHEF_PASSWORD'],
  ['owner', 'Owner', 'Owner', 'OWNER_PASSWORD'],
  ['clerk', 'Inventory Clerk', 'InventoryClerk', 'CLERK_PASSWORD'],
  ['purchaser', 'Purchaser', 'Purchaser', 'PURCHASER_PASSWORD'],
];

function seedUsers() {
  const isProd = process.env.NODE_ENV === 'production';
  if (db.prepare('SELECT COUNT(*) c FROM Users').get().c === 0) {
    if (isProd) {
      const missing = ACCOUNTS.filter(([, , , v]) => !process.env[v] || process.env[v].length < 8).map(([, , , v]) => v);
      if (missing.length) {
        throw new Error('Production start needs a password of at least 8 characters in these environment variables: ' + missing.join(', '));
      }
    }
    const ins = db.prepare('INSERT INTO Users (Username, FullName, Role, PasswordSalt, PasswordHash) VALUES (?,?,?,?,?)');
    for (const [u, name, role, envVar] of ACCOUNTS) {
      const { salt, hash } = hashPassword(process.env[envVar] || u + '123');
      ins.run(u, name, role, salt, hash);
    }
  }
  // A password set in the environment is the source of truth: change the variable on the host and restart to change it.
  const upd = db.prepare('UPDATE Users SET PasswordSalt = ?, PasswordHash = ? WHERE Username = ?');
  for (const [u, , , envVar] of ACCOUNTS) {
    const pw = process.env[envVar];
    if (!pw) continue;
    const row = db.prepare('SELECT PasswordSalt, PasswordHash FROM Users WHERE Username = ?').get(u);
    if (row && !verifyPassword(pw, row.PasswordSalt, row.PasswordHash)) {
      const { salt, hash } = hashPassword(pw);
      upd.run(salt, hash, u);
      db.prepare('DELETE FROM Sessions WHERE UserId = (SELECT UserId FROM Users WHERE Username = ?)').run(u);
    }
  }
}

function seed() {
  seedUsers();

  if (db.prepare('SELECT COUNT(*) c FROM Items').get().c === 0) {
    const ins = db.prepare('INSERT OR IGNORE INTO Items (ItemName, Unit) VALUES (?,?)');
    const base = [
      ['Pork', 'kg'], ['Beef', 'kg'], ['Chicken', 'kg'], ['Pancit noodles', 'kg'],
      ['Vegetables', 'kg'], ['Rice', 'kg'], ['Cooking oil', 'L'], ['Bottled water', 'pcs'],
    ];
    const extra = require('./seed-items.json');
    db.transaction(() => { for (const [n, u] of [...base, ...extra]) ins.run(n, u); })();
  }

  if (db.prepare('SELECT COUNT(*) c FROM Dishes').get().c === 0) {
    const ins = db.prepare('INSERT OR IGNORE INTO Dishes (DishName, Category) VALUES (?,?)');
    const dishes = [
      ['Chicken Cordon Bleu', 'Chicken'], ['Garlic Butter Fried Chicken', 'Chicken'],
      ['Chicken Teriyaki', 'Chicken'], ['Spicy Buffalo Wings', 'Chicken'],
      ['Pork Humba', 'Pork'], ['Lechon Kawali', 'Pork'], ['Pork Sisig', 'Pork'], ['Sweet and Sour Pork', 'Pork'],
      ['Beef Caldereta', 'Beef'], ['Roast Beef with Mushroom Sauce', 'Beef'],
      ['Beef with Broccoli', 'Beef'], ['Beef Kare-Kare', 'Beef'],
      ['Chopsuey', 'Vegetables'], ['Buttered Mixed Vegetables', 'Vegetables'],
      ['Four Seasons Vegetables', 'Vegetables'], ['Pinakbet', 'Vegetables'],
      ['Pancit Canton', 'Pancit / Noodles'], ['Bam-i (Canton & Sotanghon Mix)', 'Pancit / Noodles'],
      ['Sotanghon Guisado', 'Pancit / Noodles'], ['Baked Macaroni', 'Pancit / Noodles'],
    ];
    db.transaction(() => { for (const [n, c] of dishes) ins.run(n, c); })();
  }
}
seed();

// Sample recipes (dish -> items). Runs once, when the Recipes table is empty, so it also fills older databases.
function seedRecipes() {
  if (db.prepare('SELECT COUNT(*) c FROM Recipes').get().c > 0) return;
  const { NEW_ITEMS, RECIPES } = require('./seed-recipes');
  const insItem = db.prepare('INSERT OR IGNORE INTO Items (ItemName, Unit) VALUES (?,?)');
  const findItem = db.prepare('SELECT ItemId FROM Items WHERE ItemName = ? COLLATE NOCASE');
  const findDish = db.prepare('SELECT DishId FROM Dishes WHERE DishName = ? COLLATE NOCASE');
  const insRecipe = db.prepare('INSERT OR IGNORE INTO Recipes (DishId, ItemId) VALUES (?,?)');
  db.transaction(() => {
    for (const [n, u] of NEW_ITEMS) insItem.run(n, u);
    for (const [dishName, items] of Object.entries(RECIPES)) {
      const dish = findDish.get(dishName);
      if (!dish) continue; // the dish is not in this database
      for (const itemName of items) {
        const item = findItem.get(itemName);
        if (!item) throw new Error(`Recipe seed: item "${itemName}" (dish "${dishName}") does not exist.`);
        insRecipe.run(dish.DishId, item.ItemId);
      }
    }
  })();
}
seedRecipes();

module.exports = { db, hashPassword, verifyPassword };
