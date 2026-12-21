CREATE TABLE composition_runs (
 id uuid PRIMARY KEY,
 requirement_id uuid UNIQUE REFERENCES requirement_runs,
 stage_id uuid UNIQUE REFERENCES stage_runs,
 snapshot jsonb NOT NULL,
 CHECK (num_nonnulls(requirement_id,stage_id)=1 AND id=coalesce(requirement_id,stage_id))
);
CREATE TABLE composition_steps (
 run_id uuid REFERENCES composition_runs, position integer CHECK(position>0),
 attempt integer CHECK(attempt>0), version integer NOT NULL REFERENCES method_versions,
 state jsonb NOT NULL, updated timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(run_id,position,attempt)
);
CREATE TABLE composition_events (
 run_id uuid REFERENCES composition_runs, request_id uuid, position integer NOT NULL,
 attempt integer NOT NULL, op text NOT NULL, input_hash text NOT NULL,
 receipt jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(run_id,request_id),
 FOREIGN KEY(run_id,position,attempt) REFERENCES composition_steps
);
