-- =============================================
-- Migration: Fix support_requests INSERT for anon JWT key
-- Date: 2026-12-31
-- Issue: INSERT fails for non-admin users (publishable key → anon role, JWT anon → authenticated role)
-- Fix: Create INSERT policy for TO authenticated (covers JWT anon key)
-- =============================================

-- Drop old policies if they exist
DROP POLICY IF EXISTS support_insert_public ON support_requests;
DROP POLICY IF EXISTS support_insert_anon ON support_requests;

-- Create policy for authenticated role (JWT anon key works here)
CREATE POLICY support_insert_authenticated ON support_requests
    FOR INSERT
    TO authenticated
    WITH CHECK (true);
