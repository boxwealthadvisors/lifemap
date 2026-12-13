-- Development/test only. Empty, isolated PGlite. Mirrors the columns used on Render after the existing patches.
CREATE TABLE "user" (id SERIAL PRIMARY KEY, admin_id INTEGER, deleted_at TIMESTAMP);
CREATE TABLE financial_profile (
  id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  age INTEGER, work_tenure_years INTEGER, current_annual_gross_income DOUBLE PRECISION,
  total_asset_gross_market_value DOUBLE PRECISION, personal_asset_value NUMERIC, household JSONB,
  total_loan_outstanding_value DOUBLE PRECISION, created_at TIMESTAMP DEFAULT now(), updated_at TIMESTAMP
);
CREATE TABLE financial_loan (
  id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  profile_id INTEGER NOT NULL REFERENCES financial_profile(id) ON DELETE CASCADE,
  name VARCHAR(255), lender VARCHAR(255), type VARCHAR(255), principal_outstanding NUMERIC,
  amount DOUBLE PRECISION, rate NUMERIC(8,4), emi DOUBLE PRECISION, frequency VARCHAR(40) DEFAULT 'Monthly',
  start_date DATE, end_date DATE, emi_day INTEGER DEFAULT 1, prepay_allowed BOOLEAN DEFAULT TRUE,
  notes TEXT, created_at TIMESTAMP DEFAULT now(), updated_at TIMESTAMP
);
CREATE TABLE planned_loan (
  id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  profile_id INTEGER REFERENCES financial_profile(id),
  name VARCHAR(255), lender VARCHAR(255), type VARCHAR(255), principal NUMERIC(15,2),
  rate NUMERIC(8,4), emi NUMERIC(15,2), frequency VARCHAR(40), start_year INTEGER,
  notes TEXT, created_at TIMESTAMP DEFAULT now(), updated_at TIMESTAMP
);
CREATE TABLE financial_expense (
  id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL, profile_id INTEGER NOT NULL REFERENCES financial_profile(id),
  description VARCHAR(255), category VARCHAR(255), subcategory VARCHAR(255), amount DOUBLE PRECISION,
  frequency VARCHAR(20), expiry DATE, start_age INTEGER, end_age INTEGER, loan_id INTEGER, insurance_id INTEGER,
  created_at TIMESTAMP DEFAULT now(), updated_at TIMESTAMP
);
CREATE TABLE financial_goal (id SERIAL PRIMARY KEY, user_id INTEGER, name TEXT, description TEXT, amount DOUBLE PRECISION, target_amount NUMERIC);
CREATE TABLE assets (id SERIAL PRIMARY KEY, user_id INTEGER, name TEXT, category TEXT, tag TEXT, current_value NUMERIC, start_date DATE, custom_data JSONB);
CREATE TABLE work_assets (id SERIAL PRIMARY KEY, user_id INTEGER, stream TEXT, amount NUMERIC, end_age INTEGER);
CREATE TABLE financial_insurance (id SERIAL PRIMARY KEY, user_id INTEGER, policy_type TEXT, provider TEXT);
CREATE TABLE activity_log (
  id SERIAL PRIMARY KEY, actor_role VARCHAR(20), actor_id INTEGER, actor_label VARCHAR(255),
  action VARCHAR(80) NOT NULL, target_type VARCHAR(40), target_id INTEGER, team_admin_id INTEGER,
  meta JSONB DEFAULT '{}', created_at TIMESTAMP DEFAULT now()
);
