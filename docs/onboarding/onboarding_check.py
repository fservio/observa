"""Offline formal validation; never grants access, starts capture or approves release."""
import argparse
import json
import re
from pathlib import Path

TENANTS = {"ADT", "ADP"}
BASE = ("scope", "roles", "access_tests", "data_authorization", "retention",
        "sources", "training", "support", "stop_drill", "baseline_plan", "signed_pilot")
PILOT = ("rc2", "start_order")
RECURRENT = ("pilot_acceptance", "ga", "recurring_contract", "capacity", "financial_review")
PHASES = {"g12": BASE, "pilot": BASE+PILOT, "recurring": BASE+PILOT+RECURRENT}
COMMIT = re.compile(r"[0-9a-f]{40}(?:[0-9a-f]{24})?")
REF = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,199}")
def ref(v):
    return isinstance(v, str) and bool(REF.fullmatch(v))
def amount(v):
    return type(v) is int and 0 <= v <= 10**12
def evaluate(d, phase="pilot"):
    errors = []
    def need(condition, label):
        if not condition:
            errors.append(label)
    if phase not in PHASES:
        raise ValueError("unknown phase")
    if not isinstance(d, dict):
        return {"status":"blocked", "issues":["invalid dossier"], "authorization":False}
    commit = d.get("commit")
    need(isinstance(commit,str) and bool(COMMIT.fullmatch(commit)), "commit absent/invalid")
    need(d.get("open_p0_p1") == [] and isinstance(d.get("open_p0_p1"),list), "P0/P1 absent or unresolved")
    budget = d.get("budget")
    fields = ("total_before_cents", "total_next_cents", "infra_before_cents", "infra_next_cents", "pilot_infra_cents")
    if not isinstance(budget,dict) or not all(amount(budget.get(k)) for k in fields):
        errors.append("budget incomplete")
    else:
        t,n,i,j,b = (budget[k] for k in fields)
        need(i<=t and j<=n and b<=j, "budget inconsistent")
        need(t+n<=5000000, "project budget exceeded")
        # Conservative cap: only evaluate if within first-six-month planning horizon.
        need(budget.get("horizon")=="first_six_months", "budget horizon requires manual reconciliation")
        need(i+j<=250000, "six-month infrastructure cap exceeded")
        need(b<=40000, "pilot infrastructure cap exceeded")
        need(ref(budget.get("reconciliation_ref")), "missing budget reconciliation evidence")
    tenants = d.get("tenants")
    if not isinstance(tenants,dict) or set(tenants)!=TENANTS:
        errors.append("exact ADT and ADP required")
        tenants = tenants if isinstance(tenants,dict) else {}
    total_sources=total_radios=total_minutes=0
    def evidence(v, label, expected_scope):
        if not isinstance(v,dict):
            errors.append(label+": missing evidence"); return
        valid=(v.get("status")=="passed" and v.get("commit")==commit and
               v.get("scope_ref")==expected_scope and ref(expected_scope) and
               all(ref(v.get(k)) for k in ("ref","executor","reviewer")) and
               v.get("executor")!=v.get("reviewer"))
        need(valid,label+": incomplete or unreviewed")
    for tenant in sorted(TENANTS):
        t=tenants.get(tenant)
        if not isinstance(t,dict):
            errors.append(tenant+": missing"); continue
        expected = ["Teresina urbana"] if tenant=="ADT" else ["Picos","Parnaíba"]
        need(t.get("territories")==expected, tenant+": scope mismatch")
        scope=t.get("scope_ref")
        need(ref(scope),tenant+": scope reference absent")
        ds,rs,mins=(t.get(k) for k in ("digital_sources","radio_stations","radio_minutes"))
        if not all(amount(v) for v in (ds,rs,mins)):
            errors.append(tenant+": missing source limits")
        else:
            total_sources+=ds; total_radios+=rs; total_minutes+=mins
            radio=t.get("radio_scope")
            if radio=="excluded":
                need(rs==0 and mins==0, tenant+": excluded radio volume")
                evidence(t.get("radio_decision"),tenant+": radio exclusion",scope)
            elif radio=="included":
                need(1<=rs<=3 and 0<mins<=rs*22*60,tenant+": invalid radio scope")
                evidence(t.get("radio_decision"),tenant+": radio authorization",scope)
            else: errors.append(tenant+": radio decision pending")
        checks=t.get("checks")
        if not isinstance(checks,dict): checks={}
        for name in PHASES[phase]:
            evidence(checks.get(name), tenant+":"+name,scope)
    need(total_sources<=30,"digital source cap exceeded")
    need(total_radios<=3,"radio station cap exceeded")
    need(total_minutes<=3960,"radio minutes cap exceeded")
    return {"phase":phase,"status":"blocked" if errors else "eligible_for_human_review",
            "issues":errors,"authorization":False,
            "note":"Formal consistency only; evidence authenticity, current permissions and human approval are external."}

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("dossier",type=Path)
    parser.add_argument("--phase",choices=PHASES,default="pilot")
    args=parser.parse_args()
    try:
        result=evaluate(json.loads(args.dossier.read_text(encoding="utf-8")),args.phase)
    except (OSError,ValueError) as exc:
        result={"status":"blocked","issues":["unreadable or invalid dossier"],"authorization":False}
    print(json.dumps(result,ensure_ascii=False,indent=2))
    return 2 if result["status"]=="blocked" else 0
if __name__=="__main__":
    raise SystemExit(main())
