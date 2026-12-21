CREATE TABLE skill_stage_settings (
 sid integer NOT NULL REFERENCES systems,
 stage text NOT NULL CHECK(stage IN ('design','devDesign','dev','test')),
 enabled boolean NOT NULL, revision integer NOT NULL CHECK(revision>0),
 PRIMARY KEY(sid,stage)
);
CREATE TABLE stage_runs (
 id uuid PRIMARY KEY, sid integer NOT NULL, stage text NOT NULL,
 uid integer NOT NULL REFERENCES users, login text NOT NULL, session_id text NOT NULL UNIQUE,
 epoch integer NOT NULL, knowledge_revision integer, num integer NOT NULL,
 parent integer NOT NULL REFERENCES records, base integer NOT NULL, retest integer REFERENCES records,
 version integer NOT NULL REFERENCES skill_versions,
 digest text NOT NULL, sha256 text NOT NULL, files jsonb NOT NULL,
 created timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL DEFAULT now()+interval '12 hours',
 stopped timestamptz, first_read timestamptz, loaded timestamptz, source text,
 revision integer NOT NULL DEFAULT 0, preview text, result integer UNIQUE REFERENCES records,
 FOREIGN KEY(sid,stage) REFERENCES skill_stage_settings,
 CHECK (result IS NULL OR (loaded IS NOT NULL AND revision>0 AND (stage='test' OR preview IS NOT NULL)))
);
CREATE INDEX stage_runs_recent ON stage_runs(sid,created DESC);
