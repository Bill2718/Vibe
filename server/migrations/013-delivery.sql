CREATE TABLE code_deliveries (
  record int PRIMARY KEY REFERENCES records, sid int NOT NULL REFERENCES systems,
  binding uuid NOT NULL, sha text NOT NULL, branch text NOT NULL,
  pushed_by int NOT NULL REFERENCES users, pushed_at timestamptz NOT NULL DEFAULT now(),
  verified_by int REFERENCES users, verified_at timestamptz
);
