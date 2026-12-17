CREATE TABLE requirement_knowledge (
  record int PRIMARY KEY REFERENCES records,
  sid int NOT NULL,
  revision int NOT NULL,
  review jsonb NOT NULL,
  FOREIGN KEY (sid, revision) REFERENCES knowledge_bindings(sid, revision)
);
