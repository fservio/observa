"""Compile an audited, paused D1 import from explicitly approved public catalogue rows."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path

from catalog import ID, REFERENCE, clean_text, key, source_url


def utc(value):
    date = datetime.fromisoformat(value)
    if date.tzinfo is None:
        raise ValueError("timestamp_timezone_required")
    return date.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def audit(tenant, row_id, metadata):
    return ("INSERT INTO audit_logs(id,tenant_id,action,entity_type,entity_id,metadata_json) "
            "SELECT lower(hex(randomblob(16)))," + literal(tenant) +
            ",'bootstrap.approved_catalog_staged','catalog'," + literal(row_id) + "," +
            literal(json.dumps(metadata, ensure_ascii=False)) + " WHERE changes()=1;")


def prepare(raw, approval, now):
    required = {"tenant", "origin", "manifest_sha256", "reference", "expires_at", "sources", "terms"}
    if not isinstance(approval, dict) or set(approval) != required:
        raise ValueError("approval_fields")
    digest = hashlib.sha256(raw).hexdigest()
    tenant, origin, ref = (approval[k] for k in ("tenant", "origin", "reference"))
    if not all(isinstance(v, str) and ID.fullmatch(v) for v in (tenant, origin)) or not isinstance(ref, str) or not REFERENCE.fullmatch(ref):
        raise ValueError("approval_identity")
    expiry_raw=utc(approval["expires_at"])
    if approval["manifest_sha256"] != digest or datetime.fromisoformat(expiry_raw) <= now:
        raise ValueError("approval_expired_or_manifest_changed")
    document = json.loads(raw.decode("utf-8-sig"))
    if not isinstance(document, dict) or set(document) != {"sources", "terms"}:
        raise ValueError("catalog_only")
    result = {"sources": 0, "terms": 0}
    queries = []
    guard = ("EXISTS(SELECT 1 FROM tenants WHERE id=" + literal(tenant) +
             " AND status='active') AND julianday('now')<julianday(" + literal(expiry_raw) + ")")
    schemas = {"sources": {"id","created_at","name","url","kind"}, "terms": {"id","created_at","term"}}
    for group, maximum in (("sources",30), ("terms",50)):
        allowed, rows = approval[group], document[group]
        if not isinstance(allowed,list) or not isinstance(rows,list) or len(rows)>maximum or len(set(allowed))!=len(allowed):
            raise ValueError("catalog_scope")
        received = set()
        identities = set()
        for row in rows:
            if not isinstance(row,dict) or set(row)!=schemas[group]:
                raise ValueError("unexpected_fields")
            origin_id=row["id"]
            if not isinstance(origin_id,str) or not ID.fullmatch(origin_id) or origin_id in received:
                raise ValueError("duplicate_or_invalid_origin")
            received.add(origin_id)
            created=utc(row["created_at"])
            if datetime.fromisoformat(created)>now:
                raise ValueError("future_origin_date")
            row_id=key(tenant,group,origin+":"+origin_id)
            provenance={"origin":origin,"origin_id":origin_id,"origin_created_at":created,
                        "approval":ref,"manifest_sha256":digest}
            if group=="sources":
                url=source_url(row["url"])
                kind=row["kind"]
                if kind not in ("rss","news_portal","website"):
                    raise ValueError("public_source_kind")
                name=clean_text(row["name"],120)
                provider="rss" if kind=="rss" else "direct"
                values=[row_id,tenant,kind,provider,name,url,"paused",created,json.dumps({"bootstrap":provenance})]
                query=("INSERT INTO sources(id,tenant_id,type,provider,name,base_url,status,created_at,config_json) SELECT "+
                       ",".join(map(literal,values))+" WHERE "+guard+
                       " AND NOT EXISTS(SELECT 1 FROM sources WHERE tenant_id="+literal(tenant)+
                       " AND rtrim(base_url,'/')=rtrim("+literal(url)+",'/')) ON CONFLICT(id) DO NOTHING;")
                identity=url
            else:
                term=clean_text(row["term"],120)
                values=[row_id,tenant,term,"include","phrase","paused",created]
                query=("INSERT INTO monitoring_terms(id,tenant_id,term,action,match_type,status,created_at) SELECT "+
                       ",".join(map(literal,values))+" WHERE "+guard+
                       " ON CONFLICT DO NOTHING;")
                identity=term.casefold()
            if identity in identities:
                raise ValueError("duplicate_catalog_identity")
            identities.add(identity)
            queries.extend((query,audit(tenant,row_id,provenance)))
        if received!=set(allowed):
            raise ValueError("off_scope_origin")
        result[group]=len(received)
    return result,"\n".join(queries)+"\n"


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("catalogue",type=Path)
    parser.add_argument("approval",type=Path)
    parser.add_argument("--write-sql",type=Path,help="Create an SQL file for DBA review. No network or database action.")
    args=parser.parse_args()
    try:
        counts,sql=prepare(args.catalogue.read_bytes(),json.loads(args.approval.read_text(encoding="utf-8-sig")),datetime.now(timezone.utc))
        if not sum(counts.values()):
            raise ValueError("empty_scope")
        if args.write_sql:
            with args.write_sql.open("x",encoding="utf-8") as file:
                file.write(sql)
        print(json.dumps({"status":"prepared","paused":counts,"wrote_sql":bool(args.write_sql),"applied":False}))
        return 0
    except (ValueError,OSError,TypeError,KeyError) as error:
        print(json.dumps({"status":"blocked","reason":str(error) if isinstance(error,ValueError) else type(error).__name__}))
        return 2


if __name__=="__main__":
    raise SystemExit(main())
