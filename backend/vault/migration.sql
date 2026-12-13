-- Run once per isolated database before enabling the workspace. Opaque file bodies
-- are kept in a separate table so metadata searches never select attachments.
CREATE TABLE IF NOT EXISTS loan_vault_entry (
 id uuid PRIMARY KEY, owner_id integer NOT NULL REFERENCES "user"(id),
 loan_key text NOT NULL, parent_id uuid, kind text NOT NULL CHECK(kind IN ('file','folder')),
 label text NOT NULL, category text, document_date date, verified boolean DEFAULT false,
 version integer NOT NULL DEFAULT 1, created_at timestamptz DEFAULT now(),
 updated_at timestamptz DEFAULT now(), deleted_at timestamptz, actor text NOT NULL,
 UNIQUE (owner_id,loan_key,id),
 FOREIGN KEY (owner_id,loan_key,parent_id) REFERENCES loan_vault_entry(owner_id,loan_key,id)
);
CREATE INDEX IF NOT EXISTS vault_lookup ON loan_vault_entry(owner_id,loan_key,parent_id);
CREATE TABLE IF NOT EXISTS vault_content (
 id uuid PRIMARY KEY REFERENCES loan_vault_entry(id), mime text NOT NULL,
 bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 5242880), ciphertext bytea NOT NULL
);
CREATE TABLE IF NOT EXISTS vault_event (
 id bigserial PRIMARY KEY, entry_id uuid NOT NULL REFERENCES loan_vault_entry(id),
 action text NOT NULL, actor text NOT NULL, created_at timestamptz DEFAULT now()
);
