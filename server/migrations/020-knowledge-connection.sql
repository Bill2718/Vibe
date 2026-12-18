CREATE TABLE knowledge_connections (
  sid int PRIMARY KEY REFERENCES systems,
  source text NOT NULL,
  origin text NOT NULL,
  email text NOT NULL,
  password text NOT NULL
);
