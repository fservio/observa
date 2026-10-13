ALTER TABLE cases ADD COLUMN grouping_mode TEXT NOT NULL DEFAULT 'automatic' CHECK (grouping_mode IN ('automatic', 'manual'));
ALTER TABLE cases ADD COLUMN merged_into TEXT REFERENCES cases(id);
ALTER TABLE mentions ADD COLUMN human_reviewed_by TEXT REFERENCES users(id);
ALTER TABLE mentions ADD COLUMN human_reviewed_at TEXT;
