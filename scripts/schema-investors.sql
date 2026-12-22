-- investors: who has lent money in the investors' round, and how much.
--
-- Owners edit it in /reporte → Configuración → Inversores. Each investor sees their own loan at /inversores
-- (terms and payment schedule: api/_lib/investors.js). Their password is hashed in kiosk_users, with role 'investor'
-- and mcf_user 'investor:<id>'. AUTOINCREMENT, so a deleted investor's id, and any session left open, is never reused.

CREATE TABLE IF NOT EXISTS investors (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  amount     REAL NOT NULL,                         -- euros lent
  received_on TEXT NOT NULL,                        -- 'YYYY-MM-DD' the money came in, or is expected; prorates the first year
  updated_by TEXT NOT NULL,                         -- the owner who last changed it
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
