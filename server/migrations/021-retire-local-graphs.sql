-- Archived versions and record references remain readable. Stop old workers at upgrade.
UPDATE graph_jobs
   SET status='cancelled', stage='已改用企业知识库', finished=now(),
       lease=NULL, expires=NULL, candidate=NULL, rerun=false
 WHERE status IN ('queued','running');
UPDATE system_graphs
   SET enabled=false, directory_binding=NULL, owner_seen=NULL, mode_revision=mode_revision+1;
UPDATE graph_tickets SET expires=now() WHERE expires>now();
