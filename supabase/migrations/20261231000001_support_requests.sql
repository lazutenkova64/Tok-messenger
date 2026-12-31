-- =============================================
-- Migration: Support requests table
-- Date: 2026-12-31
-- Purpose:
--   Store user support requests with photos, status, and admin management
-- =============================================

CREATE TABLE IF NOT EXISTS support_requests (
    id BIGSERIAL PRIMARY KEY,
    topic TEXT NOT NULL DEFAULT 'question',
    text TEXT,
    telegram TEXT,
    photos TEXT[] DEFAULT ARRAY[]::TEXT[],
    user_id UUID NOT NULL,
    username TEXT NOT NULL,
    handle TEXT NOT NULL DEFAULT '',
    email TEXT,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_progress', 'done')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes for fast queries
CREATE INDEX IF NOT EXISTS idx_support_requests_status ON support_requests(status);
CREATE INDEX IF NOT EXISTS idx_support_requests_created_at ON support_requests(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_requests_user_id ON support_requests(user_id);

-- Auto-update updated_at on row update
CREATE OR REPLACE FUNCTION update_support_requests_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_support_requests_updated_at
    BEFORE UPDATE ON support_requests
    FOR EACH ROW
    EXECUTE FUNCTION update_support_requests_updated_at();

-- RLS: anyone can INSERT (the form), only admins can SELECT/UPDATE/DELETE
ALTER TABLE support_requests ENABLE ROW LEVEL SECURITY;

-- ANYONE can INSERT (public + authenticated) — form submission doesn't need JWT
CREATE POLICY support_insert_public ON support_requests
    FOR INSERT
    TO public
    WITH CHECK (true);

-- Only admins can read all requests
CREATE POLICY support_read_admin ON support_requests
    FOR SELECT
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM profiles p
            WHERE p.id = auth.uid() AND p.is_admin = true
        )
    );

-- Only admins can update/delete requests
CREATE POLICY support_update_admin ON support_requests
    FOR UPDATE
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM profiles p
            WHERE p.id = auth.uid() AND p.is_admin = true
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM profiles p
            WHERE p.id = auth.uid() AND p.is_admin = true
        )
    );

CREATE POLICY support_delete_admin ON support_requests
    FOR DELETE
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM profiles p
            WHERE p.id = auth.uid() AND p.is_admin = true
        )
    );
