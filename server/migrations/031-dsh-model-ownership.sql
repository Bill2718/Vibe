-- Existing development sessions were started with the previous model-control
-- contract. Require a new session under the DSH-owned model contract.
UPDATE stage_runs SET stopped=now()
WHERE stage IN ('devDesign','dev') AND stopped IS NULL AND result IS NULL AND expires>now();
