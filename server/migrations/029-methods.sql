CREATE TABLE method_versions (
  id serial PRIMARY KEY, sid integer REFERENCES systems, skill_key text NOT NULL,
  description text NOT NULL, digest text NOT NULL, files jsonb NOT NULL,
  author integer NOT NULL REFERENCES users, created timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT(sid,skill_key,digest)
);
CREATE TRIGGER immutable_method_version BEFORE UPDATE OR DELETE ON method_versions
  FOR EACH ROW EXECUTE FUNCTION skill_immutable();
CREATE TABLE method_heads (
  sid integer REFERENCES systems, skill_key text NOT NULL, version integer REFERENCES method_versions,
  revision integer NOT NULL CHECK(revision>0), actor integer REFERENCES users,
  UNIQUE NULLS NOT DISTINCT(sid,skill_key),
  CHECK(sid IS NOT NULL OR version IS NOT NULL)
);
CREATE TABLE stage_compositions (
  sid integer REFERENCES systems, stage skill_stage NOT NULL, items jsonb,
  revision integer NOT NULL CHECK(revision>0), actor integer REFERENCES users,
  UNIQUE NULLS NOT DISTINCT(sid,stage),
  CHECK(sid IS NOT NULL OR items IS NOT NULL)
);
