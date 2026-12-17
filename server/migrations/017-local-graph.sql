ALTER TABLE system_graphs
  ADD COLUMN mode text NOT NULL DEFAULT 'repository' CHECK (mode IN ('repository','local')),
  ADD COLUMN mode_revision integer NOT NULL DEFAULT 0,
  ADD COLUMN directory_binding uuid,
  ADD COLUMN local_digest text,
  ADD CONSTRAINT local_binding_only CHECK (mode='local' OR directory_binding IS NULL);
ALTER TABLE graph_versions ADD COLUMN source_mode text NOT NULL DEFAULT 'repository';
ALTER TABLE graph_jobs ADD COLUMN source_mode text NOT NULL DEFAULT 'repository';
