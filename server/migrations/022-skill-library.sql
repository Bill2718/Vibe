-- NULL sid is the platform library. Versions and selection history are append-only.
CREATE TYPE skill_stage AS ENUM ('req','design','devDesign','dev','test');
CREATE TABLE skill_versions (
  id serial PRIMARY KEY, sid integer REFERENCES systems, stage skill_stage NOT NULL,
  digest text NOT NULL, files jsonb NOT NULL, author integer REFERENCES users,
  created timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (sid,stage,digest),
  UNIQUE (stage,id)
);
CREATE TABLE skill_drafts (
  id serial PRIMARY KEY, sid integer REFERENCES systems, stage skill_stage NOT NULL,
  base integer, revision integer NOT NULL DEFAULT 1,
  files jsonb NOT NULL, editor integer NOT NULL REFERENCES users,
  updated timestamptz NOT NULL DEFAULT now(), published integer,
  FOREIGN KEY(stage,base) REFERENCES skill_versions(stage,id),
  FOREIGN KEY(stage,published) REFERENCES skill_versions(stage,id)
);
CREATE INDEX skill_drafts_open ON skill_drafts(sid,stage) WHERE published IS NULL;
CREATE TABLE skill_selections (
  sid integer REFERENCES systems, stage skill_stage NOT NULL,
  revision integer NOT NULL CHECK(revision>0), version integer,
  actor integer REFERENCES users, created timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (sid,stage,revision),
  FOREIGN KEY(stage,version) REFERENCES skill_versions(stage,id),
  CHECK(sid IS NOT NULL OR version IS NOT NULL)
);
CREATE FUNCTION skill_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Published skills and selections are immutable';
END $$;
CREATE TRIGGER immutable_skill_version BEFORE UPDATE OR DELETE ON skill_versions
  FOR EACH ROW EXECUTE FUNCTION skill_immutable();
CREATE TRIGGER immutable_skill_selection BEFORE UPDATE OR DELETE ON skill_selections
  FOR EACH ROW EXECUTE FUNCTION skill_immutable();
