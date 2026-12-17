CREATE TABLE knowledge_bindings (
  sid int NOT NULL REFERENCES systems,
  revision int NOT NULL CHECK (revision > 0),
  state text NOT NULL CHECK (state IN ('active','disabled','unbound')),
  source text NOT NULL, origin text NOT NULL, tenant text NOT NULL, kb text NOT NULL,
  name text NOT NULL, actor int NOT NULL REFERENCES users,
  changed timestamptz NOT NULL DEFAULT now(),
  verified timestamptz NOT NULL,
  PRIMARY KEY (sid, revision)
);
