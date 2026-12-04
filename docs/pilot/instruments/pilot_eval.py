"""Avaliação formal local de metas propostas. Não autoriza operação."""
import argparse, json, math, statistics
from pathlib import Path
TENANTS = ("ADT","ADP")
def count(x):
    return type(x) is int and 0 <= x <= 10**9
def number(x):
    return type(x) in (int,float) and 0 <= x <= 10**12 and math.isfinite(x)
def ref(x):
    return isinstance(x,str) and 0 < len(x.strip()) <= 512
def verdict(value, target, minimum, n, lower=True):
    if n < minimum: return {"status":"inconclusive","value":value,"n":n}
    return {"status":"pass" if (value>=target if lower else value<=target) else "fail","value":value,"n":n}
def ratio(obj, target, minimum, lower=True, bounded=True):
    if not isinstance(obj,dict) or not ref(obj.get("evidence")): return {"status":"inconclusive"}
    a,b=obj.get("numerator"),obj.get("denominator")
    if not count(a) or not count(b) or (bounded and a>b): return {"status":"invalid"}
    if b==0: return {"status":"inconclusive","n":0}
    return verdict(a/b,target,minimum,b,lower)
def latency(obj,target,minimum,median=False):
    if not isinstance(obj,dict) or not ref(obj.get("evidence")): return {"status":"inconclusive"}
    values, eligible=obj.get("values"),obj.get("eligible")
    if not isinstance(values,list) or not count(eligible) or len(values)>eligible or len(values)>100000 or not all(number(v) for v in values): return {"status":"invalid"}
    if not values or len(values)/eligible < .9: return {"status":"inconclusive","n":len(values)}
    s=sorted(values)
    v=statistics.median(s) if median else s[math.ceil(.95*len(s))-1]
    return verdict(v,target,minimum,len(s),False)
def check(obj, key, expected=True):
    return isinstance(obj,dict) and obj.get(key) is expected and ref(obj.get(key+"_evidence"))
def evaluate(d):
    if not isinstance(d,dict): return {"status":"invalid","blockers":["dossier"]}
    blockers=[]; reports={}
    # All declarations require references; evidence authenticity is not checked.
    for k in ("rc2_approved","scope_signed","sources_authorized","privacy_approved","negative_security_tests_passed","baseline_comparable"):
        if not check(d,k): blockers.append(k)
    if not ref(d.get("commit")) or not ref(d.get("period")): blockers.append("commit_or_period")
    if not ref(d.get("executor")) or not ref(d.get("reviewer")) or str(d.get("executor","")).strip().casefold()==str(d.get("reviewer","")).strip().casefold(): blockers.append("independent_review")
    for k in ("p0_p1_open","critical_incidents","critical_factual_errors"):
        if type(d.get(k)) is not int or d[k]!=0 or not ref(d.get(k+"_evidence")): blockers.append(k)
    finance=d.get("finance")
    if not isinstance(finance,dict) or not ref(finance.get("evidence")): blockers.append("finance")
    else:
        keys=("realized","committed_unpaid","unknown_reserves","prior_six_months","approved_month_cap")
        if not all(number(finance.get(k)) for k in keys): blockers.append("finance_invalid")
        else:
            month=sum(finance[k] for k in keys[:3])
            if month>min(400,finance["approved_month_cap"])+1e-8 or month+finance["prior_six_months"]>2500+1e-8: blockers.append("finance_limit")
    tenants=d.get("tenants")
    if not isinstance(tenants,dict) or set(tenants)!=set(TENANTS): return {"status":"invalid","blockers":blockers+["tenant_set"]}
    for tenant in TENANTS:
        t=tenants[tenant]
        if not isinstance(t,dict): blockers.append(tenant+":invalid"); continue
        m={}
        for k,target,minimum in [("coverage",.95,20),("precision",.85,30),("recall",.80,30),("critical_traceability",1,20),("commitments_on_time",.90,10)]:
            m[k]=ratio(t.get(k),target,minimum)
        for k,target,minimum,med in [("digital_detection",30,20,False),("acknowledgement",60,20,False),("assignment",60,20,False),("editorial_review",60,10,True)]:
            m[k]=latency(t.get(k),target,minimum,med)
        # precision and recall must originate from a consistent independent sample.
        if all(isinstance(t.get(k),dict) for k in ("precision","recall")):
            a,b=t["precision"].get("numerator"),t["recall"].get("numerator")
            if count(a) and count(b) and a!=b: blockers.append(tenant+":inconsistent_tp")
        if not check(t,"independent_sample"): blockers.append(tenant+":independent_sample")
        scope=t.get("radio_scope")
        if scope=="excluded" and ref(t.get("radio_scope_evidence")):
            m["radio"]={"status":"out_of_scope"}
        elif scope=="included" and ref(t.get("radio_scope_evidence")):
            m["radio_latency"]=latency(t.get("radio_latency"),5,20)
            m["radio_wer"]=ratio(t.get("radio_wer"),.25,1000,False,False)
            stations=t.get("radio_stations")
            if not isinstance(stations,dict) or not 1<=len(stations)<=(1 if tenant=="ADT" else 2) or not all(ref(k) for k in stations):
                m["radio_coverage"]={"status":"invalid"}
            else:
                for name,r in stations.items():
                    m["radio_coverage:"+name]=ratio(r,.95,10)
        else: m["radio"]={"status":"inconclusive"}
        reports[tenant]=m
    statuses=[v["status"] for m in reports.values() for v in m.values()]
    if blockers or "invalid" in statuses or "fail" in statuses: status="blocked"
    elif "inconclusive" in statuses: status="inconclusive"
    else: status="eligible_for_human_review"
    return {"status":status,"blockers":blockers,"tenants":reports,"automatic_approval":False}
def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("dossier",type=Path)
    args=ap.parse_args()
    try:
        if args.dossier.stat().st_size>5_000_000: raise ValueError("dossier too large")
        d=json.loads(args.dossier.read_text(encoding="utf-8"),parse_constant=lambda x: (_ for _ in ()).throw(ValueError(x)))
        result=evaluate(d)
    except (OSError,ValueError,TypeError,OverflowError) as e:
        result={"status":"invalid","blockers":["malformed_or_unreadable_dossier"],"automatic_approval":False}
    print(json.dumps(result,ensure_ascii=False,indent=2,allow_nan=False))
    return 0 if result["status"]=="eligible_for_human_review" else 2
if __name__=="__main__": raise SystemExit(main())
