ALTER TABLE live_sessions ADD COLUMN queue_counter INTEGER NOT NULL DEFAULT 0;
ALTER TABLE live_sessions ADD COLUMN paused_at TEXT;
ALTER TABLE live_sessions ADD COLUMN overlay_token TEXT;

ALTER TABLE bookings ADD COLUMN discount_satang INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN promotion_code TEXT;
ALTER TABLE bookings ADD COLUMN updated_at TEXT;
ALTER TABLE bookings ADD COLUMN cancelled_at TEXT;

ALTER TABLE payments ADD COLUMN uploaded_at TEXT;
ALTER TABLE payments ADD COLUMN verified_at TEXT;
ALTER TABLE payments ADD COLUMN rejection_reason TEXT;
ALTER TABLE payments ADD COLUMN qr_image_object_key TEXT;

ALTER TABLE queue_tickets ADD COLUMN note TEXT;

UPDATE live_sessions
SET queue_counter = COALESCE((
  SELECT MAX(queue_sequence) FROM queue_tickets
  WHERE queue_tickets.live_session_id = live_sessions.id
), 0);

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TEXT
);

CREATE TABLE IF NOT EXISTS promotions (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  discount_type TEXT NOT NULL CHECK (discount_type IN ('PERCENT','FIXED')),
  discount_value INTEGER NOT NULL CHECK (discount_value > 0),
  starts_at TEXT,
  ends_at TEXT,
  usage_limit INTEGER,
  uses INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_provider_reference
ON payments(provider_reference)
WHERE provider_reference IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_admin_sessions_expiry ON admin_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_promotions_active ON promotions(is_active, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_customers_tiktok ON customers(tiktok_username COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_queue_paid_order
ON queue_tickets(live_session_id, status, queue_sequence);
