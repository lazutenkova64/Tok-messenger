-- Fix support_messages table: ensure photos column exists
-- Run this in Supabase SQL Editor if you get 400 errors

-- Drop and recreate support_messages with correct schema
DROP TABLE IF EXISTS support_messages CASCADE;

CREATE TABLE support_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID NOT NULL REFERENCES support_requests(id) ON DELETE CASCADE,
    sender TEXT NOT NULL CHECK (sender IN ('admin', 'client')),
    text TEXT,
    photos TEXT[],
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Index for faster queries
CREATE INDEX idx_support_messages_request ON support_messages(request_id);
CREATE INDEX idx_support_messages_created ON support_messages(created_at);

-- Ensure support_requests columns exist
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS client_reply TEXT;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS client_reply_photos TEXT[];
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS client_replied_at TIMESTAMPTZ;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS has_unread_reply BOOLEAN DEFAULT FALSE;
