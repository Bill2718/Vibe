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
