-- Create support_request_messages table for conversation thread
-- This is the correct table for support request conversations (NOT support_messages)

CREATE TABLE IF NOT EXISTS support_request_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID NOT NULL REFERENCES support_requests(id) ON DELETE CASCADE,
    sender TEXT NOT NULL CHECK (sender IN ('admin', 'client')),
    text TEXT,
    photos JSONB DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Index for faster queries
CREATE INDEX IF NOT EXISTS idx_support_request_messages_request ON support_request_messages(request_id);
CREATE INDEX IF NOT EXISTS idx_support_request_messages_created ON support_request_messages(created_at);

-- RLS policies
ALTER TABLE support_request_messages ENABLE ROW LEVEL SECURITY;

-- Allow authenticated users to insert messages
CREATE POLICY support_request_messages_insert ON support_request_messages
    FOR INSERT
    TO authenticated
    WITH CHECK (true);

-- Allow users to select their own request messages
CREATE POLICY support_request_messages_select_own ON support_request_messages
    FOR SELECT
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM support_requests sr
            WHERE sr.id = support_request_messages.request_id
            AND sr.user_id = auth.uid()
        )
    );

-- Allow admins to select all messages
CREATE POLICY support_request_messages_select_admin ON support_request_messages
    FOR SELECT
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM profiles p
            WHERE p.id = auth.uid() AND p.is_admin = true
        )
    );
