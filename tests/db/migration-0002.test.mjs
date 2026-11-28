// tests/db/migration-0002.test.mjs — valida la migración v1→v2 (0002_f7b_f10.sql).
// Ejecutar: npm test  (node --test)

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const MIGRATION_FILE = path.join(process.cwd(), "db", "migrations", "0002_f7b_f10.sql");

function freshV1(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-migration-v1-"));
  const dbPath = path.join(dir, "test.db");
  // Crear DB v1 directamente con schema.sql (sin aplicar migración v1→v2)
  const db = new DatabaseSync(dbPath, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  const sql = fs.readFileSync(path.join(process.cwd(), "db", "schema.sql"), "utf8");
  db.exec(sql);
  // Semillas básicas
  db.prepare("INSERT OR IGNORE INTO symbols (symbol, kind, currency, qty_step) VALUES (?, ?, ?, ?)").run("BTC-USD", "crypto", "USD", "0.00000001");
  db.prepare("INSERT OR IGNORE INTO symbols (symbol, kind, currency, qty_step) VALUES (?, ?, ?, ?)").run("ETH-USD", "crypto", "USD", "0.00000001");
  db.prepare("INSERT OR IGNORE INTO symbols (symbol, kind, currency, qty_step) VALUES (?, ?, ?, ?)").run("SOL-USD", "crypto", "USD", "0.00000001");
  db.prepare("INSERT OR IGNORE INTO kv_state (key, value) VALUES (?, ?)").run("bot.mode", "paper");
  db.prepare("INSERT OR IGNORE INTO kv_state (key, value) VALUES (?, ?)").run("bot.paper_ok", "0");
  t.after(() => {
    try { db.close(); } catch { /* ya cerrada */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, dbPath };
}

function applyMigrationFile(db) {
  const sql = fs.readFileSync(MIGRATION_FILE, "utf8");
  // Ejecutar el archivo con FK desactivadas, como lo hace migrate() para v1→v2
  db.exec("PRAGMA foreign_keys = OFF;");
  try {
    db.exec(sql);
  } catch (err) {
    db.exec("PRAGMA foreign_keys = ON;");
    throw err;
  }
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA user_version = 2;");
}

test("migración 0002: user_version pasa de 1 a 2", (t) => {
  const { db, dbPath } = freshV1(t);
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 1);

  // Simular lo que hace migrate() para v1→v2
  applyMigrationFile(db);

  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 2);
});

test("migración 0002: integridad y FK limpias después de aplicar", (t) => {
  const { db } = freshV1(t);
  applyMigrationFile(db);

  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
});

test("migración 0002: 27 tablas (22 de v1 + 5 nuevas de v2)", (t) => {
  const { db } = freshV1(t);
  applyMigrationFile(db);

  const count = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").get().n;
  assert.equal(count, 27);
});

test("migración 0002: vistas v_trade_audit y v_decision_funnel recreadas", (t) => {
  const { db } = freshV1(t);
  applyMigrationFile(db);

  const vt = db.prepare("SELECT name FROM sqlite_master WHERE type = 'view' AND name = 'v_trade_audit'").get();
  const vf = db.prepare("SELECT name FROM sqlite_master WHERE type = 'view' AND name = 'v_decision_funnel'").get();
  assert.ok(vt, "v_trade_audit debe existir");
  assert.ok(vf, "v_decision_funnel debe existir");
});

test("migración 0002: triggers append-only de fills y ticks siguen activos", (t) => {
  const { db } = freshV1(t);
  applyMigrationFile(db);

  const triggers = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'trigger' AND (name LIKE '%fills%' OR name LIKE '%ticks%')",
  ).all().map((r) => r.name);
  assert.deepEqual(triggers.sort(), [
    "trg_fills_no_delete",
    "trg_fills_no_update",
    "trg_ticks_no_delete",
    "trg_ticks_no_update",
  ]);
});

test("migración 0002: trades tiene columnas nuevas (source, strategy_config_id, sim_run_id, mae, mfe, regime_json)", (t) => {
  const { db } = freshV1(t);
  applyMigrationFile(db);

  const cols = db.prepare("PRAGMA table_info(trades)").all().map((r) => r.name);
  for (const c of ["source", "strategy_config_id", "sim_run_id", "mae", "mfe", "regime_json"]) {
    assert.ok(cols.includes(c), `trades debe tener columna ${c}`);
  }
});

