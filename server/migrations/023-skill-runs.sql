-- Requirement trials only. No FK from business records to a trial.
CREATE TABLE skill_runs (
  id uuid PRIMARY KEY,
  sid integer NOT NULL REFERENCES systems,
  uid integer NOT NULL REFERENCES users,
  login text NOT NULL,
  session_id text NOT NULL UNIQUE,
  draft integer REFERENCES skill_drafts,
  revision integer,
  version integer REFERENCES skill_versions,
  digest text NOT NULL,
  files jsonb NOT NULL,
  sha256 text NOT NULL,
  content text,
  created timestamptz NOT NULL DEFAULT now(),
  expires timestamptz NOT NULL DEFAULT now() + interval '30 minutes',
  first_read timestamptz,
  loaded timestamptz,
  source text,
  stopped timestamptz,
  CHECK (num_nonnulls(draft,version)=1 AND (draft IS NULL)=(revision IS NULL)),
  CHECK (loaded IS NULL OR (first_read IS NOT NULL AND source IS NOT NULL)),
  CHECK (stopped IS NULL OR content IS NULL)
);
CREATE INDEX skill_runs_recent ON skill_runs(sid,created DESC);
CREATE INDEX skill_runs_cleanup ON skill_runs(expires) WHERE content IS NOT NULL;
