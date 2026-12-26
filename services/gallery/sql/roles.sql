-- Least-privilege database roles for the Traitverse Gallery service.
-- Run after schema.sql as the local migration owner. Never grant SUPERUSER or BYPASSRLS
-- to request-handling roles.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gallery_anon') THEN
    CREATE ROLE gallery_anon NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gallery_user') THEN
    CREATE ROLE gallery_user NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gallery_moderator') THEN
    CREATE ROLE gallery_moderator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;

REVOKE ALL ON TABLE gallery_items, gallery_reports, gallery_moderation_events, gallery_rate_buckets FROM PUBLIC;

-- Anonymous readers: published catalog columns only (no open_report_count or moderation metadata).
GRANT SELECT (
  id, kind, owner_id, title, summary, tags, author_name, license,
  attribution_note, source_item_id, status, payload, payload_bytes,
  content_hash, created_at, updated_at
) ON TABLE gallery_items TO gallery_anon;

-- Authenticated users: read visible rows, insert own pending/initial rows, delete own rows, submit reports.
GRANT SELECT (
  id, kind, owner_id, title, summary, tags, author_name, license,
  attribution_note, source_item_id, status, payload, payload_bytes,
  content_hash, open_report_count, created_at, updated_at
) ON TABLE gallery_items TO gallery_user;

GRANT INSERT (
  id, kind, owner_id, title, summary, tags, author_name, license,
  attribution_note, source_item_id, status, payload, payload_bytes,
  content_hash
) ON TABLE gallery_items TO gallery_user;

GRANT DELETE ON TABLE gallery_items TO gallery_user;

GRANT INSERT (id, item_id, reporter_id, reason, details) ON TABLE gallery_reports TO gallery_user;

-- Moderators: full read on items/reports/audit, scoped status updates, and append-only audit inserts.
GRANT SELECT, DELETE ON TABLE gallery_items TO gallery_moderator;
GRANT UPDATE (status, open_report_count, updated_at) ON TABLE gallery_items TO gallery_moderator;
GRANT SELECT ON TABLE gallery_reports TO gallery_moderator;
GRANT UPDATE (status, resolved_at, resolved_by, resolution_note) ON TABLE gallery_reports TO gallery_moderator;
GRANT SELECT, INSERT ON TABLE gallery_moderation_events TO gallery_moderator;

-- Rate limit buckets are strictly hidden from anon/user/moderator roles.
-- Only a dedicated trusted server connection owner manages gallery_rate_buckets.
REVOKE ALL ON TABLE gallery_rate_buckets FROM gallery_anon, gallery_user, gallery_moderator;

-- Enforce append-only semantics on gallery_moderation_events for moderators.
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE gallery_moderation_events FROM gallery_anon, gallery_user, gallery_moderator;
