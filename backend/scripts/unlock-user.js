// node scripts/unlock-user.js <username> — lifts a sign-in lock (5 wrong passwords lock an account
// for 30 minutes) without changing anything else: the password, role and unit stay as they are.
// To set the Admin's password from .env instead, use scripts/reset-admin.js.
require('dotenv').config();
const db = require('../src/db');

(async () => {
  const username = String(process.argv[2] || process.env.ADMIN_USERNAME || 'admin').trim();
  const { rows } = await db.query(
    `UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = now()
      WHERE LOWER(username) = LOWER($1)
      RETURNING username, role, is_active`,
    [username],
  );
  if (!rows.length) {
    console.log(`No account "${username}" in database ${process.env.PGDATABASE} on ${process.env.PGHOST}.`);
  } else {
    const u = rows[0];
    console.log(`"${u.username}" (${u.role}) unlocked — the password is unchanged.${u.is_active ? '' : ' Note: this account is deactivated; an Admin must activate it.'}`);
  }
  await db.pool.end();
})().catch(async (err) => {
  console.error('Unlock failed:', err.message);
  await db.pool.end().catch(() => {});
  process.exit(1);
});
