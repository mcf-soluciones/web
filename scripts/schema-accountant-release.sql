-- accountant_release: how far the accountant may see.
--
-- An owner sets "Liberado hasta" in /reporte → Configuración. The accountant sees that month and every one before
-- it; later months answer "en progreso" (api/_lib/accountant-release.js). Each change adds a row, so the newest row
-- is the current value and the rest are its history. No row means nothing is released.

CREATE TABLE IF NOT EXISTS accountant_release (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  released_through TEXT NOT NULL,                     -- 'YYYY-MM'
  set_by           TEXT NOT NULL,                     -- the owner who set it
  set_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Starting point, 2026-12: everything through November 2026 is released, December is in progress.
-- Only when the table is empty, so re-running never moves the value back.
INSERT INTO accountant_release (released_through, set_by)
SELECT '2026-11', 'setup' WHERE NOT EXISTS (SELECT 1 FROM accountant_release);
