ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS sms_marketing_consent boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sms_marketing_consent_at timestamptz,
  ADD COLUMN IF NOT EXISTS sms_marketing_consent_source text,
  ADD COLUMN IF NOT EXISTS sms_marketing_opt_out_at timestamptz,
  ADD COLUMN IF NOT EXISTS sms_marketing_opt_out_source text,
  ADD COLUMN IF NOT EXISTS email_marketing_consent boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS email_marketing_consent_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_marketing_consent_source text,
  ADD COLUMN IF NOT EXISTS email_marketing_opt_out boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS email_marketing_opt_out_at timestamptz,
  ADD COLUMN IF NOT EXISTS time_zone text;

CREATE TABLE IF NOT EXISTS outreach_campaigns (
  id serial PRIMARY KEY,
  name text NOT NULL,
  trigger_type text NOT NULL CHECK (trigger_type IN ('service_due', 'appointment', 'declined_work')),
  channel text NOT NULL CHECK (channel IN ('sms', 'email')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'cancelled')),
  offset_minutes integer NOT NULL DEFAULT 0 CHECK (offset_minutes BETWEEN -43200 AND 43200),
  time_zone text NOT NULL,
  send_window_start text NOT NULL DEFAULT '08:00',
  send_window_end text NOT NULL DEFAULT '20:00',
  subject text,
  body text NOT NULL,
  created_by_id integer REFERENCES employees(id) ON DELETE SET NULL,
  approved_by_id integer REFERENCES employees(id) ON DELETE SET NULL,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outreach_campaign_window_check
    CHECK (
      send_window_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      AND send_window_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      AND send_window_start < send_window_end
    )
);

CREATE INDEX IF NOT EXISTS outreach_campaigns_status_idx
  ON outreach_campaigns (status, trigger_type);

CREATE TABLE IF NOT EXISTS outreach_deliveries (
  id serial PRIMARY KEY,
  campaign_id integer NOT NULL REFERENCES outreach_campaigns(id) ON DELETE RESTRICT,
  customer_id integer NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  vehicle_id integer REFERENCES vehicles(id) ON DELETE SET NULL,
  source_type text NOT NULL CHECK (source_type IN ('service_due', 'appointment', 'declined_work')),
  source_id integer NOT NULL,
  event_key text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('sms', 'email')),
  status text NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'sending', 'sent', 'delivered', 'failed', 'suppressed', 'cancelled', 'unknown')),
  scheduled_at timestamptz NOT NULL,
  next_attempt_at timestamptz,
  lease_expires_at timestamptz,
  first_attempt_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  subject_snapshot text,
  body_snapshot text NOT NULL,
  provider_message_id text,
  failure_reason text,
  suppression_reason text,
  sent_at timestamptz,
  delivered_at timestamptz,
  attribution_status text NOT NULL DEFAULT 'unknown' CHECK (attribution_status IN ('unknown', 'response')),
  response_at timestamptz,
  response_message_id integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS outreach_deliveries_event_key_idx
  ON outreach_deliveries (event_key);
CREATE INDEX IF NOT EXISTS outreach_deliveries_due_idx
  ON outreach_deliveries (status, scheduled_at, next_attempt_at);
CREATE INDEX IF NOT EXISTS outreach_deliveries_customer_idx
  ON outreach_deliveries (customer_id, created_at);
CREATE INDEX IF NOT EXISTS outreach_deliveries_campaign_idx
  ON outreach_deliveries (campaign_id, created_at);

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS outreach_delivery_id integer REFERENCES outreach_deliveries(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS messages_outreach_delivery_idx
  ON messages (outreach_delivery_id);

CREATE TABLE IF NOT EXISTS outreach_worker_state (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_started_at timestamptz,
  last_completed_at timestamptz,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO outreach_worker_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

INSERT INTO role_permissions (role, resource, action)
VALUES
  ('admin', 'outreach', 'view'),
  ('admin', 'outreach', 'create'),
  ('admin', 'outreach', 'edit'),
  ('admin', 'outreach', 'delete'),
  ('admin', 'outreach', 'print'),
  ('manager', 'outreach', 'view'),
  ('manager', 'outreach', 'create'),
  ('manager', 'outreach', 'edit'),
  ('advisor', 'outreach', 'view')
ON CONFLICT DO NOTHING;
