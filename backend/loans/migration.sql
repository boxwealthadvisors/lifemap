-- Explicit opt-in migration. Run once on a backed-up isolated copy, with the existing LifeMap schema.
-- The two legacy principal columns stay authoritative. No legacy row, date or amount is rewritten.
BEGIN;
ALTER TABLE financial_loan
  ADD COLUMN IF NOT EXISTS rai_version INTEGER NOT NULL DEFAULT 1 CHECK (rai_version > 0),
  ADD COLUMN IF NOT EXISTS rai_status TEXT NOT NULL DEFAULT 'current' CHECK (rai_status IN ('current','closed')),
  ADD COLUMN IF NOT EXISTS rai_archived BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rai_fields JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(rai_fields) = 'object'),
  ADD COLUMN IF NOT EXISTS rai_origin INTEGER REFERENCES planned_loan(id) DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX IF NOT EXISTS loan_conversion_once ON financial_loan(rai_origin) WHERE rai_origin IS NOT NULL;
ALTER TABLE planned_loan
  ADD COLUMN IF NOT EXISTS rai_version INTEGER NOT NULL DEFAULT 1 CHECK (rai_version > 0),
  ADD COLUMN IF NOT EXISTS rai_status TEXT NOT NULL DEFAULT 'planned' CHECK (rai_status IN ('planned','cancelled','converted')),
  ADD COLUMN IF NOT EXISTS rai_archived BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rai_fields JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(rai_fields) = 'object');

-- Even a concurrent write by the original register invalidates a stale editor.
CREATE OR REPLACE FUNCTION loan_bump_version() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.rai_version := OLD.rai_version + 1;
  RETURN NEW;
END
$$;
CREATE OR REPLACE TRIGGER loan_bump_version BEFORE UPDATE ON financial_loan
  FOR EACH ROW EXECUTE FUNCTION loan_bump_version();
CREATE OR REPLACE TRIGGER loan_bump_version BEFORE UPDATE ON planned_loan
  FOR EACH ROW EXECUTE FUNCTION loan_bump_version();

-- The active projection may be hidden on closure, archive or linking a manually entered expense.
-- Retain every previous expense and never delete a user's original expense on unlink.
ALTER TABLE financial_expense ADD COLUMN IF NOT EXISTS rai_inactive BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rai_generated BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rai_manual BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS loan_one_generated_emi ON financial_expense(user_id,loan_id)
  WHERE loan_id IS NOT NULL AND rai_generated AND NOT rai_inactive;
CREATE INDEX IF NOT EXISTS loan_linked_expenses ON financial_expense(user_id,loan_id) WHERE loan_id IS NOT NULL;

-- Lifecycle-independent register keys keep the same related records when a planned loan is drawn.
CREATE UNIQUE INDEX IF NOT EXISTS financial_loan_owner_identity ON financial_loan(user_id,id);
CREATE UNIQUE INDEX IF NOT EXISTS planned_loan_owner_identity ON planned_loan(user_id,id);
CREATE TABLE IF NOT EXISTS loan_entry (
  user_id INTEGER NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  loan_key TEXT NOT NULL CHECK (loan_key ~ '^[cp]-[1-9][0-9]*$'),
  current_parent INTEGER GENERATED ALWAYS AS
    (CASE WHEN left(loan_key,2)='c-' THEN substring(loan_key FROM 3)::integer END) STORED,
  planned_parent INTEGER GENERATED ALWAYS AS
    (CASE WHEN left(loan_key,2)='p-' THEN substring(loan_key FROM 3)::integer END) STORED,
  kind VARCHAR(32) NOT NULL, position INTEGER NOT NULL CHECK (position >= 0),
  data JSONB NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  FOREIGN KEY (user_id,current_parent) REFERENCES financial_loan(user_id,id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (user_id,planned_parent) REFERENCES planned_loan(user_id,id) DEFERRABLE INITIALLY DEFERRED,
  PRIMARY KEY (user_id,loan_key,kind,position)
);
CREATE UNIQUE INDEX IF NOT EXISTS loan_create_once ON loan_entry(user_id,(data->>'requestId'))
  WHERE kind='creation';
CREATE TABLE IF NOT EXISTS loan_preference (
  user_id INTEGER NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('client','admin','super_admin')),
  actor_id INTEGER NOT NULL,
  settings JSONB NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
  version INTEGER NOT NULL DEFAULT 1, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,actor_role,actor_id)
);
CREATE TABLE IF NOT EXISTS loan_improvement (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id INTEGER NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('actions','scenarios')),
  data JSONB NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  fingerprint TEXT, version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS loan_improvement_by_user ON loan_improvement(user_id,kind,updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS loan_history_by_user ON activity_log((meta->>'clientId'),(meta->>'loanKey'),id DESC)
  WHERE target_type = 'loan_workspace';
COMMIT;
