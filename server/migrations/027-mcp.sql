CREATE TABLE mcp_grants (
  id serial PRIMARY KEY,
  sid integer NOT NULL REFERENCES systems,
  service text NOT NULL, tool text NOT NULL, alias text NOT NULL,
  purpose text NOT NULL, stages text[] NOT NULL,
  config_hash text NOT NULL, schema_hash text NOT NULL,
  revision integer NOT NULL CHECK (revision>0), enabled boolean NOT NULL,
  actor integer NOT NULL REFERENCES users, updated timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sid,service,tool)
);
CREATE UNIQUE INDEX mcp_live_alias ON mcp_grants(sid,alias) WHERE enabled;
ALTER TABLE requirement_runs ADD COLUMN mcp_refs jsonb NOT NULL DEFAULT '{}';
ALTER TABLE stage_runs ADD COLUMN mcp_refs jsonb NOT NULL DEFAULT '{}';
CREATE TABLE mcp_events (
  id bigserial PRIMARY KEY, sid integer NOT NULL REFERENCES systems,
  uid integer NOT NULL REFERENCES users, run uuid NOT NULL, stage text NOT NULL,
  grant_id integer REFERENCES mcp_grants, revision integer, alias text,
  state text NOT NULL, elapsed integer, created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mcp_history ON mcp_events(sid,id DESC);
CREATE INDEX mcp_run ON mcp_events(sid,run);
