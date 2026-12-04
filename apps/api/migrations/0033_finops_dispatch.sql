CREATE TABLE finops_meter_dispatches (
  meter_id INTEGER PRIMARY KEY REFERENCES finops_meter_entries(id),
  dispatched_ms INTEGER NOT NULL
);
CREATE TRIGGER finops_dispatch_immutable_update BEFORE UPDATE ON finops_meter_dispatches
BEGIN SELECT RAISE(ABORT,'finops_dispatch_immutable'); END;
CREATE TRIGGER finops_dispatch_immutable_delete BEFORE DELETE ON finops_meter_dispatches
BEGIN SELECT RAISE(ABORT,'finops_dispatch_immutable'); END;
