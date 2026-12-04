"""Prepare and locally rehearse an explicitly authorized AEGEA historical D1 import."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import sqlite3

ORIGIN = "aegea-monitoramento"
COLUMNS = {
    "sources": "id tenant_id type name base_url municipality territory scope priority schedule config_json status created_at updated_at provider deleted_at",
    "monitoring_terms": "id tenant_id term action match_type channels_json municipality territory priority status created_at updated_at",
    "mentions": """id tenant_id source_id external_id canonical_url author_name author_handle published_at captured_at title content
        content_hash channel municipality territory category sentiment relevance_score severity confidence status created_at
        matched_terms_json category_code municipality_code municipality_key classification_kind classification_status
        classification_policy_version classification_evidence_json risk_flags_json classified_at human_reviewed_at""",
    "cases": """id tenant_id title summary category severity confidence municipality territory status sla_due_at first_response_at
        resolved_at created_at updated_at category_code municipality_code municipality_key neighborhood pressure_level pressure_score
        mention_count unique_author_count source_count velocity_6h baseline_ratio last_mention_at classification_policy_version version grouping_mode""",
    "case_mentions": "case_id mention_id created_at",
}
SECRET = re.compile(r"(?i)(?:sk-(?:proj|svcacct)-[a-z0-9_-]{24,}|scp-live-[a-z0-9_-]{20,}|gh[pousr]_[a-z0-9]{24,}|https?://[^/\s]+:[^/\s]+@)")
REF = re.compile(r"[A-Za-z0-9_.:-]{3,100}")


def sql(value):
    if value is None:
        return "NULL"
    if isinstance(value, (int, float)) and math.isfinite(value):
        return str(value)
    if isinstance(value, str) and "\0" not in value:
        return "'" + value.replace("'", "''") + "'"
    raise ValueError("unsupported SQL value")


def compile_import(snapshot, digest, authorization):
    target = snapshot["target"]["id"]
    target_slug = snapshot["target"]["slug"]
    origin = snapshot["origin"]["id"]
    rows = snapshot["tables"]
    groups = tuple(COLUMNS)
    if set(rows) != set(groups) or not REF.fullmatch(authorization):
        raise ValueError("invalid scope")
    keys = {name: {row["id"] for row in rows[name]} for name in groups if name != "case_mentions"}
    target_guard = f"EXISTS(SELECT 1 FROM tenants WHERE id={sql(target)} AND slug={sql(target_slug)} AND status='active')"
    statements, merges = [], []
    for name, column_list in COLUMNS.items():
        cols = column_list.split()
        for source in rows[name]:
            row = {column:source.get(column) for column in cols}
            if name == "case_mentions":
                if row["case_id"] not in keys["cases"] or row["mention_id"] not in keys["mentions"]:
                    raise ValueError("orphan historical relation")
                identity = row["case_id"] + ":" + row["mention_id"]
                match = (f"case_id={sql(row['case_id'])} AND mention_id={sql(row['mention_id'])}"
                    f" AND EXISTS(SELECT 1 FROM cases WHERE id={sql(row['case_id'])} AND tenant_id={sql(target)})"
                    f" AND EXISTS(SELECT 1 FROM mentions WHERE id={sql(row['mention_id'])} AND tenant_id={sql(target)})")
                guard=f"{target_guard} AND {match.split(' AND ',2)[2]}"
                conflict="case_id,mention_id"
            else:
                identity = row["id"]
                row["tenant_id"] = target
                match = f"id={sql(identity)} AND tenant_id={sql(target)}"
                guard=target_guard
                conflict="id"
            if name == "sources":
                row["status"] = "paused"
                row["config_json"] = json.dumps({"bootstrap":{"origin":ORIGIN,"id":identity}},separators=(",",":"))
            if name == "mentions":
                if row["source_id"] is not None and row["source_id"] not in keys["sources"]:
                    raise ValueError("orphan historical source")
                if row["classification_status"]=="processing":
                    row["classification_status"]="pending"
            if name == "cases" and source.get("merged_into"):
                merged=source["merged_into"]
                if merged not in keys["cases"]:
                    raise ValueError("orphan case merge")
                merges.append(f"UPDATE cases SET merged_into={sql(merged)} WHERE {match} AND merged_into IS NULL"
                  f" AND EXISTS(SELECT 1 FROM bootstrap_origin WHERE tenant_id={sql(target)} AND entity='cases' AND origin_id={sql(identity)} AND batch_hash={sql(digest)});")
            selected=",".join(sql(row[column]) for column in cols)
            origin_md=",".join(map(sql,(target,ORIGIN,origin,name,identity,identity,digest,authorization)))
            # A replay can recover an already-provenance-tagged row. Never claim a
            # collision as imported: provenance is written only after an insert.
            statement=(f"INSERT INTO {name}({','.join(cols)}) SELECT {selected} WHERE {guard}"
                       f" ON CONFLICT({conflict}) DO NOTHING;")
            if len(statement.encode("utf-8"))>=95000:
                raise ValueError("row larger than D1 statement limit")
            statements.extend((statement,
                "INSERT INTO bootstrap_origin(tenant_id,origin_system,origin_tenant,entity,origin_id,destination_id,batch_hash,authorization_ref)"
                f" SELECT {origin_md} WHERE changes()=1;"))
    return statements+merges


def rehearse(statements, snapshot):
    with sqlite3.connect(":memory:") as db:
        db.execute("PRAGMA foreign_keys=ON")
        for path in sorted(Path("apps/api/migrations").glob("*.sql")):
            db.executescript(path.read_text(encoding="utf-8-sig"))
        db.execute("INSERT INTO tenants(id,slug,name) VALUES (?,?,?)",
                   (snapshot["target"]["id"],snapshot["target"]["slug"],"Destination QA"))
        db.executescript("\n".join(statements))
        stats={entity:db.execute(f"SELECT COUNT(*) FROM {entity}").fetchone()[0] for entity in COLUMNS}
        assert stats=={name:len(rows) for name,rows in snapshot["tables"].items()},stats
        provenance=db.execute("SELECT COUNT(*) FROM bootstrap_origin").fetchone()[0]
        assert provenance==sum(stats.values())
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
        db.executescript("\n".join(statements))
        assert db.execute("SELECT COUNT(*) FROM bootstrap_origin").fetchone()[0]==provenance
        assert db.execute("SELECT count(*) FROM sources WHERE status<>'paused'").fetchone()[0]==0
        assert db.execute("SELECT count(*) FROM integration_credentials").fetchone()[0]==0
        return stats


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("snapshot",type=Path)
    parser.add_argument("--authorization",required=True)
    parser.add_argument("--write-sql",type=Path)
    args=parser.parse_args()
    raw=args.snapshot.read_bytes()
    if SECRET.search(raw.decode("utf-8")):
        raise SystemExit("Import blocked: possible credential in exported payload.")
    digest=hashlib.sha256(raw).hexdigest()
    snapshot=json.loads(raw)
    statements=compile_import(snapshot,digest,args.authorization)
    stats=rehearse(statements,snapshot)
    if args.write_sql:
        with args.write_sql.open("x",encoding="utf-8") as file:
            file.write("\n".join(statements)+"\n")
    print(json.dumps({"mode":"dry_run","counts":stats,"snapshot_sha256":digest,
                      "replay_added":0,"sources_paused":stats["sources"],"applied":False}))


if __name__=="__main__":
    main()
