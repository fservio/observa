import json, pathlib, tempfile, subprocess, unittest
from unittest.mock import patch
import audit

class TestAudit(unittest.TestCase):
    def setUp(self):
        self.manifest = {"modules": [{"id":"OBS-005","name":"Sentinel","paths":["a","b"],"migration_markers":["sentinel"]}]}
    def test_all(self):
        self.assertEqual(audit.inventory({"a","b","apps/api/migrations/010_sentinel.sql"},self.manifest)[0]["status"],"FOUND")
    def test_missing_migration(self):
        self.assertEqual(audit.inventory({"a","b"},self.manifest)[0]["status"],"PARTIAL")
    def test_partial(self):
        self.assertEqual(audit.inventory({"a"},self.manifest)[0]["missing"],["b"])
    def test_absent(self):
        self.assertEqual(audit.inventory(set(),self.manifest)[0]["status"],"NOT_FOUND")
    def test_migration_wrong_directory(self):
        self.assertEqual(audit.inventory({"a","b","migration/sentinel.sql"},self.manifest)[0]["status"],"PARTIAL")
    def test_migration_case(self):
        self.assertEqual(audit.inventory({"a","b","apps/api/migrations/010_SENTINEL.sql"},self.manifest)[0]["status"],"FOUND")
    def test_missing_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertFalse(audit.scripts(pathlib.Path(tmp),set())["."]["test"])
    def test_scripts_type(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp)
            (root/"package.json").write_text('{"scripts":{"test":"vitest run","build":false,"typecheck":""}}')
            self.assertEqual(audit.scripts(root,{"package.json"})["."],{"test":True,"build":False,"typecheck":False})
    def test_run_failure(self):
        import sys
        result,_=audit.run(pathlib.Path.cwd(),[sys.executable,"-c","raise SystemExit(9)"])
        self.assertEqual(result["exit_code"],9)
        self.assertEqual(result["status"],"FAIL")
    def test_run_missing(self):
        result,_=audit.run(pathlib.Path.cwd(),["__nonexistent_observa_test__"])
        self.assertEqual(result["status"],"FAIL")
    def test_workspace_totals_reject_skipped_or_missing(self):
        sample = b"> @observa/api@1.0 test\nTests 3 passed (3)\n> @observa/web@1.0 test\nTests 4 passed | 1 skipped (5)\n"
        self.assertEqual(audit.workspace_test_counts(sample), {"apps/api": 3})

    def test_integration_fixture(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp)
            def git(*args):
                subprocess.run(["git",*args],cwd=root,check=True,capture_output=True)
            git("init");git("config","user.email","fixture@example.invalid");git("config","user.name","Fixture")
            manifest=json.loads((audit.HERE/"inventory.json").read_text())
            for module in manifest["modules"]:
                for name in module["paths"]:
                    p=root/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text("fixture")
                for marker in module["migration_markers"]:
                    p=root/"apps/api/migrations"/("001_"+marker+".sql")
                    p.parent.mkdir(parents=True,exist_ok=True);p.write_text("-- fixture")
            for loc in [".",*audit.WORKSPACES]:
                p=root/loc/"package.json";p.parent.mkdir(parents=True,exist_ok=True)
                p.write_text(json.dumps({"scripts":{k:"echo fixture" for k in audit.CHECKS}}))
            (root/"package-lock.json").write_text("{}")
            git("add",".");git("commit","-m","fixture")
            report=audit.audit(root)
            self.assertTrue(all(m["status"]=="FOUND" for m in report["modules"]))
            self.assertEqual(report["automated_status"],"BLOCKED")
            self.assertEqual(report["release_status"],"NOT_APPROVED")
            self.assertTrue(all(v["status"]=="NOT_RUN" for v in report["automated_checks"].values()))
            self.assertFalse(report["dirty_after"])
            # Simulate successful npm commands, but use actual Git/Node inspection.
            original=audit.run
            def fake(repo,args,timeout=900):
                if args[:2]==["npm","run"]:
                    sample = b"> @observa/api@0.1.0 test\nTests 3 passed (3)\n> @observa/web@0.1.0 test\nTests 4 passed (4)\n"
                    return {"status":"PASS","exit_code":0,"seconds":0}, sample if args[-1] == "test" else b""
                if args==["node","--version"]:
                    return {"status":"PASS","exit_code":0,"seconds":0},b"v22.0.0"
                return original(repo,args,timeout)
            with patch.object(audit,"run",side_effect=fake):
                report=audit.audit(root,True)
                self.assertEqual(report["automated_status"],"CHECKS_PASSED")
                self.assertEqual(report["release_status"],"NOT_APPROVED")
                (root/"dirty.txt").write_text("fixture")
                report=audit.audit(root,True)
                self.assertTrue(report["dirty_before"])
                self.assertTrue(all(v["status"]=="BLOCKED" for v in report["automated_checks"].values()))
                self.assertEqual(report["release_status"],"NOT_APPROVED")

if __name__=="__main__":
    unittest.main()
