-- Old file-based bindings could prohibit model access. The database does not
-- contain that flag, so preserve their name but require explicit reactivation.
UPDATE knowledge_bindings b SET state='disabled'
WHERE b.state='active' AND b.revision=(SELECT max(revision) FROM knowledge_bindings WHERE sid=b.sid)
  AND NOT EXISTS (SELECT 1 FROM knowledge_connections c
                  WHERE c.sid=b.sid AND c.source=b.source AND c.origin=b.origin);
DROP TABLE knowledge_connections;
UPDATE knowledge_bindings SET source='', origin='', tenant='', kb='';
-- Only sessions pinned to a former knowledge connection need to be reopened.
UPDATE requirement_runs SET stopped=now() WHERE knowledge_revision IS NOT NULL AND stopped IS NULL AND result IS NULL AND expires>now();
UPDATE stage_runs SET stopped=now() WHERE knowledge_revision IS NOT NULL AND stopped IS NULL AND result IS NULL AND expires>now();
