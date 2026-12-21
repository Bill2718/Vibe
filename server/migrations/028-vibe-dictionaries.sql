-- Snapshots of the Vibe-owned dictionary, including paused revisions.
CREATE TABLE vibe_dictionaries (
  grant_id integer NOT NULL REFERENCES mcp_grants,
  revision integer NOT NULL CHECK (revision>0),
  alias text NOT NULL, purpose text NOT NULL, stages text[] NOT NULL,
  entries jsonb NOT NULL CHECK (jsonb_typeof(entries)='array'),
  enabled boolean NOT NULL, actor integer NOT NULL REFERENCES users,
  created timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (grant_id,revision)
);
