-- Add fields for user replies after admin clarification
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS reply_text TEXT;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS reply_photos TEXT[];
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS reply_at TIMESTAMPTZ;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS has_admin_reply BOOLEAN DEFAULT FALSE;
