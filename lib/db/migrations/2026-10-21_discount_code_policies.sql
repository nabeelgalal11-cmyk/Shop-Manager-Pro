CREATE TABLE IF NOT EXISTS discount_code_policies (
  code text PRIMARY KEY,
  expires_on date,
  redemption_limit integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT discount_code_policies_limit_positive
    CHECK (redemption_limit IS NULL OR redemption_limit > 0)
);
