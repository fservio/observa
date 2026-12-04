"""Run with python3 -m unittest discover -s tests -v (no third-party dependencies).
Tests execute the actual migration and exported SQL, against a minimal schema fixture.
"""
import sqlite3
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
source = (ROOT / 'apps/api/src/sentinel/sql.ts').read_text(encoding="utf-8")
SQL = dict(re.findall(r'export const (\w+) = `([^`]+)`;', source))
for name in SQL:
    SQL[name] = SQL[name].replace('${VISIBLE}', SQL['VISIBLE'])

class Sentinel(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
        PRAGMA foreign_keys=ON;
        CREATE TABLE tenants(id TEXT PRIMARY KEY,status TEXT);
        CREATE TABLE users(id TEXT,tenant_id TEXT,status TEXT,role TEXT,PRIMARY KEY(tenant_id,id));
        CREATE TABLE cases(id TEXT,tenant_id TEXT,title TEXT,municipality TEXT,status TEXT,
          merged_into TEXT,severity TEXT,version INTEGER,sla_due_at TEXT,first_response_at TEXT,
          pressure_level TEXT,pressure_score REAL,last_mention_at TEXT,assigned_to TEXT,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY(tenant_id,id));
        INSERT INTO tenants VALUES ('a','active'),('b','active'),('inactive','inactive');
        INSERT INTO users VALUES ('admin','a','active','tenant_admin'),('dir','a','active','director'),
          ('op','a','active','operator'),('other','a','active','operator'),('tech','a','active','technician'),
          ('disabled','a','inactive','tenant_admin'),('admin','b','active','tenant_admin');
        """)
        self.db.executescript((ROOT/'apps/api/migrations/0015_sentinel.sql').read_text(encoding="utf-8"))
        self.db.executescript((ROOT/'apps/api/migrations/0034_bootstrap_origin.sql').read_text(encoding="utf-8"))
    def tearDown(self): self.db.close()
    def case(self, tenant='a', id='c', severity='P1', due=None, response=None, status='open',
             pressure='normal', mention=None, merged=None, assigned='op'):
        self.db.execute("""INSERT INTO cases(id,tenant_id,title,municipality,status,merged_into,severity,version,
            sla_due_at,first_response_at,pressure_level,pressure_score,last_mention_at,assigned_to) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (id,tenant,'case title','city',status,merged,severity,1,due,response,pressure,80,mention,assigned))
    def date(self,delta):
        return self.db.execute("SELECT datetime('now',?)",(delta,)).fetchone()[0]
    def scan(self,tenant='a'):
        with self.db:
            for key in ['CLOSE','OPEN']: self.db.execute(SQL[key],(tenant,1))
            self.db.execute(SQL['SCAN'],(tenant,))
    def active(self,tenant='a'):
        return self.db.execute("SELECT * FROM sentinel_alerts WHERE tenant_id=? AND closed_at IS NULL",(tenant,)).fetchall()
    def kinds(self): return {r['kind'] for r in self.active()}
    def listing(self,user='admin',tenant='a'):
        return self.db.execute(SQL['LIST'],(user,tenant)).fetchall()
    def ack(self,id,user='admin',tenant='a'):
        with self.db:
            self.db.execute(SQL['ACK'],(user,tenant,id))
            return self.db.execute(SQL['RECEIPT'],(user,tenant,id)).fetchone()
    def test_p1(self):
        self.case();self.scan();self.assertEqual(self.kinds(),{'severity_p1'})
    def test_imported_case_opens_only_after_new_local_update(self):
        self.case()
        self.db.execute("INSERT INTO bootstrap_origin VALUES ('a','source','src','cases','c','c',?,'qa',datetime('now'))",("0"*64,))
        self.db.execute("UPDATE cases SET updated_at=datetime('now','-1 day') WHERE id='c'")
        self.scan()
        self.assertEqual(self.kinds(),set())
        self.db.execute("UPDATE cases SET updated_at=datetime('now','+1 second') WHERE id='c'")
        self.scan()
        self.assertEqual(self.kinds(),{'severity_p1'})
    def test_p2(self):
        self.case(severity='P2');self.scan();self.assertEqual(self.kinds(),{'severity_p2'})
    def test_p3_no_alert(self):
        self.case(severity='P3');self.scan();self.assertEqual(self.kinds(),set())
    def test_duplicate(self):
        self.case();self.scan();id=self.active()[0]['id'];self.scan();self.assertEqual([r['id'] for r in self.active()],[id])
    def test_case_version_no_duplicate(self):
        self.case();self.scan();self.db.execute('UPDATE cases SET version=2');self.scan();self.assertEqual(self.db.execute('SELECT count(*) FROM sentinel_alerts').fetchone()[0],1)
    def test_escalation(self):
        self.case(severity='P2');self.scan();self.db.execute("UPDATE cases SET severity='P1'");self.scan();self.assertEqual(self.kinds(),{'severity_p1'})
        self.assertEqual(self.db.execute("SELECT count(*) FROM sentinel_alerts WHERE closed_at IS NOT NULL").fetchone()[0],1)
    def test_reopen(self):
        self.case();self.scan();id=self.active()[0]['id'];self.db.execute("UPDATE cases SET status='resolved'");self.scan();self.assertFalse(self.active())
        self.db.execute("UPDATE cases SET status='open'");self.scan();self.assertNotEqual(self.active()[0]['id'],id)
    def test_merged(self):
        self.case(merged='other');self.scan();self.assertFalse(self.active())
    def test_dismissed(self):
        self.case(status='dismissed');self.scan();self.assertFalse(self.active())
    def test_sla_due(self):
        self.case(severity='P3',due=self.date('+15 minutes'));self.scan();self.assertEqual(self.kinds(),{'sla_due'})
    def test_sla_breach(self):
        self.case(severity='P3',due=self.date('-1 minute'));self.scan();self.assertEqual(self.kinds(),{'sla_breached'})
    def test_sla_transition(self):
        self.case(severity='P3',due=self.date('+15 minutes'));self.scan()
        self.db.execute("UPDATE cases SET sla_due_at=datetime('now','-1 minute')");self.scan();self.assertEqual(self.kinds(),{'sla_breached'})
    def test_sla_future(self):
        self.case(severity='P3',due=self.date('+60 minutes'));self.scan();self.assertFalse(self.active())
    def test_sla_invalid(self):
        self.case(severity='P3',due='bad date');self.scan();self.assertFalse(self.active())
    def test_sla_responded(self):
        self.case(severity='P3',due=self.date('-1 minute'),response=self.date('-2 minutes'));self.scan();self.assertFalse(self.active())
    def test_sla_responded_status(self):
        self.case(severity='P3',status='responded',due=self.date('-1 minute'));self.scan();self.assertFalse(self.active())
    def test_pressure_recorded(self):
        self.case(severity='P3',pressure='alert',mention=self.date('-1 hour'));self.scan();self.assertEqual(self.kinds(),{'pressure_recorded_alert'})
    def test_pressure_crisis(self):
        self.case(severity='P3',pressure='crisis',mention=self.date('-1 hour'));self.scan();self.assertEqual(self.kinds(),{'pressure_recorded_crisis'})
    def test_pressure_expired(self):
        self.case(severity='P3',pressure='crisis',mention=self.date('-7 hours'));self.scan();self.assertFalse(self.active())
    def test_pressure_future(self):
        self.case(severity='P3',pressure='crisis',mention=self.date('+1 hour'));self.scan();self.assertFalse(self.active())
    def test_tenant_isolation(self):
        self.case();self.case(tenant='b');self.scan();self.assertFalse(self.active('b'));self.scan('b')
        self.assertNotEqual(self.listing()[0]['id'],self.listing(tenant='b')[0]['id'])
    def test_inactive_tenant(self):
        self.case(tenant='inactive');self.scan('inactive');self.assertFalse(self.active('inactive'))
    def test_disabled_user(self):
        self.case();self.scan();self.assertFalse(self.listing('disabled'))
    def test_assigned_operator(self):
        self.case();self.scan();self.assertEqual(len(self.listing('op')),1);self.assertFalse(self.listing('other'))
    def test_director(self):
        self.case(assigned=None);self.scan();self.assertEqual(len(self.listing('dir')),1)
    def test_reassignment(self):
        self.case();self.scan();self.db.execute("UPDATE cases SET assigned_to='other'");self.assertFalse(self.listing('op'));self.assertEqual(len(self.listing('other')),1)
    def test_ack_per_user(self):
        self.case();self.scan();id=self.active()[0]['id'];self.ack(id)
        self.assertIsNotNone(self.listing()[0]['acknowledged_at']);self.assertIsNone(self.listing('dir')[0]['acknowledged_at'])
    def test_ack_idempotent(self):
        self.case();self.scan();id=self.active()[0]['id'];first=self.ack(id)[0];self.assertEqual(self.ack(id)[0],first)
        self.assertEqual(self.db.execute('SELECT count(*) FROM sentinel_receipts').fetchone()[0],1)
    def test_ack_wrong_tenant(self):
        self.case();self.scan();self.assertIsNone(self.ack(self.active()[0]['id'],tenant='b'))
    def test_ack_unassigned(self):
        self.case();self.scan();self.assertIsNone(self.ack(self.active()[0]['id'],user='other'))
    def test_ack_closed(self):
        self.case();self.scan();id=self.active()[0]['id'];self.db.execute("UPDATE cases SET status='resolved'");self.scan();self.assertIsNone(self.ack(id))
    def test_unread_count(self):
        self.case();self.scan();id=self.active()[0]['id'];self.assertEqual(self.db.execute(SQL['COUNT'],('admin','a')).fetchone()[0],1)
        self.ack(id);self.assertEqual(self.db.execute(SQL['COUNT'],('admin','a')).fetchone()[0],0)
    def test_scan_checkpoint(self):
        self.scan();self.assertIsNotNone(self.db.execute("SELECT completed_at FROM sentinel_scan_state WHERE tenant_id='a'").fetchone())
    def test_unique_constraint(self):
        self.case();self.scan();r=self.active()[0]
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO sentinel_alerts(id,tenant_id,case_id,kind,priority,evidence_json) VALUES ('duplicate',?,?,?,?,?)",(r['tenant_id'],r['case_id'],r['kind'],r['priority'],r['evidence_json']))
    def test_list_limit_count_full(self):
        for i in range(55): self.case(id=str(i))
        self.scan();self.assertEqual(len(self.listing()),50);self.assertEqual(self.db.execute(SQL['COUNT'],('admin','a')).fetchone()[0],55)
    def test_ack_does_not_resolve(self):
        self.case();self.scan();self.ack(self.active()[0]['id']);self.assertEqual(self.db.execute('SELECT status FROM cases').fetchone()[0],'open')


    def test_two_connections_deduplicate_the_same_episode(self):
        import tempfile
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier

        self.case()
        self.db.commit()
        with tempfile.TemporaryDirectory() as directory:
            file = pathlib.Path(directory) / "sentinel.sqlite"
            with sqlite3.connect(file) as local:
                self.db.backup(local)
            local.close()
            ready = Barrier(2)

            def scan_once():
                local = sqlite3.connect(file, timeout=10)
                try:
                    ready.wait(timeout=10)
                    with local:
                        for key in ('CLOSE', 'OPEN'):
                            local.execute(SQL[key], ('a', 1))
                        local.execute(SQL['SCAN'], ('a',))
                finally:
                    local.close()

            with ThreadPoolExecutor(max_workers=2) as threads:
                a, b = (threads.submit(scan_once) for _ in range(2))
                a.result()
                b.result()
            local = sqlite3.connect(file)
            try:
                self.assertEqual(local.execute("SELECT count(*) FROM sentinel_alerts").fetchone()[0], 1)
            finally:
                local.close()

if __name__=='__main__': unittest.main()
