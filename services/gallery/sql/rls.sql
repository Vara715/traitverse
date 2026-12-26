-- Row-Level Security (RLS) policies for Traitverse Gallery.
-- Assumes the request transaction sets:
--   SELECT set_config('app.user_id', '<authenticated-user-id>', true);
--   SELECT set_config('app.role', '<user|moderator>', true);
--   SELECT set_config('app.initial_status', '<pending|published>', true); -- optional, defaults to 'pending'
-- Missing/empty settings fail closed to anonymous read-only access.

ALTER TABLE gallery_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE gallery_items FORCE ROW LEVEL SECURITY;

ALTER TABLE gallery_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE gallery_reports FORCE ROW LEVEL SECURITY;

ALTER TABLE gallery_moderation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE gallery_moderation_events FORCE ROW LEVEL SECURITY;

ALTER TABLE gallery_rate_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE gallery_rate_buckets FORCE ROW LEVEL SECURITY;

-- gallery_items: SELECT
DROP POLICY IF EXISTS gallery_items_anon_select ON gallery_items;
CREATE POLICY gallery_items_anon_select ON gallery_items
  FOR SELECT TO gallery_anon
  USING (status = 'published');

DROP POLICY IF EXISTS gallery_items_user_select ON gallery_items;
CREATE POLICY gallery_items_user_select ON gallery_items
  FOR SELECT TO gallery_user
  USING (
    status = 'published'
    OR (
      owner_id = NULLIF(current_setting('app.user_id', true), '')
      AND status <> 'removed'
    )
  );

DROP POLICY IF EXISTS gallery_items_moderator_select ON gallery_items;
CREATE POLICY gallery_items_moderator_select ON gallery_items
  FOR SELECT TO gallery_moderator
  USING (NULLIF(current_setting('app.role', true), '') = 'moderator');

-- gallery_items: INSERT (force owner_id to caller and constrain initial status)
DROP POLICY IF EXISTS gallery_items_user_insert ON gallery_items;
CREATE POLICY gallery_items_user_insert ON gallery_items
  FOR INSERT TO gallery_user
  WITH CHECK (
    owner_id = NULLIF(current_setting('app.user_id', true), '')
    AND status = COALESCE(NULLIF(current_setting('app.initial_status', true), ''), 'pending')
    AND status IN ('pending', 'published')
  );

-- gallery_items: UPDATE (moderators only; users cannot self-approve)
DROP POLICY IF EXISTS gallery_items_moderator_update ON gallery_items;
CREATE POLICY gallery_items_moderator_update ON gallery_items
  FOR UPDATE TO gallery_moderator
  USING (NULLIF(current_setting('app.role', true), '') = 'moderator')
  WITH CHECK (
    NULLIF(current_setting('app.role', true), '') = 'moderator'
    AND status IN ('pending', 'published', 'hidden', 'removed')
  );

-- gallery_items: DELETE (owner or moderator)
DROP POLICY IF EXISTS gallery_items_user_delete ON gallery_items;
CREATE POLICY gallery_items_user_delete ON gallery_items
  FOR DELETE TO gallery_user
  USING (owner_id = NULLIF(current_setting('app.user_id', true), ''));

DROP POLICY IF EXISTS gallery_items_moderator_delete ON gallery_items;
CREATE POLICY gallery_items_moderator_delete ON gallery_items
  FOR DELETE TO gallery_moderator
  USING (NULLIF(current_setting('app.role', true), '') = 'moderator');

-- gallery_reports: INSERT by authenticated users for visible items only
DROP POLICY IF EXISTS gallery_reports_user_insert ON gallery_reports;
CREATE POLICY gallery_reports_user_insert ON gallery_reports
  FOR INSERT TO gallery_user
  WITH CHECK (
    reporter_id = NULLIF(current_setting('app.user_id', true), '')
    AND status = 'open'
    AND EXISTS (
      SELECT 1 FROM gallery_items i
      WHERE i.id = gallery_reports.item_id
        AND (
          i.status = 'published'
          OR (i.owner_id = NULLIF(current_setting('app.user_id', true), '') AND i.status <> 'removed')
        )
    )
  );

-- gallery_reports: SELECT and UPDATE restricted to moderators
DROP POLICY IF EXISTS gallery_reports_moderator_select ON gallery_reports;
CREATE POLICY gallery_reports_moderator_select ON gallery_reports
  FOR SELECT TO gallery_moderator
  USING (NULLIF(current_setting('app.role', true), '') = 'moderator');

DROP POLICY IF EXISTS gallery_reports_moderator_update ON gallery_reports;
CREATE POLICY gallery_reports_moderator_update ON gallery_reports
  FOR UPDATE TO gallery_moderator
  USING (NULLIF(current_setting('app.role', true), '') = 'moderator')
  WITH CHECK (
    NULLIF(current_setting('app.role', true), '') = 'moderator'
    AND status IN ('open', 'dismissed', 'actioned')
  );

-- gallery_moderation_events: SELECT and INSERT restricted to moderators (append-only)
DROP POLICY IF EXISTS gallery_audit_moderator_select ON gallery_moderation_events;
CREATE POLICY gallery_audit_moderator_select ON gallery_moderation_events
  FOR SELECT TO gallery_moderator
  USING (NULLIF(current_setting('app.role', true), '') = 'moderator');

DROP POLICY IF EXISTS gallery_audit_moderator_insert ON gallery_moderation_events;
CREATE POLICY gallery_audit_moderator_insert ON gallery_moderation_events
  FOR INSERT TO gallery_moderator
  WITH CHECK (
    NULLIF(current_setting('app.role', true), '') = 'moderator'
    AND actor_id = NULLIF(current_setting('app.user_id', true), '')
  );

-- gallery_rate_buckets: deny all access for non-owner roles
DROP POLICY IF EXISTS gallery_rate_buckets_deny_all ON gallery_rate_buckets;
CREATE POLICY gallery_rate_buckets_deny_all ON gallery_rate_buckets
  FOR ALL TO gallery_anon, gallery_user, gallery_moderator
  USING (false)
  WITH CHECK (false);
