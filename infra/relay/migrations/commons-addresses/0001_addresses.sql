-- Rows are never deleted, so that no name is handed out twice.
CREATE TABLE addresses (
  name TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  env_key TEXT NOT NULL UNIQUE,
  machine TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('creating', 'active', 'off')),
  tunnel_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX addresses_by_email ON addresses (email);

CREATE TABLE claims (
  id TEXT PRIMARY KEY,
  env_key TEXT NOT NULL,
  machine TEXT NOT NULL,
  code TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'refused')),
  busy_until INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);
CREATE INDEX claims_by_env_key ON claims (env_key);

-- People who may have more addresses than MAX_PER_PERSON, or fewer.
CREATE TABLE limits (email TEXT PRIMARY KEY, max_addresses INTEGER NOT NULL);
