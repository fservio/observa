"""Exercise only Wrangler D1 local with wholly synthetic data and local backup."""
import argparse
import hashlib
import json
import pathlib
import re
import shutil
import sqlite3
import subprocess
import time
from contextlib import closing


def execute(repo, config, state, *arguments):
    cmd = ["node", str(repo / "node_modules/wrangler/bin/wrangler.js"), "d1", *arguments, "DB",
           "--local", "--config", str(config), "--persist-to", str(state)]
    start = time.monotonic()
    result = subprocess.run(cmd, cwd=repo, capture_output=True, timeout=150)
    if result.returncode:
        raise RuntimeError(result.stdout.decode(errors="replace")[-2000:] + result.stderr.decode(errors="replace")[-2000:])
    return round(time.monotonic() - start, 3)


def database_file(state):
    for path in (state / "v3/d1").rglob("*.sqlite"):
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as conn:
            if conn.execute("SELECT 1 FROM sqlite_schema WHERE name = 'd1_migrations'").fetchone():
                return path
    raise RuntimeError("D1 local database not found")


def inspect(path, count, with_fixture=False):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
        assert conn.execute("SELECT COUNT(*) FROM d1_migrations").fetchone()[0] == count
        names = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        assert {"users", "tenants", "mentions", "sentinel_alerts", "shield_rate_windows"} <= names
        assert ("ai_core_runs" in names) == (count >= 17)
        assert ("radar_reservations" in names) == (count >= 18)
        assert ("memory_versions" in names) == (count >= 19)
        assert ("atlas_service_grants" in names) == (count >= 20)
        assert ("semantic_vectors" in names) == (count >= 21)
        assert ("copilot_operations" in names) == (count >= 22)
        assert ("editor_drafts" in names) == (count >= 23)
        assert ("voice_recordings" in names) == (count >= 24)
        assert ("radio_intake" in names) == (count >= 25)
        assert ("forecast_snapshots" in names) == (count >= 26)
        assert ("response_events" in names) == (count >= 27)
        assert ("institutional_records" in names) == (count >= 28)
        assert ("pilot_plans" in names) == (count >= 29)
        assert ("finops_obligations" in names) == (count >= 30)
        assert ("onboarding_evidence" in names) == (count >= 31)
        assert ("finops_meter_entries" in names) == (count >= 32)
        assert ("finops_meter_dispatches" in names) == (count >= 33)
        assert ("bootstrap_origin" in names) == (count >= 34)
        if with_fixture:
            assert conn.execute("SELECT content FROM mentions WHERE id = 'qa-retained'").fetchone() == ("Registro sintético preservado",)
            assert conn.execute("SELECT role FROM users WHERE id = 'qa-user'").fetchone() == ("tenant_admin",)
        return sorted(names)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=pathlib.Path, required=True)
    parser.add_argument("--output-dir", type=pathlib.Path, required=True)
    args = parser.parse_args()
    repo, output = args.repo.resolve(), args.output_dir.resolve()
    if repo == output or repo in output.parents:
        parser.error("Use an isolated output directory outside the repository")
    output.mkdir(parents=True, exist_ok=False)
    files = sorted((repo / "apps/api/migrations").glob("*.sql"))
    latest = len(files)
    previous = latest - 1
    assert latest >= 17 and [int(re.match(r"^(\d{4})_", file.name)[1]) for file in files] == list(range(1, latest + 1))
    migrations = output / "migrations"
    migrations.mkdir()
    config = output / "wrangler.qa.json"
    config.write_text(json.dumps({"name": "observa-integration-local", "compatibility_date": "2026-09-01",
        "d1_databases": [{"binding": "DB", "database_name": "observa-integration-local",
           "database_id": "00000000-0000-4000-8000-000000000009", "migrations_dir": "migrations"}]}), encoding="utf-8")
    for file in files[:-1]:
        shutil.copyfile(file, migrations / file.name)
    upgrade = output / "upgrade"
    metrics = {"previous_from_empty_seconds": execute(repo, config, upgrade, "migrations", "apply")}
    target = database_file(upgrade)
    with closing(sqlite3.connect(target)) as conn:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.executescript("""
          INSERT INTO tenants (id,slug,name) VALUES ('qa','qa','Organização sintética');
          INSERT INTO users (id,tenant_id,name,email,password_hash,role)
            VALUES ('qa-user','qa','Usuário sintético','local@example.invalid','unused','tenant_admin');
          INSERT INTO mentions (id,tenant_id,content,content_hash,channel)
            VALUES ('qa-retained','qa','Registro sintético preservado','fixture-sha','rss');
        """)
    snapshot = output / f"schema-{previous:04d}.sqlite"
    with closing(sqlite3.connect(target)) as src, closing(sqlite3.connect(snapshot)) as dst:
        src.backup(dst)
    inspect(snapshot, previous, True)
    shutil.copyfile(files[-1], migrations / files[-1].name)
    metrics["upgrade_seconds"] = execute(repo, config, upgrade, "migrations", "apply")
    upgraded_schema = inspect(target, latest, True)
    metrics["idempotent_reapply_seconds"] = execute(repo, config, upgrade, "migrations", "apply")
    assert inspect(target, latest, True) == upgraded_schema
    clean = output / "clean"
    metrics["full_blank_seconds"] = execute(repo, config, clean, "migrations", "apply")
    assert inspect(database_file(clean), latest) == upgraded_schema
    # Restore to a separate local state directory with the same binding identity.
    restored = output / "restored"
    restored_path = restored / target.relative_to(upgrade)
    restored_path.parent.mkdir(parents=True)
    started = time.monotonic()
    with closing(sqlite3.connect(snapshot)) as src, closing(sqlite3.connect(restored_path)) as dst:
        src.backup(dst)
    assert inspect(restored_path, previous, True)
    metrics["restore_seconds"] = round(time.monotonic() - started, 3)
    metrics["upgrade_after_restore_seconds"] = execute(repo, config, restored, "migrations", "apply")
    assert inspect(restored_path, latest, True) == upgraded_schema
    report = {"commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip(),
              "scope": "wrangler_d1_local", "migrations": [file.name for file in files],
              "snapshot_sha256": hashlib.sha256(snapshot.read_bytes()).hexdigest(),
              "integrity": "ok", "foreign_key_violations": 0, "synthetic_records_preserved": True,
              "upgrade_from": previous, "upgrade_to": latest, "metrics": metrics}
    (output / "result.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report))


if __name__ == "__main__":
    main()
