-- Traitverse Gallery PostgreSQL schema (local / optional self-hosted deployment).
-- No paid cloud extensions required. Matches services/gallery/src/limits.mjs bounds.

CREATE TABLE IF NOT EXISTS gallery_items (
  id                text PRIMARY KEY CHECK (id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$'),
  kind              text NOT NULL CHECK (kind IN ('map', 'trait')),
  owner_id          text NOT NULL CHECK (owner_id ~ '^[a-zA-Z0-9][a-zA-Z0-9_.:-]{1,63}$'),
  title             text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 80),
  summary           text NOT NULL DEFAULT '' CHECK (char_length(summary) <= 280),
  tags              text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 6),
  author_name       text NOT NULL CHECK (char_length(btrim(author_name)) BETWEEN 1 AND 48),
  license           text NOT NULL CHECK (license IN ('MIT', 'CC-BY-4.0', 'CC-BY-SA-4.0', 'CC0-1.0', 'All-Rights-Reserved')),
  attribution_note  text CHECK (attribution_note IS NULL OR char_length(attribution_note) <= 240),
  source_item_id    text REFERENCES gallery_items(id) ON DELETE SET NULL,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'hidden', 'removed')),
  payload           jsonb NOT NULL,
  payload_bytes     integer NOT NULL CHECK (
    (kind = 'map' AND payload_bytes BETWEEN 2 AND 262144)
    OR (kind = 'trait' AND payload_bytes BETWEEN 2 AND 8192)
  ),
  content_hash      char(64) NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  open_report_count integer NOT NULL DEFAULT 0 CHECK (open_report_count >= 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gallery_items_payload_size_matches_kind CHECK (
    (kind = 'map' AND octet_length(payload::text) <= 262144)
    OR (kind = 'trait' AND octet_length(payload::text) <= 8192)
  )
);

CREATE INDEX IF NOT EXISTS gallery_items_public_list_idx
  ON gallery_items (status, kind, created_at DESC, id)
  WHERE status = 'published';

CREATE INDEX IF NOT EXISTS gallery_items_owner_idx
  ON gallery_items (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS gallery_items_tags_gin_idx
  ON gallery_items USING gin (tags);

CREATE TABLE IF NOT EXISTS gallery_reports (
  id              text PRIMARY KEY CHECK (id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$'),
  item_id         text NOT NULL REFERENCES gallery_items(id) ON DELETE CASCADE,
  reporter_id     text NOT NULL CHECK (char_length(reporter_id) BETWEEN 2 AND 96),
  reason          text NOT NULL CHECK (reason IN ('spam', 'harassment', 'copyright', 'malicious-payload', 'other')),
  details         text NOT NULL DEFAULT '' CHECK (char_length(details) <= 500),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'actioned')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  resolved_at     timestamptz,
  resolved_by     text,
  resolution_note text NOT NULL DEFAULT '' CHECK (char_length(resolution_note) <= 500)
);

-- Prevent duplicate open reports from the same reporter against the same item.
CREATE UNIQUE INDEX IF NOT EXISTS gallery_reports_one_open_per_reporter_idx
  ON gallery_reports (item_id, reporter_id)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS gallery_reports_queue_idx
  ON gallery_reports (status, created_at DESC);

-- Append-only audit log for publish, delete, quarantine, and moderation events.
CREATE TABLE IF NOT EXISTS gallery_moderation_events (
  id              text PRIMARY KEY CHECK (id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$'),
  actor_id        text NOT NULL CHECK (char_length(actor_id) BETWEEN 2 AND 96),
  actor_role      text NOT NULL CHECK (actor_role IN ('user', 'moderator', 'system')),
  action          text NOT NULL CHECK (char_length(action) BETWEEN 1 AND 48),
  target_type     text NOT NULL CHECK (target_type IN ('item', 'report')),
  target_id       text NOT NULL CHECK (char_length(target_id) BETWEEN 2 AND 64),
  previous_status text,
  next_status     text,
  note            text NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS gallery_moderation_events_time_idx
  ON gallery_moderation_events (created_at DESC);

-- Optional shared fixed-window rate limit buckets for multi-instance deployments.
CREATE TABLE IF NOT EXISTS gallery_rate_buckets (
  bucket_key text PRIMARY KEY CHECK (char_length(bucket_key) BETWEEN 4 AND 128),
  count      integer NOT NULL CHECK (count >= 1),
  reset_at   timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS gallery_rate_buckets_reset_idx
  ON gallery_rate_buckets (reset_at);
