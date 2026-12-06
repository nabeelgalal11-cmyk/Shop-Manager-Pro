ALTER TABLE customer_categories
  ADD COLUMN IF NOT EXISTS minimum_margin_pct numeric(5, 2) NOT NULL DEFAULT 0;

ALTER TABLE estimate_revisions
  ADD COLUMN IF NOT EXISTS pricing_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS margin_override_reason text,
  ADD COLUMN IF NOT EXISTS margin_override_by_id integer REFERENCES employees(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS margin_override_at timestamptz;

CREATE TABLE IF NOT EXISTS parts_pricing_rules (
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
);

CREATE INDEX IF NOT EXISTS parts_pricing_rules_category_dates_idx
  ON parts_pricing_rules (category_id, effective_from, effective_to);

CREATE TABLE IF NOT EXISTS labor_pricing_rules (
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
);

CREATE INDEX IF NOT EXISTS labor_pricing_rules_category_dates_idx
  ON labor_pricing_rules (category_id, effective_from, effective_to);
