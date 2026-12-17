-- Vibe PostgreSQL upgrade 014 -> 015. Back up first and stop old writers.
-- Run with psql -X -v ON_ERROR_STOP=1 -f Vibe-db-014-to-015.sql
-- Optional: the matching server applies this migration automatically.
BEGIN;
SELECT pg_advisory_xact_lock(868601);
DO $vibe$
DECLARE previous text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM (VALUES
    ('001-baseline.sql', '0d84b2b1e227a636d8396ec823602fce079bcac8e4ca073e92af1303cd04b08a'),
    ('002-requirement-identity.sql', '2ce6cf654a81d0ce873722102d4f5bce8d0a6ed42bb32a740979e2cb19eab480'),
    ('003-git.sql', 'eb4e0d4da53c3f7a87745580b6f85df26933f10867ee4f7c1d0d031b3b0236c1'),
    ('004-receipts-and-changes.sql', 'c40f44b8cf5a38ea59348a99daa28cab9f3b1307267bfe771d9db590b2641568'),
    ('005-design-analysis.sql', 'c4fdc329d4d83f5da28878ac1e9b1f8ced1ae39965a64146ec26c241d2b309bc'),
    ('006-client-git.sql', '08732a051247b81073cd19adbe4d1a3504ca1976442d8686de5a8a6da6c5edf2'),
    ('007-development-design.sql', '311ab4b617d50692601da5445c9f33ea4c626d5f434747dc716cc0f31443d263'),
    ('008-development-session.sql', 'b1e343a0a50edb770c5f7ed6ef1c521be1fbf356c0697e0016973cdd08843da2'),
    ('009-knowledge.sql', '00677d0c78690037971c17ac7a2316745f70bfe43311a08543fbc8a43202f411'),
    ('010-requirement-knowledge.sql', '8332843cf6b8d0915ec65083ed9346681f6701aadd232e1027ef1e961c610d9c'),
    ('011-record-knowledge.sql', '3b9b47b8f91ec52e6949945a8f15f72a80e42bf6c3ba8446a9dc6aa4540fb7c2'),
    ('012-system-graphs.sql', '8baa99bac959c97c5c355f5824efa9344e482e92044fbcf754fd684745ba5588'),
    ('013-delivery.sql', 'c893e3e65162b4f794569fc9abf3b6fc97436979306f702ba2300665d929933e'),
    ('014-graph-runner.sql', '17181f587103efa1c44420f14ed32598be7e7ef7d520c0c4a5b16cb097fc813e')
    ) AS expected(name, checksum)
    LEFT JOIN schema_migrations m USING(name)
    WHERE m.checksum IS DISTINCT FROM expected.checksum
  ) THEN
    RAISE EXCEPTION 'Vibe requires matching migrations 001 through 014';
  END IF;
  SELECT checksum INTO previous FROM schema_migrations WHERE name='015-multi-repository.sql';
  IF FOUND THEN
    IF previous IS DISTINCT FROM 'bcbeee25079f13851417a09ec237a9c8adc99c5b6bf45aa99a5f3c36644c9c4f' THEN
      RAISE EXCEPTION 'Migration 015 checksum mismatch';
    END IF;
    RAISE NOTICE 'Vibe migration 015 already applied';
    RETURN;
  END IF;
  ALTER TABLE systems ADD COLUMN repository_scopes jsonb NOT NULL DEFAULT '{}';
  ALTER TABLE graph_versions ADD COLUMN commits jsonb;
  -- Earlier multi-repository systems only indexed their primary repository.
  UPDATE system_graphs SET version=NULL, checked_at=NULL, runner_enabled=false, owner_seen=NULL
   WHERE sid IN (SELECT id FROM systems WHERE jsonb_array_length(repo->'additional')>0);
  DELETE FROM graph_versions WHERE sid IN (SELECT id FROM systems WHERE jsonb_array_length(repo->'additional')>0);
  UPDATE graph_jobs SET status='cancelled',lease=NULL,candidate=NULL,finished=now()
   WHERE status IN ('queued','running') AND sid IN (SELECT id FROM systems WHERE jsonb_array_length(repo->'additional')>0);
  UPDATE systems SET repository_scopes=jsonb_build_object(repo->>'bindingId',
    jsonb_build_object('directories',analysis_dirs,'design',design_cloud,'development',development_cloud))
   WHERE repo->>'bindingId' IS NOT NULL AND analysis_cloud;
  INSERT INTO schema_migrations(name, checksum) VALUES ('015-multi-repository.sql', 'bcbeee25079f13851417a09ec237a9c8adc99c5b6bf45aa99a5f3c36644c9c4f');
END;
$vibe$;
COMMIT;
