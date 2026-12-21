CREATE TABLE ai_policies (
  sid integer NOT NULL REFERENCES systems,
  stage text NOT NULL CHECK (stage IN ('req','design','devDesign','dev','test','qa')),
  revision integer NOT NULL CHECK (revision > 0),
  config jsonb NOT NULL,
  actor integer NOT NULL REFERENCES users,
  created timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(sid,stage,revision)
);
ALTER TABLE requirement_runs ADD COLUMN policy jsonb;
ALTER TABLE stage_runs ADD COLUMN policy jsonb;
