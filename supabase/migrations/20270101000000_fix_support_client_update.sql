-- =============================================
-- Migration: Fix support_requests client UPDATE (cancel/delete)
-- Date: 2027-01-01
-- Issues fixed:
--   1. CHECK constraint missing 'cancelled' and 'deleted' statuses
--      → PATCH from client throws 400 Bad Request
--   2. No UPDATE policy for clients
--      → PATCH from client throws 403 RLS denied
-- =============================================

-- 1. Fix CHECK constraint — add 'cancelled' and 'deleted' to allowed values
ALTER TABLE support_requests
    DROP CONSTRAINT IF EXISTS support_requests_status_check;

ALTER TABLE support_requests
    ADD CONSTRAINT support_requests_status_check
    CHECK (status IN ('new', 'in_progress', 'done', 'cancelled', 'deleted'));

-- 2. Create UPDATE policy for clients (own requests only)
DROP POLICY IF EXISTS "support_update_client" ON support_requests;

CREATE POLICY "support_update_client"
    ON support_requests
    FOR UPDATE
    TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());

-- 3. Create DELETE policy for clients (own requests only)
DROP POLICY IF EXISTS "support_delete_client" ON support_requests;

CREATE POLICY "support_delete_client"
    ON support_requests
    FOR DELETE
    TO authenticated
    USING (user_id = auth.uid());
