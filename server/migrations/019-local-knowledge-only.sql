-- Retain all published snapshots, references and history. Retire only code builds.
UPDATE graph_jobs SET status='cancelled',stage='已停用代码建库，请配置本地图谱目录',
  finished=now(),lease=NULL,expires=NULL,candidate=NULL,rerun=false
WHERE source_mode='repository' AND status IN ('queued','running');

UPDATE system_graphs SET mode='local', mode_revision=mode_revision+1,
  runner_enabled=false, owner_seen=NULL, checked_at=NULL
WHERE mode='repository';

ALTER TABLE system_graphs ALTER COLUMN mode SET DEFAULT 'local',
  ADD CONSTRAINT manual_directory_only CHECK (mode='local' AND NOT runner_enabled);
ALTER TABLE graph_versions ALTER COLUMN source_mode SET DEFAULT 'local';
ALTER TABLE graph_jobs ALTER COLUMN source_mode SET DEFAULT 'local';
