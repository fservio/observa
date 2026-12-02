#!/usr/bin/env python3
"""OBS-009: local inventory and optional checks. Never grants release approval."""
import argparse, json, pathlib, subprocess, time, sys, shutil, re
from datetime import datetime, timezone

HERE = pathlib.Path(__file__).resolve().parent
CHECKS = ["typecheck", "test", "build"]
WORKSPACES = ["apps/api", "apps/web"]

def run(repo, args, timeout=900):
    started = time.monotonic()
    try:
        if args[0] == "npm" and sys.platform == "win32":
            npm = shutil.which("npm.cmd") or shutil.which("npm.exe")
            if npm is None:
                raise FileNotFoundError("npm")
            args = [npm, *args[1:]]
        result = subprocess.run(args, cwd=repo, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=timeout, check=False)
        return {"status": "PASS" if result.returncode == 0 else "FAIL",
                "exit_code": result.returncode, "seconds": round(time.monotonic()-started, 2)}, result.stdout
    except (OSError, subprocess.TimeoutExpired) as exc:
        return {"status": "FAIL", "reason": type(exc).__name__,
                "seconds": round(time.monotonic()-started, 2)}, b""

def git(repo, *args):
    result, data = run(repo, ["git", *args], timeout=30)
    if result["status"] != "PASS":
        raise ValueError("Git inspection failed: " + args[0])
    return data

def tracked(repo):
    return set(p.decode("utf-8", errors="surrogateescape") for p in
               git(repo, "ls-files", "-z").split(b"\0") if p)

def inventory(paths, manifest):
    rows = []
    for module in manifest["modules"]:
        present = [p for p in module["paths"] if p in paths]
        missing = [p for p in module["paths"] if p not in paths]
        migrations = {}
        for marker in module["migration_markers"]:
            migrations[marker] = sorted(p for p in paths if
                p.startswith("apps/api/migrations/") and p.endswith(".sql") and
                marker.lower() in pathlib.PurePosixPath(p).name.lower())
        state = ("FOUND" if not missing and all(migrations.values()) else
                 "PARTIAL" if present or any(migrations.values()) else "NOT_FOUND")
        rows.append({"id": module["id"], "name": module["name"], "status": state,
                     "present": present, "missing": missing, "migration_candidates": migrations,
                     "note": "Path evidence only; renamed/refactored implementations require review."})
    return rows

def scripts(repo, paths):
    result = {}
    for location in [".", *WORKSPACES]:
        rel = "package.json" if location == "." else location + "/package.json"
        try:
            if rel not in paths:
                raise ValueError("untracked manifest")
            data = json.loads((repo / rel).read_text(encoding="utf-8"))
            declared = data.get("scripts", {})
            if not isinstance(declared, dict):
                raise ValueError("invalid scripts")
            result[location] = {name: isinstance(declared.get(name), str) and
                                bool(declared[name].strip()) for name in CHECKS}
        except (OSError, ValueError, AttributeError):
            result[location] = {name: False for name in CHECKS}
    return result

def workspace_test_counts(stdout):
    """Retain only Vitest aggregate counts, including proof that both workspaces ran."""
    text = re.sub(r"\x1b\[[0-9;]*m", "", stdout.decode("utf-8", errors="replace"))
    totals = {}
    for location in WORKSPACES:
        name = location.split("/")[-1]
        match = re.search(rf"^> @observa/{name}@[^\s]+ test\s*$", text, flags=re.M)
        if not match:
            continue
        segment = re.split(r"(?m)^> @observa/", text[match.end():], maxsplit=1)[0]
        count = re.search(r"(?m)^\s*Tests\s+(\d+) passed\s*\((\d+)\)", segment)
        if count and int(count[1]) == int(count[2]) and int(count[1]) > 0:
            totals[location] = int(count[1])
    return totals


