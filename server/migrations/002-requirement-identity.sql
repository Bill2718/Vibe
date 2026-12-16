CREATE TABLE requirements (
  sid integer NOT NULL REFERENCES systems,
  num integer NOT NULL CHECK (num > 0),
  proposer integer NOT NULL REFERENCES users,
  maintainer integer NOT NULL REFERENCES users,
  created timestamptz NOT NULL,
  PRIMARY KEY (sid,num)
);
INSERT INTO requirements(sid,num,proposer,maintainer,created)
SELECT sid,num,uid,uid,created FROM records WHERE kind='req' AND version=1;
CREATE INDEX requirements_maintainer ON requirements(sid,maintainer);
ALTER TABLE records ADD CONSTRAINT records_requirement_fk FOREIGN KEY(sid,num) REFERENCES requirements;
ALTER TABLE stage_times ADD CONSTRAINT stage_times_requirement_fk FOREIGN KEY(sid,num) REFERENCES requirements;
ALTER TABLE members ADD CONSTRAINT member_roles_valid CHECK (
  cardinality(roles)>0 AND array_position(roles,NULL) IS NULL
  AND roles <@ ARRAY['admin','req','design','dev','test']
);

-- Validate the historical chain before installing checks for new writes.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM records r JOIN records p ON p.id=r.parent
    WHERE p.kind <> CASE r.kind WHEN 'design' THEN 'req' WHEN 'dev' THEN 'design' WHEN 'test' THEN 'dev' END
  ) THEN RAISE EXCEPTION 'Existing record has an unexpected parent stage'; END IF;
  IF EXISTS (
    SELECT 1 FROM record_times l JOIN records r ON r.id=l.record JOIN stage_times t ON t.id=l.slot
    WHERE (r.sid,r.num,r.kind) IS DISTINCT FROM (t.sid,t.num,t.kind)
  ) THEN RAISE EXCEPTION 'Existing record references the wrong schedule'; END IF;
END $$;

CREATE FUNCTION check_record_parent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM records p WHERE p.id=NEW.parent AND
      p.kind=CASE NEW.kind WHEN 'design' THEN 'req' WHEN 'dev' THEN 'design' WHEN 'test' THEN 'dev' END
  ) THEN RAISE EXCEPTION 'Unexpected parent stage' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER enforce_parent_stage BEFORE INSERT ON records FOR EACH ROW EXECUTE FUNCTION check_record_parent();

CREATE FUNCTION check_record_time() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM records r JOIN stage_times t ON (r.sid,r.num,r.kind)=(t.sid,t.num,t.kind)
    WHERE r.id=NEW.record AND t.id=NEW.slot AND NOT t.canceled
  ) THEN RAISE EXCEPTION 'Unexpected schedule for record' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER enforce_record_schedule BEFORE INSERT OR UPDATE ON record_times
FOR EACH ROW EXECUTE FUNCTION check_record_time();

ALTER TABLE records ADD CONSTRAINT records_sid_id_unique UNIQUE(sid,id);
ALTER TABLE attachments ADD CONSTRAINT attachments_sid_id_unique UNIQUE(sid,id);
CREATE TABLE record_attachments (
  sid integer NOT NULL,
  record integer NOT NULL,
  attachment uuid NOT NULL,
  PRIMARY KEY(record,attachment),
  FOREIGN KEY(sid,record) REFERENCES records(sid,id),
  FOREIGN KEY(sid,attachment) REFERENCES attachments(sid,id)
);
CREATE INDEX record_attachments_file ON record_attachments(attachment);
INSERT INTO record_attachments(sid,record,attachment)
SELECT sid,first_record,id FROM attachments WHERE first_record IS NOT NULL;
INSERT INTO record_attachments(sid,record,attachment)
SELECT DISTINCT r.sid,r.id,a.id
FROM records r
CROSS JOIN LATERAL jsonb_path_query(r.content->'doc', '$.**.url') url
JOIN attachments a ON a.sid=r.sid AND url=to_jsonb('/vibe/api/systems/'||r.sid||'/files/'||a.id)
ON CONFLICT DO NOTHING;

CREATE TABLE management_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor integer NOT NULL REFERENCES users,
  sid integer REFERENCES systems,
  action text NOT NULL,
  detail jsonb NOT NULL,
  happened timestamptz NOT NULL DEFAULT now()
);
