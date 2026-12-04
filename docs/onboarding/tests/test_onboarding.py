import copy
import json
import unittest
from pathlib import Path
from onboarding_check import evaluate, PHASES

def fixture():
    commit="a"*40
    d={"commit":commit,"open_p0_p1":[],"budget":{"total_before_cents":100000,
        "total_next_cents":794000,"infra_before_cents":10000,"infra_next_cents":40000,
        "pilot_infra_cents":40000,"horizon":"first_six_months","reconciliation_ref":"cost:1"},"tenants":{}}
    for t,loc,stations in [("ADT",["Teresina urbana"],1),("ADP",["Picos","Parnaíba"],2)]:
        e={"status":"passed","commit":commit,"scope_ref":"scope:"+t,
           "ref":"synthetic:1","executor":"operator","reviewer":"reviewer"}
        d["tenants"][t]={"territories":loc,"scope_ref":"scope:"+t,"digital_sources":15,
            "radio_stations":stations,"radio_minutes":stations*1320,"radio_scope":"included",
            "radio_decision":dict(e),"checks":{k:dict(e) for k in PHASES["recurring"]}}
    return d
class Tests(unittest.TestCase):
    def blocked(self,d,phase="pilot"):
        r=evaluate(d,phase)
        self.assertEqual(r["status"],"blocked")
        self.assertFalse(r["authorization"])
    def test_good_all_phases(self):
        for phase in PHASES:
            r=evaluate(fixture(),phase)
            self.assertEqual(r["status"],"eligible_for_human_review")
            self.assertFalse(r["authorization"])
    def test_blank(self):
        self.blocked(json.loads((Path(__file__).resolve().parents[1]/"dossier.template.json").read_text()))
    def test_nonobject(self): self.blocked([])
    def test_missing_tenant(self):
        d=fixture(); del d["tenants"]["ADT"]; self.blocked(d)
    def test_extra_tenant(self):
        d=fixture(); d["tenants"]["X"]={}; self.blocked(d)
    def test_territory(self):
        d=fixture(); d["tenants"]["ADT"]["territories"]=["Teresina rural"]; self.blocked(d)
    def test_commit(self):
        d=fixture(); d["commit"]="main"; self.blocked(d)
    def test_p0(self):
        d=fixture(); d["open_p0_p1"]=["P0"]; self.blocked(d)
    def test_unknown_blockers(self):
        d=fixture(); d["open_p0_p1"]=None; self.blocked(d)
    def test_self_review(self):
        d=fixture(); e=d["tenants"]["ADT"]["checks"]["training"]; e["reviewer"]=e["executor"]; self.blocked(d)
    def test_other_commit(self):
        d=fixture(); d["tenants"]["ADT"]["checks"]["training"]["commit"]="b"*40; self.blocked(d)
    def test_other_scope(self):
        d=fixture(); d["tenants"]["ADP"]["checks"]["training"]["scope_ref"]="scope:ADT"; self.blocked(d)
    def test_no_training(self):
        d=fixture(); del d["tenants"]["ADP"]["checks"]["training"]; self.blocked(d,"g12")
    def test_g12_before_rc2(self):
        d=fixture(); del d["tenants"]["ADT"]["checks"]["rc2"]
        self.assertEqual(evaluate(d,"g12")["status"],"eligible_for_human_review"); self.blocked(d)
    def test_no_start_order(self):
        d=fixture(); del d["tenants"]["ADT"]["checks"]["start_order"]; self.blocked(d)
    def test_ga_not_rc2(self):
        d=fixture(); del d["tenants"]["ADP"]["checks"]["ga"]
        self.assertEqual(evaluate(d,"pilot")["status"],"eligible_for_human_review"); self.blocked(d,"recurring")
    def test_contract_missing(self):
        d=fixture(); del d["tenants"]["ADT"]["checks"]["recurring_contract"]; self.blocked(d,"recurring")
    def test_sources_cap(self):
        d=fixture(); d["tenants"]["ADT"]["digital_sources"]=16; self.blocked(d)
    def test_radio_cap(self):
        d=fixture(); d["tenants"]["ADT"]["radio_stations"]=2; self.blocked(d)
    def test_radio_minutes(self):
        d=fixture(); d["tenants"]["ADT"]["radio_minutes"]=1321; self.blocked(d)
    def test_radio_excluded(self):
        d=fixture(); t=d["tenants"]["ADT"]; t.update(radio_scope="excluded",radio_stations=0,radio_minutes=0)
        self.assertEqual(evaluate(d)["status"],"eligible_for_human_review")
        t["radio_minutes"]=1; self.blocked(d)
    def test_radio_no_decision(self):
        d=fixture(); d["tenants"]["ADT"]["radio_decision"]=None; self.blocked(d)
    def test_budget_cap(self):
        d=fixture(); d["budget"]["total_before_cents"]=5000000; self.blocked(d)
    def test_infra_cap(self):
        d=fixture(); d["budget"]["total_before_cents"]=250000; d["budget"]["infra_before_cents"]=220000; self.blocked(d)
    def test_pilot_infra_cap(self):
        d=fixture(); d["budget"]["infra_next_cents"]=41000; d["budget"]["pilot_infra_cents"]=41000; self.blocked(d)
    def test_budget_boolean(self):
        d=fixture(); d["budget"]["infra_before_cents"]=True; self.blocked(d)
    def test_budget_negative(self):
        d=fixture(); d["budget"]["infra_before_cents"]=-1; self.blocked(d)
    def test_budget_horizon(self):
        d=fixture(); d["budget"]["horizon"]="later"; self.blocked(d)
    def test_no_reconciliation(self):
        d=fixture(); d["budget"]["reconciliation_ref"]=None; self.blocked(d)
    def test_inconsistent_budget(self):
        d=fixture(); d["budget"]["infra_next_cents"]=100; self.blocked(d)
    def test_pending_check(self):
        d=fixture(); d["tenants"]["ADT"]["checks"]["training"]["status"]="pending"; self.blocked(d)
if __name__=="__main__": unittest.main()
