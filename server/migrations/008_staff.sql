-- FD-6: agents become staff with two roles (spec §6.12, §11.1 "Sign-in"). The table keeps its name until FD-22 moves
-- the leads core off it. The env admin is the break-glass owner and has no row here. The password columns are FD-90's.
ALTER TABLE agents ADD COLUMN role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('admin', 'staff'));
ALTER TABLE agents ADD COLUMN title TEXT;
ALTER TABLE agents ADD COLUMN password_hash TEXT;
ALTER TABLE agents ADD COLUMN password_must_change INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN password_failed_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN password_locked_until TEXT;
ALTER TABLE agents ADD COLUMN password_lockouts TEXT NOT NULL DEFAULT '[]';
CREATE UNIQUE INDEX agents_email_unique ON agents (lower(email)) WHERE email IS NOT NULL;
