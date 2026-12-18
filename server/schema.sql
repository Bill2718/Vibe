CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY, username text UNIQUE NOT NULL, name text NOT NULL, hash text NOT NULL,
  root boolean NOT NULL DEFAULT false, enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS sessions (
  token text PRIMARY KEY, uid int NOT NULL REFERENCES users, expires timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS systems (
  id serial PRIMARY KEY, code text NOT NULL UNIQUE, name text NOT NULL, description text NOT NULL,
  enabled boolean NOT NULL DEFAULT true, counter int NOT NULL DEFAULT 0, repo jsonb
);
CREATE TABLE IF NOT EXISTS members (
  sid int REFERENCES systems, uid int REFERENCES users, roles text[] NOT NULL,
  PRIMARY KEY (sid,uid)
);
-- Requirement numbers are allocated under a system row lock. All document
-- revisions and downstream records are immutable and linked by exact ID.
CREATE TABLE IF NOT EXISTS records (
  id serial PRIMARY KEY, sid int NOT NULL REFERENCES systems, num int NOT NULL,
  kind text NOT NULL CHECK(kind IN ('req','design','devDesign','dev','test')),
  version int NOT NULL CHECK(version>0), parent int,
  uid int NOT NULL REFERENCES users, content jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now(),
  UNIQUE(sid,num,kind,version), UNIQUE(sid,num,id),
  FOREIGN KEY(sid,num,parent) REFERENCES records(sid,num,id),
  CHECK((kind='req')=(parent IS NULL))
);

-- An upload is private until a record references it. The immutable records keep
-- the URL, so a later revision can remove a block without deleting its history.
CREATE TABLE IF NOT EXISTS attachments (
  id uuid PRIMARY KEY, sid int NOT NULL REFERENCES systems, uid int NOT NULL REFERENCES users,
  kind text NOT NULL CHECK(kind IN ('req','design','devDesign','test')),
  name text NOT NULL, mime text NOT NULL, size integer NOT NULL CHECK(size BETWEEN 1 AND 104857600),
  created timestamptz NOT NULL DEFAULT now(), first_record int REFERENCES records
);
CREATE INDEX IF NOT EXISTS pending_uploads ON attachments(created) WHERE first_record IS NULL;

-- A null requirement number identifies either initialization or an unbound
-- research appointment. Cancellation keeps the full audit trail.
CREATE TABLE IF NOT EXISTS stage_times (
  id serial PRIMARY KEY, sid int NOT NULL REFERENCES systems, num int,
  kind text NOT NULL CHECK(kind IN ('init','req','design','dev','test')),
  round int NOT NULL DEFAULT 1 CHECK(round>0), revision int NOT NULL DEFAULT 1,
  title text, owner int REFERENCES users, canceled boolean NOT NULL DEFAULT false,
  ps date, pe date, started date, finished date,
  initial_start date, initial_end date, planned_on date,
  CHECK ((ps IS NULL)=(pe IS NULL) AND ps<=pe),
  CHECK (started<=finished),
  CHECK ((kind='init' AND num IS NULL AND round=1) OR
         (kind<>'init' AND (num>0 AND num IS NOT NULL OR kind='req' AND title IS NOT NULL)))
);
CREATE UNIQUE INDEX IF NOT EXISTS active_rounds ON stage_times(sid,num,kind,round) WHERE NOT canceled;
CREATE UNIQUE INDEX IF NOT EXISTS one_open_round ON stage_times(sid,num,kind) WHERE NOT canceled AND finished IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS system_init ON stage_times(sid) WHERE kind='init' AND NOT canceled;
CREATE INDEX IF NOT EXISTS stage_dates ON stage_times(sid,kind,owner,pe);
CREATE TABLE IF NOT EXISTS time_history (
  slot int NOT NULL REFERENCES stage_times, revision int NOT NULL,
  uid int NOT NULL REFERENCES users, changed timestamptz NOT NULL DEFAULT now(),
  action text NOT NULL, reason text NOT NULL, snapshot jsonb NOT NULL,
  PRIMARY KEY(slot,revision)
);
CREATE TABLE IF NOT EXISTS record_times (
  record int PRIMARY KEY REFERENCES records, slot int NOT NULL, revision int NOT NULL,
  FOREIGN KEY(slot,revision) REFERENCES time_history(slot,revision)
);
CREATE INDEX IF NOT EXISTS time_outputs ON record_times(slot);

ALTER TABLE systems ADD COLUMN IF NOT EXISTS analysis_cloud boolean NOT NULL DEFAULT false;
ALTER TABLE systems ADD COLUMN IF NOT EXISTS analysis_dirs text[] NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS requirement_evidence (
  record int PRIMARY KEY REFERENCES records, evidence jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_bindings (
  sid int NOT NULL REFERENCES systems,
  revision int NOT NULL CHECK (revision > 0),
  state text NOT NULL CHECK (state IN ('active','disabled','unbound')),
  source text NOT NULL, origin text NOT NULL, tenant text NOT NULL, kb text NOT NULL,
  name text NOT NULL, actor int NOT NULL REFERENCES users,
  changed timestamptz NOT NULL DEFAULT now(),
  verified timestamptz NOT NULL,
  PRIMARY KEY (sid, revision)
);
CREATE TABLE IF NOT EXISTS record_knowledge (
  record int PRIMARY KEY REFERENCES records,
  sid int NOT NULL,
  revision int NOT NULL,
  review jsonb NOT NULL,
  FOREIGN KEY (sid, revision) REFERENCES knowledge_bindings(sid, revision)
);
CREATE TABLE source_grants (
  sid int REFERENCES systems, uid int REFERENCES users, PRIMARY KEY(sid,uid)
);
-- Existing technical members retain their previous access. New grants are explicit.
INSERT INTO source_grants SELECT sid,uid FROM members WHERE roles && ARRAY['design','dev','test'];
CREATE TABLE system_graphs (
  sid int PRIMARY KEY REFERENCES systems, owner_id int NOT NULL REFERENCES users,
  enabled boolean NOT NULL DEFAULT true, version int, checked_at timestamptz, owner_seen timestamptz, last_version int NOT NULL DEFAULT 0,
  scheduled_on date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Shanghai')::date)
);
CREATE TABLE graph_versions (
  sid int REFERENCES system_graphs, version int, sha text NOT NULL, digest text NOT NULL,
  graph jsonb NOT NULL, stats jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(sid,version)
);
CREATE TABLE graph_jobs (
  id serial PRIMARY KEY, sid int NOT NULL REFERENCES system_graphs, actor int REFERENCES users,
  trigger text NOT NULL, status text NOT NULL DEFAULT 'queued', stage text NOT NULL DEFAULT '等待知识库管理员上线',
  created timestamptz NOT NULL DEFAULT now(), finished timestamptz,
  lease uuid, expires timestamptz, progress jsonb, candidate jsonb, sha text, rerun boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX graph_one_job ON graph_jobs(sid) WHERE status IN ('queued','running');
CREATE INDEX graph_history ON graph_jobs(sid,id DESC);
CREATE TABLE graph_aliases (sid int REFERENCES system_graphs, term text, aliases text[] NOT NULL, PRIMARY KEY(sid,term));
CREATE TABLE graph_tickets (
  ticket uuid PRIMARY KEY, sid int REFERENCES system_graphs, uid int REFERENCES users,
  session_hash text NOT NULL, num int, base int NOT NULL, version int NOT NULL,
  action text NOT NULL, nodes text[] NOT NULL, expires timestamptz NOT NULL DEFAULT now()+interval '1 hour'
);
CREATE INDEX graph_expiry ON graph_tickets(expires);
CREATE TABLE graph_references (
  record int PRIMARY KEY REFERENCES records, sid int NOT NULL REFERENCES system_graphs,
  version int NOT NULL, nodes text[] NOT NULL
);
CREATE TABLE code_deliveries (
  record int PRIMARY KEY REFERENCES records, sid int NOT NULL REFERENCES systems,
  binding uuid NOT NULL, sha text NOT NULL, branch text NOT NULL,
  pushed_by int NOT NULL REFERENCES users, pushed_at timestamptz NOT NULL DEFAULT now(),
  verified_by int REFERENCES users, verified_at timestamptz
);
ALTER TABLE system_graphs ADD COLUMN runner_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE system_graphs
  ADD COLUMN mode text NOT NULL DEFAULT 'local' CHECK (mode='local' AND NOT runner_enabled),
  ADD COLUMN mode_revision int NOT NULL DEFAULT 0,
  ADD COLUMN directory_binding uuid,
  ADD COLUMN local_digest text;
ALTER TABLE graph_versions ADD COLUMN commits jsonb, ADD COLUMN source_mode text NOT NULL DEFAULT 'local';
ALTER TABLE graph_jobs ADD COLUMN source_mode text NOT NULL DEFAULT 'local';
CREATE TABLE knowledge_connections (
  sid int PRIMARY KEY REFERENCES systems,
  source text NOT NULL,
  origin text NOT NULL,
  email text NOT NULL,
  password text NOT NULL
);
