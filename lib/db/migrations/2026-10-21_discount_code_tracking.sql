ALTER TABLE estimate_items
  ADD COLUMN IF NOT EXISTS discount_code text;

ALTER TABLE repair_order_work_items
  ADD COLUMN IF NOT EXISTS discount_code text;

ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS discount_code text;
