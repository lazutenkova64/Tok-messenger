-- =============================================
-- Migration: Fix reactions duplicates
-- Date: 2026-12-31
-- Purpose:
--   1. Remove existing duplicate reactions (keep the newest per message_id + user_id + emoji)
--   2. Add unique index to prevent future duplicates
-- =============================================

-- Step 1: Remove duplicate rows, keeping the newest (highest id / latest created_at) per (message_id, user_id, emoji)
DELETE FROM reactions
WHERE id NOT IN (
    SELECT MAX(id)
    FROM reactions
    GROUP BY message_id, user_id, emoji
);

-- Step 2: Create unique index to prevent future duplicates
CREATE UNIQUE INDEX IF NOT EXISTS idx_reactions_unique ON reactions (message_id, user_id, emoji);
