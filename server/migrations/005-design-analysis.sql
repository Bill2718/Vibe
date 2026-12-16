ALTER TABLE systems ADD COLUMN design_cloud boolean NOT NULL DEFAULT false;
CREATE TABLE design_evidence (
  record int PRIMARY KEY REFERENCES records, evidence jsonb NOT NULL
);
