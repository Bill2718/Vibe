-- Retire only legacy scheduled local scans, preserving manual and Git jobs.
UPDATE graph_jobs SET status='cancelled', stage='已取消定时检查', finished=now(), lease=NULL, candidate=NULL
WHERE source_mode='local' AND trigger='scheduled' AND status IN ('queued','running');
