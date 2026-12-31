-- Add admin_reply and resolved_at fields to support_requests
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS admin_reply TEXT;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;
