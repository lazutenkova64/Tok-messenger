-- =============================================
-- Migration: Fix support_requests INSERT policy
-- Date: 2026-12-31
-- Issue: 401/403 for authenticated users — INSERT policy uses TO public
-- Fix: Change TO public → TO authenticated (works for logged-in users)
-- =============================================

-- Drop the old policy
DROP POLICY IF EXISTS support_insert_public ON support_requests;

-- Create new policy: allows ANY authenticated user to INSERT
CREATE POLICY support_insert_authenticated ON support_requests
    FOR INSERT
    TO authenticated
    WITH CHECK (true);
