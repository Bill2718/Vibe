ALTER TABLE records DROP CONSTRAINT records_kind_check,
  ADD CONSTRAINT records_kind_check CHECK(kind IN ('req','design','devDesign','dev','test'));
ALTER TABLE attachments DROP CONSTRAINT attachments_kind_check,
  ADD CONSTRAINT attachments_kind_check CHECK(kind IN ('req','design','devDesign','test'));

-- Existing development entries retain their direct design parent.
CREATE OR REPLACE FUNCTION check_record_parent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM records p WHERE p.id=NEW.parent AND
      (NEW.kind,p.kind) IN (('design','req'),('devDesign','design'),
                            ('dev','design'),('dev','devDesign'),('test','dev'))
  ) THEN RAISE EXCEPTION 'Unexpected parent stage' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION check_record_time() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM records r JOIN stage_times t ON (r.sid,r.num)=(t.sid,t.num)
      AND t.kind=CASE WHEN r.kind='devDesign' THEN 'dev' ELSE r.kind END
    WHERE r.id=NEW.record AND t.id=NEW.slot AND NOT t.canceled
  ) THEN RAISE EXCEPTION 'Unexpected schedule for record' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
