-- Add fields for client replies, cancellation, and read status
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS client_reply TEXT;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS client_reply_photos TEXT[];
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS client_reply_at TIMESTAMPTZ;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS has_unread_reply BOOLEAN DEFAULT FALSE;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS request_status TEXT DEFAULT 'new';
