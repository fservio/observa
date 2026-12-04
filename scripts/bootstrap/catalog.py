"""Validate candidate public sources and terms. Apply mode is limited to a local QA SQLite target."""
import argparse
import hashlib
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

ID = re.compile(r"[A-Za-z0-9_-]{1,100}")
REFERENCE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,149}")
HOST = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}")

def source_url(value):
    url = urlsplit(value)
    host = url.hostname or ""
    if (url.scheme != "https" or not HOST.fullmatch(host) or
        url.netloc != host or url.query or url.fragment or "\\" in url.path or
        any(ord(char) < 32 for char in value)):
        raise ValueError("unsafe_url")
    return urlunsplit(("https", host, url.path.rstrip("/") or "/", "", ""))

def clean_text(value, limit):
    if not isinstance(value, str) or not value.strip() or len(value) > limit or any(ord(c) < 32 for c in value):
        raise ValueError("invalid_text")
    return " ".join(value.split())

def plan(document):
    if not isinstance(document,dict) or set(document)!={"sources","terms"}:
        raise ValueError("unsupported_manifest_fields")
    sources= {}; terms={}
    duplicates = {"sources":0,"terms":0}
    rejected = []
    if not isinstance(document["sources"],list) or not isinstance(document["terms"],list) or len(document["sources"])>30 or len(document["terms"])>50:
        raise ValueError("pilot_limits")
    for index,item in enumerate(document["sources"]):
        try:
            if not isinstance(item,dict) or set(item)!={"name","url","kind","review"} or item["kind"] not in ("rss","website"):
                raise ValueError("unsupported_source_fields")
            name=clean_text(item["name"],120)
            review=clean_text(item["review"],200)
            url=source_url(item["url"])
            if url in sources:
                duplicates["sources"]+=1
                if sources[url]["kind"]!=item["kind"]:
                    raise ValueError("conflicting_source_kind")
            else:
                sources[url]={"name":name,"url":url,"kind":item["kind"],"review":review}
        except (ValueError,TypeError,AttributeError) as error:
            rejected.append({"kind":"source","position":index+1,"reason":str(error) if isinstance(error,ValueError) else "invalid_input"})
    for index,item in enumerate(document["terms"]):
        try:
            term=clean_text(item,120)
            if term.casefold() in terms:
                duplicates["terms"]+=1
            terms.setdefault(term.casefold(),term)
        except ValueError:
            rejected.append({"kind":"term","position":index+1,"reason":"invalid_text"})
    return list(sources.values()),list(terms.values()),duplicates,rejected

def key(tenant,group,value):
    return "bootstrap-"+hashlib.sha256(f"{tenant}\n{group}\n{value}".encode()).hexdigest()[:36]

def stage_local(database,tenant,approval,digest,sources,terms):
    counts={"sources":0,"terms":0}
    if not database.is_file() or database.suffix not in (".sqlite",".sqlite3"):
        raise ValueError("local_fixture_required")
    if not ID.fullmatch(tenant) or not REFERENCE.fullmatch(approval):
        raise ValueError("tenant_or_approval_invalid")
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM tenants WHERE id=? AND slug LIKE 'qa-%' AND status='active'",(tenant,)).fetchone():
            raise ValueError("local_qa_tenant_required")
        for item in sources:
            context=json.dumps({"bootstrap":{"approval":approval,"manifest_sha256":digest,"review":item["review"]}})
            cursor=db.execute("""INSERT OR IGNORE INTO sources(id,tenant_id,type,provider,name,base_url,status,config_json)
                SELECT ?,?,?,?,?,?,'paused',? WHERE NOT EXISTS(
                  SELECT 1 FROM sources WHERE tenant_id=? AND rtrim(base_url,'/')=rtrim(?,'/'))""",
                (key(tenant,"source",item["url"]),tenant,item["kind"],"rss" if item["kind"]=="rss" else "direct",
                 item["name"],item["url"],context,tenant,item["url"]))
            counts["sources"]+=cursor.rowcount
        for term in terms:
            cursor=db.execute("""INSERT OR IGNORE INTO monitoring_terms(id,tenant_id,term,action,match_type,status)
                VALUES(?,?,?,'include','phrase','paused')""",(key(tenant,"term",term.casefold()),tenant,term))
            counts["terms"]+=cursor.rowcount
        if any(counts.values()):
            db.execute("""INSERT INTO audit_logs(id,tenant_id,action,entity_type,metadata_json)
                VALUES(lower(hex(randomblob(16))),?,'bootstrap.fixture_staged','catalog',?)""",
                (tenant,json.dumps({"approval":approval,"manifest_sha256":digest,"inserted":counts})))
    return counts

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("manifest",type=Path)
    parser.add_argument("--stage-local",type=Path)
    parser.add_argument("--tenant")
    parser.add_argument("--approval-ref")
    args=parser.parse_args()
    try:
        raw=args.manifest.read_bytes()
        if len(raw)>100000:
            raise ValueError("manifest_too_large")
        sources,terms,duplicates,rejected=plan(json.loads(raw.decode("utf-8-sig")))
        digest=hashlib.sha256(raw).hexdigest()
        report={"mode":"dry_run","manifest_sha256":digest,"candidates":{"sources":len(sources),"terms":len(terms)},
                "duplicates":duplicates,"divergences":rejected,"installed":None,"production_authorized":False}
        if args.stage_local and not rejected:
            report["installed"]=stage_local(args.stage_local,args.tenant or "",args.approval_ref or "",digest,sources,terms)
            report["mode"]="local_qa_only"
        print(json.dumps(report,ensure_ascii=False))
        return 2 if rejected else 0
    except (OSError,UnicodeError,ValueError,sqlite3.Error) as error:
        print(json.dumps({"status":"blocked","category":type(error).__name__}))
        return 2

if __name__=="__main__":
    raise SystemExit(main())
