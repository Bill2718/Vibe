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
  lease uuid, expires timestamptz, candidate jsonb, sha text, rerun boolean NOT NULL DEFAULT false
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
