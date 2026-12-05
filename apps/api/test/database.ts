/// <reference types="node" />
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import type { Env } from "../src/types";

export function testDatabase() {
  const sqlite = new DatabaseSync(":memory:");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  const DB = {
    prepare(sql: string) {
      let values: Array<string | number | null> = [];
      const statement = {
        bind(...input: Array<string | number | null>) { values = input; return statement; },
        async first() { return sqlite.prepare(sql).get(...values) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...values) }; },
        run() { const result = sqlite.prepare(sql).run(...values); return { meta: { changes: Number(result.changes) }, success: true }; },
      };
      return statement;
    },
    async batch(statements: Array<{ run: () => unknown }>) {
      sqlite.exec("BEGIN");
      try { const results = statements.map((statement) => statement.run()); sqlite.exec("COMMIT"); return results; }
      catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    },
  } as unknown as D1Database;
  sqlite.exec(`INSERT INTO tenants (id, slug, name) VALUES ('a', 'a', 'A'), ('b', 'b', 'B');
    INSERT INTO users (id, tenant_id, name, email, password_hash, role) VALUES ('user-a', 'a', 'Técnico', 'a@example.test', 'not-used', 'technician');`);
  return { sqlite, env: { DB, COLLECTION_ENABLED: "true", OPENAI_MODEL: "gpt-6.1-terra", CREDENTIALS_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } as Env };
}
