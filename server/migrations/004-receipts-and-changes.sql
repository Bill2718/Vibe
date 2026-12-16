-- The receipt lives exactly as long as its immutable record.
CREATE TABLE submission_receipts (
  sid integer NOT NULL,
  uid integer NOT NULL REFERENCES users,
  request_id uuid NOT NULL,
  fingerprint text NOT NULL,
  record_id integer NOT NULL UNIQUE,
  num integer NOT NULL,
  PRIMARY KEY (sid,uid,request_id),
  FOREIGN KEY (sid,num,record_id) REFERENCES records(sid,num,id)
);

CREATE TABLE system_changes (
  sid integer PRIMARY KEY REFERENCES systems,
  revision bigint NOT NULL
);
CREATE FUNCTION bump_system_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO system_changes(sid,revision) VALUES(COALESCE(NEW.sid,OLD.sid),1)
  ON CONFLICT(sid) DO UPDATE SET revision = system_changes.revision + 1;
  RETURN NULL;
END $$;
CREATE TRIGGER on_record_change AFTER INSERT ON records FOR EACH ROW EXECUTE FUNCTION bump_system_revision();
CREATE TRIGGER on_schedule_change AFTER INSERT OR UPDATE ON stage_times FOR EACH ROW EXECUTE FUNCTION bump_system_revision();
CREATE TRIGGER on_transfer AFTER UPDATE OF maintainer ON requirements FOR EACH ROW EXECUTE FUNCTION bump_system_revision();
CREATE TRIGGER on_member_change AFTER INSERT OR UPDATE OR DELETE ON members FOR EACH ROW EXECUTE FUNCTION bump_system_revision();
