ALTER TABLE systems ADD COLUMN managed_req boolean NOT NULL DEFAULT false,
  ADD COLUMN req_epoch integer NOT NULL DEFAULT 0;
CREATE TABLE requirement_runs (
  id uuid PRIMARY KEY, sid integer NOT NULL REFERENCES systems,
  uid integer NOT NULL REFERENCES users, login text NOT NULL, session_id text NOT NULL UNIQUE,
  epoch integer NOT NULL, knowledge_revision integer, num integer, base integer NOT NULL,
  target integer REFERENCES records, version integer NOT NULL REFERENCES skill_versions,
  digest text NOT NULL, sha256 text NOT NULL, files jsonb NOT NULL,
  created timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL DEFAULT now()+interval '12 hours',
  stopped timestamptz, first_read timestamptz, loaded timestamptz, source text,
  revision integer NOT NULL DEFAULT 0, search_id uuid, operation uuid, preview text,
  result integer UNIQUE REFERENCES records,
  CHECK ((target IS NULL AND num IS NULL AND base=0) OR (target IS NOT NULL AND num IS NOT NULL AND base>0)),
  CHECK (result IS NULL OR (loaded IS NOT NULL AND preview IS NOT NULL AND operation IS NOT NULL))
);
CREATE INDEX requirement_runs_recent ON requirement_runs(sid,created DESC);
