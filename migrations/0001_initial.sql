PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_satang INTEGER NOT NULL DEFAULT 0 CHECK (price_satang >= 0),
  duration_minutes INTEGER NOT NULL DEFAULT 10,
  is_free INTEGER NOT NULL DEFAULT 0 CHECK (is_free IN (0,1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS live_sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  tiktok_handle TEXT NOT NULL,
  live_url TEXT,
  starts_at TEXT NOT NULL,
  booking_closes_at TEXT,
  max_queue INTEGER,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('DRAFT','OPEN','LIVE','CLOSED','ENDED')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  tiktok_username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  phone TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  booking_no TEXT NOT NULL UNIQUE,
  live_session_id TEXT NOT NULL REFERENCES live_sessions(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  service_id TEXT NOT NULL REFERENCES services(id),
  service_name_snapshot TEXT NOT NULL,
  price_satang INTEGER NOT NULL CHECK (price_satang >= 0),
  question TEXT NOT NULL,
  allow_live_reading INTEGER NOT NULL DEFAULT 1 CHECK (allow_live_reading IN (0,1)),
  status TEXT NOT NULL DEFAULT 'PENDING_PAYMENT' CHECK (status IN ('PENDING_PAYMENT','VERIFYING','PAID','CANCELLED','EXPIRED','COMPLETED')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  paid_at TEXT,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  amount_satang INTEGER NOT NULL CHECK (amount_satang >= 0),
  provider TEXT NOT NULL DEFAULT 'THUNDER',
  provider_reference TEXT,
  qr_payload TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','VERIFYING','PAID','FAILED','DUPLICATE','REJECTED')),
  slip_object_key TEXT,
  verification_result_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  paid_at TEXT
);

CREATE TABLE IF NOT EXISTS queue_tickets (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL UNIQUE REFERENCES bookings(id),
  live_session_id TEXT NOT NULL REFERENCES live_sessions(id),
  ticket_no TEXT NOT NULL,
  queue_sequence INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING','CALLED','IN_PROGRESS','COMPLETED','SKIPPED','NO_SHOW','CANCELLED')),
  called_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(live_session_id, ticket_no),
  UNIQUE(live_session_id, queue_sequence)
);

CREATE TABLE IF NOT EXISTS queue_events (
  id TEXT PRIMARY KEY,
  queue_ticket_id TEXT NOT NULL REFERENCES queue_tickets(id),
  event_type TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'operator',
  metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_bookings_session_status ON bookings(live_session_id, status);
CREATE INDEX IF NOT EXISTS idx_queue_session_status_seq ON queue_tickets(live_session_id, status, queue_sequence);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
CREATE INDEX IF NOT EXISTS idx_bookings_paid_at ON bookings(paid_at);