def audit(repo, execute=False, timeout=900):
    repo = repo.resolve()
    root = pathlib.Path(git(repo, "rev-parse", "--show-toplevel").decode().strip()).resolve()
    if root != repo:
        raise ValueError("--repo must point to the Git repository root")
    head = git(repo, "rev-parse", "HEAD").decode().strip()
    dirty_before = bool(git(repo, "status", "--porcelain", "-z"))
    paths = tracked(repo)
    manifest = json.loads((HERE / "inventory.json").read_text(encoding="utf-8"))
    declared = scripts(repo, paths)
    node_result, node_bytes = run(repo, ["node", "--version"], timeout=10)
    node_version = node_bytes.decode(errors="replace").strip() if node_result["status"] == "PASS" else None
    try:
        node_ok = int(node_version.lstrip("v").split(".")[0]) >= 22
    except (AttributeError, ValueError):
        node_ok = False
    results = {}
    for name in CHECKS:
        if not execute:
            results[name] = {"status": "NOT_RUN"}
        elif dirty_before or not node_ok or "package-lock.json" not in paths:
            results[name] = {"status": "BLOCKED", "reason": "requires clean checkout, Node >=22, tracked lockfile"}
        elif not all(declared[location][name] for location in declared):
            results[name] = {"status": "BLOCKED", "reason": "missing root/workspace script"}
        else:
            results[name], stdout = run(repo, ["npm", "run", name], timeout=timeout)
            if name == "test":
                counts = workspace_test_counts(stdout)
                results[name]["workspace_tests_passed"] = counts
                if results[name]["status"] == "PASS" and set(counts) != set(WORKSPACES):
                    results[name]["status"] = "FAIL"
                    results[name]["reason"] = "both workspace test totals not confirmed"
    dirty_after = bool(git(repo, "status", "--porcelain", "-z"))
    head_after = git(repo, "rev-parse", "HEAD").decode().strip()
    modules = inventory(paths, manifest)
    blockers = []
    if not node_ok: blockers.append("Node >=22 not confirmed")
    if "package-lock.json" not in paths: blockers.append("Tracked lockfile not found")
    if dirty_before or dirty_after: blockers.append("Working tree not clean before/after audit")
    if head != head_after: blockers.append("HEAD changed during audit")
    for m in modules:
        if m["status"] != "FOUND": blockers.append(m["id"] + " requires path/refactor verification")
    for key, value in results.items():
        if value["status"] != "PASS": blockers.append(key + ": " + value["status"])
    return {"schema_version": 1, "generated_at": datetime.now(timezone.utc).isoformat(),
            "commit": head, "commit_after": head_after, "dirty_before": dirty_before,
            "dirty_after": dirty_after, "node_version": node_version, "modules": modules,
            "workspace_scripts": declared, "automated_checks": results,
            "blockers": blockers, "automated_status": "BLOCKED" if blockers else "CHECKS_PASSED",
            "release_status": "NOT_APPROVED",
            "manual_gates": ["integration", "local_migrations", "security", "ux", "ai", "rollback", "owner_approval"],
            "note": "No deploy, install, migrations or external AI calls performed by this script itself. "
                    "npm scripts execute repository code; inspect them in a sandbox first. "
                    "Only exit codes are retained, not raw logs."}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=pathlib.Path, required=True)
    parser.add_argument("--output", type=pathlib.Path, required=True)
    parser.add_argument("--run-checks", action="store_true",
                        help="Execute existing npm scripts in a trusted isolated checkout after npm ci")
    parser.add_argument("--timeout", type=int, default=900)
    args = parser.parse_args()
    if args.timeout < 1:
        parser.error("timeout must be positive")
    # Prevent reports from accidentally being committed or overwriting repository files.
    repo, output = args.repo.resolve(), args.output.resolve()
    if output == repo or repo in output.parents:
        parser.error("output must be outside repository")
    try:
        report = audit(repo, args.run_checks, args.timeout)
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("x", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
            f.write("\n")
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        print("Audit error:", str(exc), file=sys.stderr)
        return 2
    print(report["automated_status"], "| release:", report["release_status"])
    return 0 if report["automated_status"] == "CHECKS_PASSED" else 1

if __name__ == "__main__":
    sys.exit(main())
