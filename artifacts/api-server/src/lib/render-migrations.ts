import { pool } from "@workspace/db";
import { logger } from "./logger.js";

const RENDER_SCHEMA_LOCK = 91520260907;

const ESTIMATE_TAX_COLUMN_SQL = [
  `ALTER TABLE estimate_items
     ADD COLUMN IF NOT EXISTS price_includes_tax boolean NOT NULL DEFAULT false`,
  `ALTER TABLE repair_order_work_items
     ADD COLUMN IF NOT EXISTS price_includes_tax boolean NOT NULL DEFAULT false`,
  `ALTER TABLE invoice_items
     ADD COLUMN IF NOT EXISTS price_includes_tax boolean NOT NULL DEFAULT false`,
];

const DISCOUNT_CODE_COLUMN_SQL = [
  `ALTER TABLE estimate_items ADD COLUMN IF NOT EXISTS discount_code text`,
  `ALTER TABLE repair_order_work_items ADD COLUMN IF NOT EXISTS discount_code text`,
  `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS discount_code text`,
  `CREATE TABLE IF NOT EXISTS discount_code_policies (
     code text PRIMARY KEY,
     expires_on date,
     redemption_limit integer,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now(),
     CONSTRAINT discount_code_policies_limit_positive
       CHECK (redemption_limit IS NULL OR redemption_limit > 0)
   )`,
];

const PRICING_RULES_SQL = [
  `ALTER TABLE customer_categories
     ADD COLUMN IF NOT EXISTS minimum_margin_pct numeric(5, 2) NOT NULL DEFAULT 0`,
  `ALTER TABLE estimate_revisions
     ADD COLUMN IF NOT EXISTS pricing_snapshot jsonb,
     ADD COLUMN IF NOT EXISTS margin_override_reason text,
     ADD COLUMN IF NOT EXISTS margin_override_by_id integer REFERENCES employees(id) ON DELETE SET NULL,
     ADD COLUMN IF NOT EXISTS margin_override_at timestamptz`,
  `CREATE TABLE IF NOT EXISTS parts_pricing_rules (
     id serial PRIMARY KEY,
     category_id integer NOT NULL REFERENCES customer_categories(id) ON DELETE CASCADE,
     min_cost numeric(10, 2) NOT NULL DEFAULT 0,
     max_cost_exclusive numeric(10, 2),
     markup_pct numeric(6, 2) NOT NULL,
     minimum_margin_pct numeric(5, 2) NOT NULL DEFAULT 0,
     effective_from date NOT NULL,
     effective_to date,
     created_by_id integer REFERENCES employees(id) ON DELETE SET NULL,
     updated_by_id integer REFERENCES employees(id) ON DELETE SET NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now(),
     CONSTRAINT parts_pricing_rules_cost_range_valid
       CHECK (min_cost >= 0 AND (max_cost_exclusive IS NULL OR max_cost_exclusive > min_cost)),
     CONSTRAINT parts_pricing_rules_rates_valid
       CHECK (markup_pct >= 0 AND minimum_margin_pct BETWEEN 0 AND 100),
     CONSTRAINT parts_pricing_rules_dates_valid
       CHECK (effective_to IS NULL OR effective_to > effective_from)
   )`,
  `CREATE INDEX IF NOT EXISTS parts_pricing_rules_category_dates_idx
     ON parts_pricing_rules (category_id, effective_from, effective_to)`,
  `CREATE TABLE IF NOT EXISTS labor_pricing_rules (
     id serial PRIMARY KEY,
     category_id integer NOT NULL REFERENCES customer_categories(id) ON DELETE CASCADE,
     hourly_rate numeric(10, 2) NOT NULL,
     minimum_margin_pct numeric(5, 2) NOT NULL DEFAULT 0,
     effective_from date NOT NULL,
     effective_to date,
     created_by_id integer REFERENCES employees(id) ON DELETE SET NULL,
     updated_by_id integer REFERENCES employees(id) ON DELETE SET NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now(),
     CONSTRAINT labor_pricing_rules_rates_valid
       CHECK (hourly_rate >= 0 AND minimum_margin_pct BETWEEN 0 AND 100),
     CONSTRAINT labor_pricing_rules_dates_valid
       CHECK (effective_to IS NULL OR effective_to > effective_from)
   )`,
  `CREATE INDEX IF NOT EXISTS labor_pricing_rules_category_dates_idx
     ON labor_pricing_rules (category_id, effective_from, effective_to)`,
];

