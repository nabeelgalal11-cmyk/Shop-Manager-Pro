CREATE TABLE IF NOT EXISTS appointment_resources (
  id serial PRIMARY KEY,
  name text NOT NULL,
  capacity integer NOT NULL DEFAULT 1 CHECK (capacity > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS appointment_resources_name_unique
  ON appointment_resources (lower(name));

CREATE TABLE IF NOT EXISTS appointment_booking_services (
  id serial PRIMARY KEY,
  resource_id integer NOT NULL REFERENCES appointment_resources(id) ON DELETE RESTRICT,
  name text NOT NULL,
  description text,
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 1440),
  is_public boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS appointment_booking_services_active_sort_idx
  ON appointment_booking_services (active, sort_order, name);

CREATE TABLE IF NOT EXISTS appointment_booking_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  time_zone text NOT NULL DEFAULT 'America/New_York',
  working_hours jsonb NOT NULL DEFAULT '{
    "monday":[{"start":"09:00","end":"17:00"}],
    "tuesday":[{"start":"09:00","end":"17:00"}],
    "wednesday":[{"start":"09:00","end":"17:00"}],
    "thursday":[{"start":"09:00","end":"17:00"}],
    "friday":[{"start":"09:00","end":"17:00"}],
    "saturday":[],
    "sunday":[]
  }'::jsonb,
  holidays jsonb NOT NULL DEFAULT '[]'::jsonb,
  minimum_lead_minutes integer NOT NULL DEFAULT 120 CHECK (minimum_lead_minutes >= 0),
  maximum_days_ahead integer NOT NULL DEFAULT 60 CHECK (maximum_days_ahead BETWEEN 1 AND 180),
  slot_interval_minutes integer NOT NULL DEFAULT 30 CHECK (slot_interval_minutes IN (15, 30, 60)),
  hold_minutes integer NOT NULL DEFAULT 5 CHECK (hold_minutes BETWEEN 1 AND 30),
  confirmation_policy text NOT NULL DEFAULT 'request' CHECK (confirmation_policy IN ('request', 'confirm')),
  default_resource_id integer REFERENCES appointment_resources(id) ON DELETE SET NULL,
  updated_by_id integer REFERENCES employees(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO appointment_booking_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS appointment_booking_holds (
  id serial PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  service_id integer NOT NULL REFERENCES appointment_booking_services(id) ON DELETE CASCADE,
  resource_id integer NOT NULL REFERENCES appointment_resources(id) ON DELETE CASCADE,
  scheduled_at timestamptz NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 1440),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS appointment_booking_holds_resource_time_idx
  ON appointment_booking_holds (resource_id, scheduled_at, expires_at);

CREATE TABLE IF NOT EXISTS appointment_booking_rate_limits (
  id serial PRIMARY KEY,
  ip_hash text NOT NULL,
  scope text NOT NULL,
  window_started_at timestamptz NOT NULL,
  request_count integer NOT NULL DEFAULT 0,
  CONSTRAINT appointment_booking_rate_limits_ip_scope_unique UNIQUE (ip_hash, scope)
);
CREATE INDEX IF NOT EXISTS appointment_booking_rate_limits_window_idx
  ON appointment_booking_rate_limits (window_started_at);

ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS booking_service_id integer REFERENCES appointment_booking_services(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS booking_resource_id integer REFERENCES appointment_resources(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS booking_source text NOT NULL DEFAULT 'staff',
  ADD COLUMN IF NOT EXISTS booking_manage_token_hash text,
  ADD COLUMN IF NOT EXISTS booking_manage_token_expires_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS appointments_booking_manage_token_hash_unique
  ON appointments (booking_manage_token_hash);
CREATE INDEX IF NOT EXISTS appointments_booking_resource_time_idx
  ON appointments (booking_resource_id, scheduled_at, status);
