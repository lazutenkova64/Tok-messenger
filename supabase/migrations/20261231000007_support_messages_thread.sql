-- Ensure all support_requests columns exist
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS client_reply TEXT;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS client_reply_photos TEXT[];
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS client_replied_at TIMESTAMPTZ;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS has_unread_reply BOOLEAN DEFAULT FALSE;

-- Create support_messages table for conversation thread
CREATE TABLE IF NOT EXISTS support_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID NOT NULL REFERENCES support_requests(id) ON DELETE CASCADE,
    sender TEXT NOT NULL CHECK (sender IN ('admin', 'client')),
    text TEXT,
    photos TEXT[],
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Index for faster queries
CREATE INDEX IF NOT EXISTS idx_support_messages_request ON support_messages(request_id);
CREATE INDEX IF NOT EXISTS idx_support_messages_created ON support_messages(created_at);
