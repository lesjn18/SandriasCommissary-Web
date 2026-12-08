// Change a user's password.   Usage:  node scripts/set-password.js <username> <new password>
// Example:                         node scripts/set-password.js owner "MyStrongPass#2026"
// Stop the server (or not: SQLite allows this) and run it from the project folder.
const { db, hashPassword } = require('../src/db');

const [username, password] = process.argv.slice(2);
if (!username || !password) {
  console.error('Usage: node scripts/set-password.js <username> <new password>');
  process.exit(1);
}
if (password.length < 8) {
  console.error('Use at least 8 characters.');
  process.exit(1);
}
const { salt, hash } = hashPassword(password);
const r = db.prepare('UPDATE Users SET PasswordSalt = ?, PasswordHash = ? WHERE Username = ? COLLATE NOCASE').run(salt, hash, username);
if (r.changes === 0) { console.error(`No user named "${username}". Users: chef, owner, clerk, purchaser.`); process.exit(1); }
// Sign that user out everywhere.
db.prepare('DELETE FROM Sessions WHERE UserId = (SELECT UserId FROM Users WHERE Username = ? COLLATE NOCASE)').run(username);
console.log(`Password changed for ${username}.`);
