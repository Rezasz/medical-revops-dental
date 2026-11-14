-- FD-102: demo history for Growth. The generator (FD-78's) also writes past website, ads, content and social activity,
-- and flags it in these nine tables, as 052 flags its five: the "Includes demo history" note counts it and the demo
-- reset tells it from live rows. A row that hangs on a flagged conversation by a NOT NULL key needs no flag of its own
-- (`social_threads` is one). Live code never sets it: the default is 0.

ALTER TABLE site_daily              ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
ALTER TABLE attributions            ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
ALTER TABLE booking_holds           ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
ALTER TABLE web_requests            ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
ALTER TABLE form_submissions        ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
ALTER TABLE ad_leads                ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
ALTER TABLE content_items           ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
ALTER TABLE social_posts            ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
ALTER TABLE content_automation_runs ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));

-- Partial indexes over the flagged rows only, on each table's own time column (the notice and the reset read by it).
CREATE INDEX site_daily_demo_day ON site_daily (day) WHERE demo = 1;
CREATE INDEX attributions_demo_created ON attributions (created_at) WHERE demo = 1;
CREATE INDEX booking_holds_demo_created ON booking_holds (created_at) WHERE demo = 1;
CREATE INDEX web_requests_demo_created ON web_requests (created_at) WHERE demo = 1;
CREATE INDEX form_submissions_demo_created ON form_submissions (created_at) WHERE demo = 1;
CREATE INDEX ad_leads_demo_received ON ad_leads (received_at) WHERE demo = 1;
CREATE INDEX content_items_demo_created ON content_items (created_at) WHERE demo = 1;
CREATE INDEX social_posts_demo_updated ON social_posts (updated_at) WHERE demo = 1;
CREATE INDEX content_automation_runs_demo_created ON content_automation_runs (created_at) WHERE demo = 1;
