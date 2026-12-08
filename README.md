# Sandria's Commissary System: web version

A web version of the Windows Forms commissary app (Requisition, Inventory, Purchasing, Delivery).
It runs in any browser, needs **no SQL Server**, and keeps its data in a single SQLite file.

## Setup list

1. Install **Node.js 18 or newer** (https://nodejs.org).
2. Open a terminal in this folder and run:
   ```bash
   npm install
   npm start
   ```
3. Open **http://localhost:3000** and sign in with a demo account.
4. The database (`data/sandrias.db`) is created and seeded automatically on the first run.
5. Optional: `npm test` runs an end-to-end test of the whole flow (uses an in-memory database).

### Demo accounts (school project only)
| Username | Password | Role | Can open |
|---|---|---|---|
| chef | chef123 | Chef | Requisitions (create, edit, cancel) |
| owner | owner123 | Owner | Everything; approves or returns requisitions |
| clerk | clerk123 | Inventory clerk | Inventory, Delivery |
| purchaser | purchaser123 | Purchaser | Purchasing, Delivery |

Change the passwords before using this for anything real (see "Changing a password" below).

### Settings (environment variables, all optional)
| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 3000 | Port the server listens on |
| `DB_FILE` | `data/sandrias.db` | Where the SQLite file lives |
| `NODE_ENV` | | Set to `production` when deployed over HTTPS so the login cookie is marked Secure |
| `OWNER_PASSWORD`, `CHEF_PASSWORD`, `CLERK_PASSWORD`, `PURCHASER_PASSWORD` | demo passwords | Account passwords (at least 8 characters). When set, they are applied at every start, so changing the variable and restarting changes the password. With `NODE_ENV=production` a new database will not start unless all four are set, so a live site never uses the demo passwords |

## The workflow (same as the desktop app)
1. **Chef** creates a requisition (packed meal or catering, dishes, items needed).
2. **Owner** reviews it, enters the approved budget and approves, or returns it with a reason. The chef edits and resubmits.
3. **Inventory clerk** receives stock, then clicks **Reserve stock** on the approved requisition.
   - Enough stock: fully reserved, ready to **Issue**. Issuing deducts stock and marks the requisition *Fulfilled*.
   - Not enough: the available part is reserved, the rest becomes a **shortage** and the requisition is *PendingFulfillment*.
4. **Purchaser** sees the shortage under Purchasing, then Shortages, and creates a purchase request for just the missing items. The shortage becomes *Ordered*. Suppliers, quotations, purchase orders, and purchase history are all in the same module.
5. When the goods arrive, the clerk receives them and reserves again, then issues.
6. **Delivery**: schedule a delivery for the requisition, assign personnel, and move it through Scheduled, Preparing, Out for Delivery, Delivered. Every change is kept in the delivery history.

## What changed from the desktop app
- SQL Server and stored procedures were replaced by SQLite. The logic of every procedure lives in `src/services.js`, and the tables are in `src/db.js`.
- Passwords are stored with scrypt and each user has a salt, and sign-in uses an HttpOnly cookie session.
- Role access follows the desktop main menu, but it is now enforced on the server too, not only by hiding buttons.
- Quotations, purchase orders, and purchase history were placeholder screens ("will be implemented next") in the desktop app. In this version they work: create a quotation or PO with priced items, change its status, print it, and see PO activity in Purchase history.
- A requisition can be scheduled for delivery when it is *Approved* **or** *Fulfilled*. The desktop app only allowed *Approved*, which blocked scheduling once stock had been issued.
- Purchase requests can be created, edited, given items, set to a status (Pending, Approved, Rejected, Ordered, Cancelled), and deleted. The desktop code does not define a fixed status list, so these five are my choice.

## Project layout
```
server.js            Express server, login, role checks, API routes
src/db.js            SQLite schema and seed data (users, items, dishes)
src/services.js      Business rules for all four modules
public/              The pages (plain HTML, CSS, JavaScript, no build step)
test/flow.test.js    End-to-end test of the main flow
```

## Changing a password
Run this from the project folder (change all four demo accounts before sharing the site):
```bash
node scripts/set-password.js owner "NewStrongPassword1"
node scripts/set-password.js chef "AnotherPassword2"
node scripts/set-password.js clerk "AnotherPassword3"
node scripts/set-password.js purchaser "AnotherPassword4"
```
Use at least 8 characters. The user is signed out everywhere after the change.

## Deploying (for example on Render)
- Build command: `npm install`  Start command: `npm start`
- SQLite writes to disk, so attach a **persistent disk** and set `DB_FILE` to a path on it (for example `/var/data/sandrias.db`). Without a disk the data resets on every deploy.
- Set `NODE_ENV=production`.
