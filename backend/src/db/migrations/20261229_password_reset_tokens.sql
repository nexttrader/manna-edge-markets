-- ====================================================================
-- Manna Edge Markets — Password Reset Tokens (Active Members Only)
-- ====================================================================

CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    email TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    requested_ip TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_created
    ON password_reset_tokens(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_email
    ON password_reset_tokens(LOWER(email));

-- Restrict direct Data API access (backend uses Postgres pool / service role only)
ALTER TABLE password_reset_tokens ENABLE ROW LEVEL SECURITY;