const SHOP_PROFILE_COLUMN_SQL = [
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS shop_name text`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS address_line1 text`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS address_line2 text`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS city text`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS state text`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS postal_code text`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS phone text`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS email text`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS ein text`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS website text`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS additional_info text`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS production_backup_success_date date`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS production_backup_lock_token text`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS production_backup_lock_date date`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS production_backup_lock_until timestamptz`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS production_backup_last_attempt_at timestamptz`,
  `ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS production_backup_last_error text`,
];

const INVENTORY_FITMENT_COLUMN_SQL = [
  `ALTER TABLE inventory ADD COLUMN IF NOT EXISTS compatible_vehicles text`,
];

const OIL_CHANGE_REMINDER_SQL = [
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS repair_order_id integer REFERENCES repair_orders(id)`,
  `ALTER TABLE reminders ADD COLUMN IF NOT EXISTS label_printed boolean NOT NULL DEFAULT false`,
  `CREATE UNIQUE INDEX IF NOT EXISTS reminders_repair_order_idx ON reminders (repair_order_id)`,
];

const AUTH_STORAGE_SQL = [
  `ALTER TABLE employees ADD COLUMN IF NOT EXISTS auth_version integer NOT NULL DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS auth_sessions (
     sid text PRIMARY KEY,
     sess jsonb NOT NULL,
     expire timestamptz NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS auth_sessions_expire_idx ON auth_sessions (expire)`,
  `CREATE INDEX IF NOT EXISTS auth_sessions_user_id_idx ON auth_sessions ((sess->>'userId'))`,
  `CREATE TABLE IF NOT EXISTS auth_login_attempts (
     ip text PRIMARY KEY,
     attempt_count integer NOT NULL,
     expires_at timestamptz NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS auth_login_attempts_expires_at_idx
     ON auth_login_attempts (expires_at)`,
];

const OPENING_STOCK_PREPARE_SQL = [
  `ALTER TABLE stock_movements
     ADD COLUMN IF NOT EXISTS effective_date date`,
  `ALTER TABLE stock_movements
     ALTER COLUMN effective_date SET DEFAULT CURRENT_DATE`,
  `CREATE TABLE IF NOT EXISTS owner_funding_entries (
     id serial PRIMARY KEY,
     type text NOT NULL CHECK (type IN ('loan', 'contribution', 'repayment')),
     amount numeric(10, 2) NOT NULL CHECK (amount > 0),
     entry_date date NOT NULL,
     description text NOT NULL,
     notes text,
     created_at timestamptz NOT NULL DEFAULT now(),
     created_by_id integer
   )`,
  `CREATE INDEX IF NOT EXISTS owner_funding_entries_entry_date_idx
     ON owner_funding_entries (entry_date, id)`,
];

const DECLINED_WORK_SQL = [
  `DO $$ BEGIN
     CREATE TYPE declined_work_status AS ENUM
       ('open', 'deferred', 'completed_elsewhere', 'superseded', 'closed', 'carried_forward');
   EXCEPTION WHEN duplicate_object THEN NULL;
   END $$`,
  `CREATE TABLE IF NOT EXISTS declined_work_recommendations (
     id serial PRIMARY KEY,
     source_approval_item_id integer NOT NULL REFERENCES estimate_approval_items(id) ON DELETE RESTRICT,
     source_estimate_item_id integer NOT NULL REFERENCES estimate_items(id) ON DELETE RESTRICT,
     source_revision_id integer NOT NULL REFERENCES estimate_revisions(id) ON DELETE RESTRICT,
     source_repair_order_id integer NOT NULL REFERENCES repair_orders(id) ON DELETE RESTRICT,
     customer_id integer NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
     vehicle_id integer NOT NULL REFERENCES vehicles(id) ON DELETE RESTRICT,
     description_snapshot text NOT NULL,
     kind estimate_item_kind NOT NULL,
     original_quantity numeric(14,3) NOT NULL,
     original_unit_price numeric(14,2) NOT NULL,
     original_quoted_amount numeric(14,2) NOT NULL,
      price_includes_tax_snapshot boolean NOT NULL DEFAULT false,
     original_mileage integer,
     declined_at timestamptz NOT NULL,
     priority text NOT NULL DEFAULT 'normal'
       CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
     status declined_work_status NOT NULL DEFAULT 'open',
     assigned_to_id integer REFERENCES employees(id) ON DELETE SET NULL,
     next_follow_up_at timestamptz,
     resolution_note text,
     carried_to_repair_order_id integer REFERENCES repair_orders(id) ON DELETE RESTRICT,
     carried_to_revision_id integer REFERENCES estimate_revisions(id) ON DELETE RESTRICT,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now(),
     CONSTRAINT declined_work_quote_nonnegative CHECK
       (original_quantity > 0 AND original_unit_price >= 0 AND original_quoted_amount >= 0),
     CONSTRAINT declined_work_carry_pair_check CHECK
       ((carried_to_repair_order_id IS NULL) = (carried_to_revision_id IS NULL))
   )`,
  `ALTER TABLE declined_work_recommendations
     ADD COLUMN IF NOT EXISTS price_includes_tax_snapshot boolean NOT NULL DEFAULT false`,
  `CREATE UNIQUE INDEX IF NOT EXISTS declined_work_source_approval_item_unique
     ON declined_work_recommendations (source_approval_item_id)`,
  `CREATE INDEX IF NOT EXISTS declined_work_customer_vehicle_status_idx
     ON declined_work_recommendations (customer_id, vehicle_id, status)`,
  `CREATE INDEX IF NOT EXISTS declined_work_status_followup_idx
     ON declined_work_recommendations (status, next_follow_up_at)`,
  `CREATE INDEX IF NOT EXISTS declined_work_owner_idx
     ON declined_work_recommendations (assigned_to_id, status)`,
  `CREATE TABLE IF NOT EXISTS declined_work_events (
     id serial PRIMARY KEY,
     recommendation_id integer NOT NULL REFERENCES declined_work_recommendations(id) ON DELETE RESTRICT,
     actor_id integer REFERENCES employees(id) ON DELETE SET NULL,
     event_type text NOT NULL CHECK (event_type IN
       ('created', 'updated', 'deferred', 'reopened', 'completed_elsewhere', 'superseded', 'closed', 'carried_forward')),
     payload jsonb NOT NULL DEFAULT '{}'::jsonb,
     occurred_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS declined_work_events_recommendation_idx
     ON declined_work_events (recommendation_id, occurred_at)`,
];

const CUSTOMER_OUTREACH_SQL = [
  `ALTER TABLE customers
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
     ADD COLUMN IF NOT EXISTS time_zone text`,
  `CREATE TABLE IF NOT EXISTS outreach_campaigns (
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
   )`,
  `CREATE INDEX IF NOT EXISTS outreach_campaigns_status_idx
     ON outreach_campaigns (status, trigger_type)`,
  `CREATE TABLE IF NOT EXISTS outreach_deliveries (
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
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS outreach_deliveries_event_key_idx
     ON outreach_deliveries (event_key)`,
  `CREATE INDEX IF NOT EXISTS outreach_deliveries_due_idx
     ON outreach_deliveries (status, scheduled_at, next_attempt_at)`,
  `CREATE INDEX IF NOT EXISTS outreach_deliveries_customer_idx
     ON outreach_deliveries (customer_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS outreach_deliveries_campaign_idx
     ON outreach_deliveries (campaign_id, created_at)`,
  `ALTER TABLE messages
     ADD COLUMN IF NOT EXISTS outreach_delivery_id integer REFERENCES outreach_deliveries(id) ON DELETE SET NULL`,
  `CREATE INDEX IF NOT EXISTS messages_outreach_delivery_idx
     ON messages (outreach_delivery_id)`,
  `CREATE TABLE IF NOT EXISTS outreach_worker_state (
     id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
     last_started_at timestamptz,
     last_completed_at timestamptz,
     last_error text,
     updated_at timestamptz NOT NULL DEFAULT now()
   )`,
  `INSERT INTO outreach_worker_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,
  `INSERT INTO role_permissions (role, resource, action)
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
     ON CONFLICT DO NOTHING`,
];

const APPOINTMENT_BOOKING_SQL = [
  `CREATE TABLE IF NOT EXISTS appointment_resources (
     id serial PRIMARY KEY,
     name text NOT NULL,
     capacity integer NOT NULL DEFAULT 1 CHECK (capacity > 0),
     active boolean NOT NULL DEFAULT true,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS appointment_resources_name_unique
     ON appointment_resources (lower(name))`,
  `CREATE TABLE IF NOT EXISTS appointment_booking_services (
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
   )`,
  `CREATE INDEX IF NOT EXISTS appointment_booking_services_active_sort_idx
     ON appointment_booking_services (active, sort_order, name)`,
  `CREATE TABLE IF NOT EXISTS appointment_booking_settings (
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
   )`,
  `INSERT INTO appointment_booking_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,
  `CREATE TABLE IF NOT EXISTS appointment_booking_holds (
     id serial PRIMARY KEY,
     token_hash text NOT NULL UNIQUE,
     service_id integer NOT NULL REFERENCES appointment_booking_services(id) ON DELETE CASCADE,
     resource_id integer NOT NULL REFERENCES appointment_resources(id) ON DELETE CASCADE,
     scheduled_at timestamptz NOT NULL,
     duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 1440),
     expires_at timestamptz NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS appointment_booking_holds_resource_time_idx
     ON appointment_booking_holds (resource_id, scheduled_at, expires_at)`,
  `CREATE TABLE IF NOT EXISTS appointment_booking_rate_limits (
     id serial PRIMARY KEY,
     ip_hash text NOT NULL,
     scope text NOT NULL,
     window_started_at timestamptz NOT NULL,
     request_count integer NOT NULL DEFAULT 0,
     CONSTRAINT appointment_booking_rate_limits_ip_scope_unique UNIQUE (ip_hash, scope)
   )`,
  `CREATE INDEX IF NOT EXISTS appointment_booking_rate_limits_window_idx
     ON appointment_booking_rate_limits (window_started_at)`,
  `ALTER TABLE appointments
     ADD COLUMN IF NOT EXISTS booking_service_id integer REFERENCES appointment_booking_services(id) ON DELETE SET NULL,
     ADD COLUMN IF NOT EXISTS booking_resource_id integer REFERENCES appointment_resources(id) ON DELETE SET NULL,
     ADD COLUMN IF NOT EXISTS booking_source text NOT NULL DEFAULT 'staff',
     ADD COLUMN IF NOT EXISTS booking_manage_token_hash text,
     ADD COLUMN IF NOT EXISTS booking_manage_token_expires_at timestamptz`,
  `CREATE UNIQUE INDEX IF NOT EXISTS appointments_booking_manage_token_hash_unique
     ON appointments (booking_manage_token_hash)`,
  `CREATE INDEX IF NOT EXISTS appointments_booking_resource_time_idx
     ON appointments (booking_resource_id, scheduled_at, status)`,
];

const OPENING_STOCK_NOT_NULL_CONSTRAINT = "stock_movements_effective_date_not_null_check";
const OPENING_STOCK_BACKFILL_BATCH_SIZE = 100_000;
const OPENING_STOCK_BACKFILL_YIELD_MS = 25;

function isRenderDeployment() {
  return process.env.RENDER === "true" || Boolean(process.env.RENDER_SERVICE_ID);
}

type RenderMigrationClient = {
  query: (text: string, values?: any[]) => Promise<any>;
};

async function withTransaction(
  client: RenderMigrationClient,
  run: () => Promise<void>,
) {
  await client.query("BEGIN");
  try {
    await run();
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

async function runTimedMigrationPhase(phase: string, run: () => Promise<void>) {
  const startedAt = performance.now();
  logger.info({ phase, elapsedMs: 0 }, "Render schema migration phase started");
  try {
    await run();
  } catch (error) {
    logger.error(
      { err: error, phase, elapsedMs: Math.round(performance.now() - startedAt) },
      "Render schema migration phase failed",
    );
    throw error;
  }
  logger.info(
    { phase, elapsedMs: Math.round(performance.now() - startedAt) },
    "Render schema migration phase completed",
  );
}

async function backfillEffectiveDates(client: RenderMigrationClient) {
  // Keep this data rewrite outside the DDL transaction and commit in bounded
  // batches. UPDATE takes ROW EXCLUSIVE (compatible with normal reads and
  // writes), unlike the ACCESS EXCLUSIVE lock from ALTER TABLE.
  let lastUpdatedId = 0;
  let totalRowsUpdated = 0;
  let batch = 0;
  for (;;) {
    batch += 1;
    const batchStartedAt = performance.now();
    logger.info(
      {
        batch,
        batchSize: OPENING_STOCK_BACKFILL_BATCH_SIZE,
        elapsedMs: 0,
      },
      "Render stock movement date backfill batch started",
    );

    let nextLastUpdatedId: number | null = null;
    let rowsUpdated = 0;
    await withTransaction(client, async () => {
      const result = await client.query(
        `WITH batch AS (
           SELECT id
           FROM stock_movements
           WHERE id > $1 AND effective_date IS NULL
           ORDER BY id
           LIMIT $2
           FOR UPDATE
         ),
         updated AS (
           UPDATE stock_movements AS sm
           SET effective_date = sm.created_at::date
           FROM batch
           WHERE sm.id = batch.id
           RETURNING sm.id
         )
         SELECT max(id) AS last_id, count(*)::text AS row_count
         FROM updated`,
        [lastUpdatedId, OPENING_STOCK_BACKFILL_BATCH_SIZE],
      );
      rowsUpdated = Number(result.rows[0]?.row_count ?? 0);
      if (rowsUpdated > 0) {
        nextLastUpdatedId = result.rows[0].last_id;
      }
    });
    totalRowsUpdated += rowsUpdated;
    logger.info(
      {
        batch,
        rowsUpdated,
        totalRowsUpdated,
        elapsedMs: Math.round(performance.now() - batchStartedAt),
      },
      "Render stock movement date backfill batch completed",
    );
    if (nextLastUpdatedId === null) break;
    lastUpdatedId = nextLastUpdatedId;
    // Leave brief windows for other database sessions between write batches.
    await client.query(`SELECT pg_sleep(${OPENING_STOCK_BACKFILL_YIELD_MS / 1000})`);
  }
}

async function ensureEffectiveDateNotNull(client: RenderMigrationClient) {
  await withTransaction(client, async () => {
    const existingConstraint = await client.query(
      `SELECT 1
       FROM pg_constraint
       WHERE conrelid = 'stock_movements'::regclass
         AND conname = $1`,
      [OPENING_STOCK_NOT_NULL_CONSTRAINT],
    );
    if (existingConstraint.rowCount === 0) {
      await client.query(
        `ALTER TABLE stock_movements
         ADD CONSTRAINT ${OPENING_STOCK_NOT_NULL_CONSTRAINT}
         CHECK (effective_date IS NOT NULL) NOT VALID`,
      );
    }
  });

  // PostgreSQL validates a CHECK constraint with a lock that permits normal
  // reads and writes. Keeping this scan outside the DDL transaction avoids
  // holding an ACCESS EXCLUSIVE lock while a large movement table is scanned.
  await client.query(
    `ALTER TABLE stock_movements
     VALIDATE CONSTRAINT ${OPENING_STOCK_NOT_NULL_CONSTRAINT}`,
  );

  await withTransaction(client, async () => {
    await client.query(
      `ALTER TABLE stock_movements
       ALTER COLUMN effective_date SET NOT NULL`,
    );
    await client.query(
      `ALTER TABLE stock_movements
       DROP CONSTRAINT ${OPENING_STOCK_NOT_NULL_CONSTRAINT}`,
    );
  });
}

async function insertOpeningStockMovements(client: RenderMigrationClient) {
  await withTransaction(client, async () => {
    // Prevent a concurrent legacy writer from adding the first movement for
    // an item between the existence check and opening-row insert. SHARE still
    // permits reads; only stock-movement writers pause for this short step.
    await client.query("LOCK TABLE stock_movements IN SHARE MODE");
    await client.query(
      `INSERT INTO stock_movements
         (inventory_id, delta, reason, reference_table, reference_id, unit_cost, notes, effective_date, created_at)
       SELECT i.id, i.quantity, 'opening_balance', 'inventory', i.id, i.cost_price,
              'Opening stock carried forward from inventory record', i.created_at::date, i.created_at
       FROM inventory i
       WHERE i.quantity > 0
         AND NOT EXISTS (
           SELECT 1 FROM stock_movements sm WHERE sm.inventory_id = i.id
         )`,
    );
  });
}

/**
 * Render's free service does not provide a separate migration phase. Keep this
 * narrowly scoped to additive changes that must already exist in the
 * application schema, and only run it on Render deployments.
 */
export async function runRenderSchemaMigrations() {
  if (!isRenderDeployment() || process.env.NODE_ENV === "test") return;

  const client = await pool.connect();
  let advisoryLockAcquired = false;
  try {
    // Keep migration runs from multiple starting instances serialized even
    // though the large data backfill now commits in bounded batches.
    await client.query("SELECT pg_advisory_lock($1)", [RENDER_SCHEMA_LOCK]);
    advisoryLockAcquired = true;

    await runTimedMigrationPhase("schema preparation", async () => {
      await withTransaction(client, async () => {
        for (const statement of [
          ...ESTIMATE_TAX_COLUMN_SQL,
          ...DISCOUNT_CODE_COLUMN_SQL,
          ...PRICING_RULES_SQL,
          ...SHOP_PROFILE_COLUMN_SQL,
          ...INVENTORY_FITMENT_COLUMN_SQL,
          ...AUTH_STORAGE_SQL,
          ...OIL_CHANGE_REMINDER_SQL,
          ...OPENING_STOCK_PREPARE_SQL,
          ...DECLINED_WORK_SQL,
          ...CUSTOMER_OUTREACH_SQL,
          ...APPOINTMENT_BOOKING_SQL,
        ]) {
          await client.query(statement);
        }
      });
    });

    await runTimedMigrationPhase("effective-date backfill", () =>
      backfillEffectiveDates(client),
    );
    await runTimedMigrationPhase("effective-date constraint", () =>
      ensureEffectiveDateNotNull(client),
    );
    await runTimedMigrationPhase("opening-stock movements", () =>
      insertOpeningStockMovements(client),
    );
    logger.info("Render schema migrations verified");
  } catch (error) {
    logger.error({ err: error }, "Render schema migration failed");
    throw error;
  } finally {
    if (advisoryLockAcquired) {
      await client.query("SELECT pg_advisory_unlock($1)", [RENDER_SCHEMA_LOCK]).catch(() => undefined);
    }
    client.release();
  }
}