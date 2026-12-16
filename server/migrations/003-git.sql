CREATE TABLE git_bindings (
  id uuid PRIMARY KEY,
  sid int NOT NULL REFERENCES systems,
  uid int REFERENCES users,
  source text NOT NULL,
  branch text NOT NULL,
  initial_sha text NOT NULL,
  created timestamptz
);
CREATE INDEX git_bindings_system ON git_bindings(sid);
INSERT INTO git_bindings(id,sid,source,branch,initial_sha)
  SELECT (repo->>'dir')::uuid,id,repo->>'source',repo->>'branch',repo->>'sha'
  FROM systems WHERE repo IS NOT NULL;

CREATE TABLE git_tasks (
  id uuid PRIMARY KEY,
  sid int NOT NULL REFERENCES systems,
  uid int NOT NULL REFERENCES users,
  action text NOT NULL CHECK(action IN ('bind', 'sync')),
  state text NOT NULL CHECK(state IN ('running', 'succeeded', 'failed')),
  message text,
  started timestamptz NOT NULL DEFAULT now(),
  finished timestamptz,
  binding uuid REFERENCES git_bindings
);
CREATE UNIQUE INDEX git_tasks_running ON git_tasks(sid) WHERE state='running';
CREATE INDEX git_tasks_latest ON git_tasks(sid,started DESC);
