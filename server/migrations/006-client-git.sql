-- New bindings describe intent only. Existing snapshots and audit rows stay intact.
ALTER TABLE git_bindings ALTER COLUMN initial_sha DROP NOT NULL;
UPDATE git_tasks SET state='failed',finished=now(),message='仓库操作已移至 DSH 客户端'
 WHERE state='running';
UPDATE systems SET repo=CASE
  WHEN repo->>'source' LIKE 'https://%' THEN
    jsonb_build_object('source',repo->>'source','branch',repo->>'branch',
      'bindingId',coalesce(repo->>'bindingId',repo->>'dir'),'updated',repo->>'updated')
  ELSE '{"legacy":true}'::jsonb END
 WHERE repo IS NOT NULL;
