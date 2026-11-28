// tests/db.test.mjs — valida el esquema, las restricciones y las vistas del bot.
// Ejecutar: npm test  (node --test)

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initDb, schemaInfo } from "../db/db.mjs";

const TS = 1795667774; // decisión de ejemplo

function fresh(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-training-db-"));
  const dbPath = path.join(dir, "test.db");
  const { db } = initDb(dbPath);
  t.after(() => {
    try { db.close(); } catch { /* ya cerrada */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, dbPath };
}

function addDecision(db, overrides = {}) {
  const d = {
    symbol: "BTC-USD",
    side: "buy",
    action: "open_long",
    decided_at: TS,
    motivo: "ruptura de máximos de 20 barras",
    status: "accepted",
    ...overrides,
  };
  const info = db
    .prepare(
      `INSERT INTO decisions (symbol, side, action, decided_at, motivo, status, reject_code, reject_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(d.symbol, d.side, d.action, d.decided_at, d.motivo, d.status, d.reject_code ?? null, d.reject_reason ?? null);
  return Number(info.lastInsertRowid);
}

function addOrder(db, overrides = {}) {
  const o = {
    id: "ord-1",
    decision_id: null,
    symbol: "BTC-USD",
    side: "buy",
    type: "market",
    role: "entry",
    qty: 0.01,
    status: "filled",
    ...overrides,
  };
  db.prepare(
    `INSERT INTO orders (id, decision_id, symbol, side, type, role, qty, status, fill_price, ccy, created_at, filled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(o.id, o.decision_id, o.symbol, o.side, o.type, o.role, o.qty, o.status, o.fill_price ?? 60030, "USD", TS, TS);
}

function addFill(db, overrides = {}) {
  const f = {
    id: "fill-1",
    order_id: "ord-1",
    symbol: "BTC-USD",
    side: "buy",
    qty: 0.01,
    price: 60030,
    ts: TS,
    ccy: "USD",
    ...overrides,
  };
  db.prepare(
    `INSERT INTO fills (id, order_id, symbol, side, qty, price, commission, slippage_pct, ts, ccy, realized, balance_after, kind)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    f.id, f.order_id, f.symbol, f.side, f.qty, f.price, f.commission ?? 0.6003,
    f.slippage_pct ?? 0.05, f.ts, f.ccy, f.realized ?? 0, f.balance_after ?? 99999.3997, f.kind ?? "entry",
  );
}

function addTrade(db, overrides = {}) {
  const t = {
    decision_id: null,
    symbol: "BTC-USD",
    direction: "long",
    qty: 0.01,
    entry_price: 60030,
    exit_price: 63100,
    entry_at: TS,
    exit_at: TS + 3600,
    pnl_net: 29.4687,
    currency: "USD",
    exit_reason: "TP",
    ...overrides,
  };
  const info = db
    .prepare(
      `INSERT INTO trades (decision_id, symbol, direction, qty, entry_price, exit_price, entry_at, exit_at, commission, pnl_net, currency, exit_reason, r_multiple)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      t.decision_id, t.symbol, t.direction, t.qty, t.entry_price, t.exit_price,
      t.entry_at, t.exit_at, t.commission ?? 1.2313, t.pnl_net, t.currency, t.exit_reason, t.r_multiple ?? 2,
    );
  return Number(info.lastInsertRowid);
}

test("schema v1 se crea, es idempotente y siembra el universo", (t) => {
  const { db, dbPath } = fresh(t);
  const info = schemaInfo(db);
  assert.equal(info.version, 2);
  assert.equal(info.journalMode, "wal");
  assert.ok(info.tables >= 20, `tablas: ${info.tables}`);
  assert.equal(info.views, 8);

  const symbols = db.prepare("SELECT symbol FROM symbols ORDER BY symbol").all().map((r) => r.symbol);
  assert.deepEqual(symbols, ["BTC-USD", "ETH-USD", "SOL-USD"]);

  const { db: again } = initDb(dbPath);
  assert.equal(again.prepare("SELECT COUNT(*) AS n FROM symbols").get().n, 3);
  again.close();
});

test("claves foráneas y CHECK rechazan datos inválidos", (t) => {
  const { db } = fresh(t);

  assert.throws(
    () => addOrder(db, { decision_id: 99999 }),
    /FOREIGN KEY/i,
    "una orden no puede apuntar a una decisión inexistente",
  );

  assert.throws(
    () => addOrder(db, { type: "limit" }),
    /CHECK/i,
    "las entradas del bot solo pueden ser market (regla de la sección 7)",
  );

  assert.throws(
    () => addDecision(db, { status: "inventado" }),
    /CHECK/i,
    "status debe pertenecer al conjunto permitido",
  );

  assert.throws(
    () => db.prepare("INSERT INTO trades (symbol, direction, qty, entry_price, exit_price, entry_at, exit_at, pnl_net, currency, exit_reason) VALUES ('BTC-USD','sideways',1,1,1,1,1,0,'USD','TP')").run(),
    /CHECK/i,
  );
});

test("fills y ticks son append-only", (t) => {
  const { db } = fresh(t);
  const decisionId = addDecision(db);
  addOrder(db, { decision_id: decisionId });
  addFill(db, { decision_id: decisionId });

  assert.throws(() => db.prepare("UPDATE fills SET price = 1 WHERE id = 'fill-1'").run(), /append-only/);
  assert.throws(() => db.prepare("DELETE FROM fills WHERE id = 'fill-1'").run(), /append-only/);

  db.prepare("INSERT INTO ticks (symbol, ts_ms, price, high, low) VALUES ('BTC-USD', 1, 60000, 60100, 59900)").run();
  assert.throws(() => db.prepare("UPDATE ticks SET price = 1").run(), /append-only/);
});

test("las vistas exponen auditoría, funnel y PnL diario", (t) => {
  const { db } = fresh(t);
  const decisionId = addDecision(db);
  addOrder(db, { decision_id: decisionId, status: "filled" });
  addOrder(db, { id: "oco-sl", decision_id: decisionId, side: "sell", type: "stop", role: "sl", status: "cancelled" });
  addOrder(db, { id: "oco-tp", decision_id: decisionId, side: "sell", type: "limit", role: "tp", status: "open", price: 63000 });
  addFill(db, { decision_id: decisionId });
  const tradeId = addTrade(db, { decision_id: decisionId });
  db.prepare("INSERT INTO fills (id, order_id, decision_id, trade_id, symbol, side, qty, price, ts, ccy, kind) VALUES ('fill-2','oco-tp',?,?,'BTC-USD','sell',0.01,63100,?, 'USD','exit')")
    .run(decisionId, tradeId, TS + 3600);

  const audit = db.prepare("SELECT * FROM v_trade_audit WHERE id = ?").get(tradeId);
  assert.equal(audit.motivo_entrada, "ruptura de máximos de 20 barras");
  assert.equal(audit.exit_reason, "TP");

  const open = db.prepare("SELECT id FROM v_open_orders ORDER BY id").all().map((r) => r.id);
  assert.deepEqual(open, ["oco-tp"]);

  const expectedDay = db.prepare("SELECT date(?, 'unixepoch') AS d").get(TS + 3600).d;
  const daily = db.prepare("SELECT * FROM v_daily_pnl WHERE day = ?").get(expectedDay);
  assert.equal(daily.trades, 1);
  assert.equal(daily.wins, 1);
  assert.equal(daily.pnl_net, 29.4687);

  const funnel = db.prepare("SELECT n FROM v_decision_funnel WHERE status = 'accepted'").get();
  assert.equal(funnel.n, 1);
});

test("dedupe_keys es única (idempotencia del envío)", (t) => {
  const { db } = fresh(t);
  const key = "BTC-USD|buy|0.01|60000|29594462";
  db.prepare("INSERT INTO dedupe_keys (key, state) VALUES (?, 'reserved')").run(key);
  assert.throws(
    () => db.prepare("INSERT INTO dedupe_keys (key, state) VALUES (?, 'sent')").run(key),
    /UNIQUE/i,
  );
});

test("v_gate_inputs agrega métricas y trata profitFactor sin pérdidas como NULL", (t) => {
  const { db } = fresh(t);
  const insert = db.prepare(
    `INSERT INTO daily_stats (day, currency, trades_closed, wins, losses, gross_profit, gross_loss, max_drawdown_pct, daily_loss_pct, paper_ok)
     VALUES (?, 'USD', ?, ?, ?, ?, ?, ?, ?, 0)`,
  );
  insert.run("2026-11-24", 2, 2, 0, 100, 0, 1.2, 0);
  insert.run("2026-11-25", 3, 1, 2, 50, 80, 2.5, -1.1);

  const row = db.prepare("SELECT * FROM v_gate_inputs WHERE currency = 'USD'").get();
  assert.equal(row.days, 2);
  assert.equal(row.trades_closed, 5);
  assert.equal(row.win_rate, 60);
  assert.equal(row.profit_factor, 1.875); // 150 / 80
  assert.equal(row.max_drawdown_pct, 2.5);
  assert.equal(row.worst_daily_loss_pct, -1.1);

  db.prepare("DELETE FROM daily_stats WHERE day = '2026-11-25'").run();
  const onlyWins = db.prepare("SELECT * FROM v_gate_inputs").get();
  assert.equal(onlyWins.profit_factor, null, "sin pérdidas el PF es indefinido, no infinito");
});
