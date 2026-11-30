#!/usr/bin/env node
// Migration ownership check (§11): a migration named <ts>_<module>_<desc>.sql may only
// create/alter objects in that module's Postgres schema. Core migrations own `core`.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";

const root = new URL("..", import.meta.url).pathname;
const migDir = join(root, "supabase", "migrations");
const modulesDir = join(root, "modules");

const schemaOf = { core: "core" };
for (const key of readdirSync(modulesDir)) {
  const f = join(modulesDir, key, "module.yaml");
  if (!existsSync(f)) continue;
  const m = YAML.parse(readFileSync(f, "utf8"));
  schemaOf[m.key] = m.database_schema ?? m.key;
}

const DDL = /\b(?:create|alter|drop)\s+(?:table|index|unique index|view|function|trigger|policy|type|sequence)\s+(?:if\s+(?:not\s+)?exists\s+)?(?:or\s+replace\s+)?([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)/gi;
const ON_TABLE = /\bon\s+([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s/gi;
const NAME = /^\d{14}_([a-z][a-z0-9]*(?:_[a-z0-9]+)*?)_[a-z0-9_]+\.sql$/;

let failed = false;
const seen = new Set();
for (const file of readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort()) {
  const ts = file.slice(0, 14);
  if (seen.has(ts)) { console.error(`✗ ${file}: duplicate timestamp ${ts}`); failed = true; }
  seen.add(ts);
  const owner = Object.keys(schemaOf).sort((a, b) => b.length - a.length).find((k) => file.slice(15).startsWith(k + "_"));
  if (!owner || !NAME.test(file)) {
    console.error(`✗ ${file}: name must be <yyyymmddhhmmss>_<module>_<desc>.sql with a known module`);
    failed = true; continue;
  }
  const allowed = new Set([schemaOf[owner]]);
  const sql = readFileSync(join(migDir, file), "utf8").replace(/--.*$/gm, "");
  for (const re of [DDL, ON_TABLE]) {
    for (const m of sql.matchAll(re)) {
      const schema = m[1].toLowerCase();
      // auth.users trigger and core helper usage are allowed for core only / read-only references
      if (re === ON_TABLE && schema === "core" && /policy|trigger/i.test(sql.slice(Math.max(0, m.index - 200), m.index)) && owner !== "core") {
        console.error(`✗ ${file}: attaches policy/trigger to core.${m[2]} (owned by core)`); failed = true; continue;
      }
      if (re === ON_TABLE) continue;
      if (!allowed.has(schema) && !(owner === "core" && schema === "auth")) {
        console.error(`✗ ${file}: touches ${schema}.${m[2]} but ${owner} owns schema "${schemaOf[owner]}"`);
        failed = true;
      }
    }
  }
}
if (failed) process.exit(1);
console.log(`✓ migration ownership OK (${seen.size} files)`);