test("migración 0002: trades.source tiene CHECK válido y valor por defecto own_paper", (t) => {
  const { db } = freshV1(t);
  applyMigrationFile(db);

  // Insertar un trade sin source debe tomar el default 'own_paper'
  db.prepare(
    `INSERT INTO trades (symbol, direction, qty, entry_price, exit_price, entry_at, exit_at, commission, pnl_net, currency, exit_reason)
     VALUES ('BTC-USD','long',0.01,60000,61000,1795667774,1795667774+3600,0.6,100,'USD','TP')`,
  ).run();
  const row = db.prepare("SELECT source FROM trades WHERE symbol = 'BTC-USD'").get();
  assert.equal(row.source, "own_paper");

  // source='backtest' debe ser válido
  db.prepare(
    `INSERT INTO trades (symbol, direction, qty, entry_price, exit_price, entry_at, exit_at, commission, pnl_net, currency, exit_reason, source)
     VALUES ('ETH-USD','long',0.1,3000,3100,1795667774,1795667774+3600,0.3,10,'USD','TP','backtest')`,
  ).run();

  // source inválido debe fallar
  assert.throws(
    () => db.prepare(
      `INSERT INTO trades (symbol, direction, qty, entry_price, exit_price, entry_at, exit_at, commission, pnl_net, currency, exit_reason, source)
       VALUES ('SOL-USD','long',1,100,110,1795667774,1795667774+3600,0.1,1,'USD','TP','invalido')`,
    ).run(),
    /CHECK/i,
    "source inválido debe ser rechazado por CHECK",
  );
});

test("migración 0002: strategy_configs tiene status con 'engineering'", (t) => {
  const { db } = freshV1(t);
  applyMigrationFile(db);

  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'strategy_configs'").get().sql;
  assert.ok(sql.includes("'engineering'"), "strategy_configs.status debe aceptar 'engineering'");
  assert.ok(sql.includes("'shadow'"), "strategy_configs.status debe aceptar 'shadow'");
  assert.ok(sql.includes("'retired'"), "strategy_configs.status debe aceptar 'retired'");
});

test("migración 0002: decisions acepta status='shadow' y action='hold'", (t) => {
  const { db } = freshV1(t);
  applyMigrationFile(db);

  // shadow debe ser aceptado
  db.prepare(
    `INSERT INTO decisions (run_id, strategy_config_id, decided_at, symbol, action, side, motivo, status)
     VALUES (NULL, NULL, 1795667774, 'BTC-USD', 'open_long', 'buy', 'test shadow', 'shadow')`,
  ).run();

  // hold debe ser aceptado (con side NULL)
  db.prepare(
    `INSERT INTO decisions (run_id, strategy_config_id, decided_at, symbol, action, side, motivo, status)
     VALUES (NULL, NULL, 1795667774, 'BTC-USD', 'hold', NULL, 'test hold', 'hold')`,
  ).run();

  // hold con side debe fallar (CHECK)
  assert.throws(
    () => db.prepare(
      `INSERT INTO decisions (run_id, strategy_config_id, decided_at, symbol, action, side, motivo, status)
       VALUES (NULL, NULL, 1795667774, 'BTC-USD', 'hold', 'buy', 'hold con side', 'hold')`,
    ).run(),
    /CHECK/i,
    "hold con side debe ser rechazado",
  );

  // status inválido debe fallar
  assert.throws(
    () => db.prepare(
      `INSERT INTO decisions (run_id, strategy_config_id, decided_at, symbol, action, side, motivo, status)
       VALUES (NULL, NULL, 1795667774, 'BTC-USD', 'open_long', 'buy', 'test', 'inventado')`,
    ).run(),
    /CHECK/i,
    "status inválido debe ser rechazado",
  );
});

test("migración 0002: candles_cache tiene columna source", (t) => {
  const { db } = freshV1(t);
  applyMigrationFile(db);

  const cols = db.prepare("PRAGMA table_info(candles_cache)").all().map((r) => r.name);
  assert.ok(cols.includes("source"), "candles_cache debe tener columna source");
});

test("migración 0002: kv_state tiene confidence.bootstrap_block_size", (t) => {
  const { db } = freshV1(t);
  applyMigrationFile(db);

  const row = db.prepare("SELECT value FROM kv_state WHERE key = 'confidence.bootstrap_block_size'").get();
  assert.equal(row.value, "1");
});

test("migración 0002: filas de decisiones conservadas (reconstrucción no borra datos)", (t) => {
  const { db } = freshV1(t);
  // Insertar una decisión en v1 antes de migrar
  db.prepare(
    `INSERT INTO decisions (run_id, strategy_id, decided_at, symbol, side, motivo, status, order_id, dedupe_key)
     VALUES (NULL, NULL, 1795667774, 'BTC-USD', 'buy', 'decisión original', 'accepted', 'ord-1', 'dedupe-1')`,
  ).run();
  const before = db.prepare("SELECT COUNT(*) AS n FROM decisions").get().n;

  applyMigrationFile(db);

  const after = db.prepare("SELECT COUNT(*) AS n FROM decisions").get().n;
  assert.equal(after, before, "las filas de decisiones deben conservarse tras el rebuild");

  // Verificar que la decisión reconstruida tiene action='open_long' (derivado de side='buy')
  const row = db.prepare("SELECT action, side FROM decisions WHERE dedupe_key = 'dedupe-1'").get();
  assert.equal(row.action, "open_long");
  assert.equal(row.side, "buy");
});
