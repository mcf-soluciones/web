-- gastos.movement_id: the gasto's own movements row, the one that puts it in Hub balances.
--
-- A positive id is kept in step with the gasto by api/_lib/gasto-movement.js when the gasto is edited,
-- duplicated or deleted. 0 means the gasto has no movement on purpose (nobody paid it, or it is Mexico's).
-- NULL means not known: an older row whose movement could not be matched for certain, left alone.
-- scripts/run-schema-gastos-movement-link.js adds the column and links the rows it can.
ALTER TABLE gastos ADD COLUMN movement_id INTEGER;
