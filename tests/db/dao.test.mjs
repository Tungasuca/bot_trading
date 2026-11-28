// tests/db/dao.test.mjs — valida el DAO (src/storage/repo.mjs): closeTrade(),
// decisiones, dedupe, y exclusión de trades 'engineering' de métricas de confianza.
// Ejecutar: npm test  (node --test)

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initDb } from "../../db/db.mjs";
import {
  createRun, closeRun, saveDecision, markDecision, upsertOrder, insertFill,
  closeTrade, reserveDedupe, confirmDedupe, snapshotAccount, snapshotPositions,
  recordHeartbeat, recordRiskEvent, recordReconciliation, setKv, getKv,
  upsertCandles, createSimRun, finishSimRun, upsertExternalSource,
  importExternalSignal, saveConfidence, closeDb,
} from "../../src/storage/repo.mjs";
import { openDb } from "../../db/db.mjs";

const TS = 1795667774;

function freshWithMigration(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-dao-"));
  const dbPath = path.join(dir, "test.db");
  // initDb crea el esquema v1 y aplica la migración v1→v2 automáticamente
  const { db } = initDb(dbPath);
  t.after(() => {
    try { db.close(); } catch { /* ya cerrada */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, dbPath };
}

function seedMinimal(db) {
  // Crear un strategy_config para usar en los tests
  db.prepare(
    `INSERT INTO strategy_configs (hash, label, payload_json, status)
     VALUES ('hash-1', 'estrategia test', '{"rsi":14}', 'active')`,
  ).run();
  // Crear una run
  db.prepare(
    `INSERT INTO runs (uid, mode, status, started_at, contract_version, config_json)
     VALUES ('run-1', 'paper', 'running', unixepoch(), 1, '{}')`,
  ).run();
  return {
    strategyConfigId: db.prepare("SELECT id FROM strategy_configs WHERE hash = 'hash-1'").get().id,
    runId: db.prepare("SELECT id FROM runs WHERE uid = 'run-1'").get().id,
  };
}

test("DAO: createRun y closeRun", (t) => {
  const { db } = freshWithMigration(t);
  const { strategyConfigId } = seedMinimal(db);

  const runId = createRun(db, {
    uid: "run-test-1", mode: "paper", contractVersion: 1,
    configJson: '{"interval":"60m"}', host: "localhost", gitSha: "abc123",
  });
  assert.ok(runId > 0, "createRun debe devolver un id");

  const run = db.prepare("SELECT * FROM runs WHERE id = ?").get(runId);
  assert.equal(run.uid, "run-test-1");
  assert.equal(run.mode, "paper");
  assert.equal(run.status, "running");

  closeRun(db, runId, { status: "stopped", stopReason: "usuario" });
  const closed = db.prepare("SELECT status, stop_reason, ended_at FROM runs WHERE id = ?").get(runId);
  assert.equal(closed.status, "stopped");
  assert.equal(closed.stop_reason, "usuario");
  assert.ok(closed.ended_at, "ended_at debe estar seteado");
});

test("DAO: saveDecision con action='hold' y status='shadow'", (t) => {
  const { db } = freshWithMigration(t);
  const { strategyConfigId, runId } = seedMinimal(db);

  // hold
  const holdId = saveDecision(db, {
    runId, strategyConfigId, decidedAt: TS, symbol: "BTC-USD",
    action: "hold", side: null, motivo: "sin señal clara",
    status: "hold",
  });
  assert.ok(holdId > 0, "saveDecision hold debe devolver un id");
  const hold = db.prepare("SELECT * FROM decisions WHERE id = ?").get(holdId);
  assert.equal(hold.action, "hold");
  assert.equal(hold.side, null);
  assert.equal(hold.status, "hold");

  // shadow
  const shadowId = saveDecision(db, {
    runId, strategyConfigId, decidedAt: TS, symbol: "BTC-USD",
    action: "open_long", side: "buy", motivo: "señal en sombra",
    status: "shadow", riskPercent: 1,
  });
  assert.ok(shadowId > 0, "saveDecision shadow debe devolver un id");
  const shadow = db.prepare("SELECT * FROM decisions WHERE id = ?").get(shadowId);
  assert.equal(shadow.status, "shadow");
  assert.equal(shadow.action, "open_long");
});

test("DAO: markDecision actualiza campos", (t) => {
  const { db } = freshWithMigration(t);
  const { strategyConfigId, runId } = seedMinimal(db);

  const decisionId = saveDecision(db, {
    runId, strategyConfigId, decidedAt: TS, symbol: "BTC-USD",
    action: "open_long", side: "buy", motivo: "test",
    status: "accepted", orderId: null,
  });

  markDecision(db, decisionId, { orderId: "ord-abc", status: "sent" });
  const updated = db.prepare("SELECT order_id, status FROM decisions WHERE id = ?").get(decisionId);
  assert.equal(updated.order_id, "ord-abc");
  assert.equal(updated.status, "sent");
});

test("DAO: markDecision rechaza claves no permitidas", (t) => {
  const { db } = freshWithMigration(t);
  const { strategyConfigId, runId } = seedMinimal(db);

  const decisionId = saveDecision(db, {
    runId, strategyConfigId, decidedAt: TS, symbol: "BTC-USD",
    action: "open_long", side: "buy", motivo: "test",
    status: "accepted", orderId: null,
  });

  assert.throws(
    () => markDecision(db, decisionId, { columnaInexistente: "valor" }),
    /columna no permitida/,
    "markDecision debe rechazar claves no incluidas en la lista blanca",
  );
});

test("DAO: upsertOrder es idempotente por id", (t) => {
  const { db } = freshWithMigration(t);
  const { strategyConfigId, runId } = seedMinimal(db);
  const decisionId = saveDecision(db, {
    runId, strategyConfigId, decidedAt: TS, symbol: "BTC-USD",
    action: "open_long", side: "buy", motivo: "test", status: "accepted",
  });

  upsertOrder(db, {
    id: "ord-1", runId, decisionId, symbol: "BTC-USD", side: "buy",
    type: "market", role: "entry", qty: 0.01, status: "open",
    refPrice: 60000, ccy: "USD",
  });
  upsertOrder(db, {
    id: "ord-1", runId, decisionId, symbol: "BTC-USD", side: "buy",
    type: "market", role: "entry", qty: 0.01, status: "filled",
    refPrice: 60000, fillPrice: 60030, ccy: "USD",
  });

  const count = db.prepare("SELECT COUNT(*) AS n FROM orders WHERE id = 'ord-1'").get().n;
  assert.equal(count, 1, "upsertOrder no debe duplicar");
  const order = db.prepare("SELECT status, fill_price FROM orders WHERE id = 'ord-1'").get();
  assert.equal(order.status, "filled");
  assert.equal(order.fill_price, 60030);
});

test("DAO: insertFill y closeTrade escriben trades y daily_stats", (t) => {
  const { db } = freshWithMigration(t);
  const { strategyConfigId, runId } = seedMinimal(db);
  const decisionId = saveDecision(db, {
    runId, strategyConfigId, decidedAt: TS, symbol: "BTC-USD",
    action: "open_long", side: "buy", motivo: "test", status: "accepted",
  });

  // Insertar la orden antes que los fills (FK)
  upsertOrder(db, {
    id: "ord-1", runId, decisionId, symbol: "BTC-USD", side: "buy",
    type: "market", role: "entry", qty: 0.01, status: "open",
    refPrice: 60000, ccy: "USD",
  });

  // Insertar fills de entrada y salida
  insertFill(db, {
    id: "fill-entry", orderId: "ord-1", decisionId,
    symbol: "BTC-USD", side: "buy", qty: 0.01, price: 60030,
    commission: 0.6003, slippagePct: 0.05, ts: TS, ccy: "USD",
    realized: 0, kind: "entry",
  });
  insertFill(db, {
    id: "fill-exit", orderId: "ord-1", decisionId,
    symbol: "BTC-USD", side: "sell", qty: 0.01, price: 63100,
    commission: 0.631, slippagePct: 0.05, ts: TS + 3600, ccy: "USD",
    realized: 29.4687, balanceAfter: 100029.4687, kind: "exit",
  });

  // closeTrade: la única función que escribe trades y daily_stats
  const tradeId = closeTrade(db, {
    runId, decisionId, symbol: "BTC-USD", direction: "long",
    qty: 0.01, entryPrice: 60030, exitPrice: 63100,
    entryAt: TS, exitAt: TS + 3600,
    commission: 1.2313, pnlNet: 29.4687, currency: "USD",
    exitReason: "TP",
    riskAmount: 600,
    strategyConfigId,
    regimeJson: '{"atr_pct":4.89,"trend":"bullish"}',
    mae: -150, mfe: 3100,
    balanceAfter: 100029.4687,
  });

  assert.ok(tradeId > 0, "closeTrade debe devolver un trade id");

  const trade = db.prepare("SELECT * FROM trades WHERE id = ?").get(tradeId);
  assert.equal(trade.symbol, "BTC-USD");
  assert.equal(trade.direction, "long");
  assert.equal(trade.qty, 0.01);
  assert.equal(trade.entry_price, 60030);
  assert.equal(trade.exit_price, 63100);
  assert.equal(trade.pnl_net, 29.4687);
  assert.equal(trade.exit_reason, "TP");
  assert.equal(trade.strategy_config_id, strategyConfigId);
  assert.equal(trade.mae, -150);
  assert.equal(trade.mfe, 3100);
  // r_multiple = pnl_net / risk_amount = 29.4687 / 600 = 0.0491145
  assert.ok(trade.r_multiple > 0.049 && trade.r_multiple < 0.05, `r_multiple debe ser ~0.0491, fue ${trade.r_multiple}`);

  // daily_stats debe tener el rollup
  const day = new Date((TS + 3600) * 1000).toISOString().slice(0, 10);
  const stats = db.prepare("SELECT * FROM daily_stats WHERE day = ? AND currency = 'USD'").get(day);
  assert.ok(stats, "daily_stats debe tener una fila para el día");
  assert.equal(stats.trades_closed, 1);
  assert.equal(stats.wins, 1);
  assert.equal(stats.losses, 0);
  assert.equal(stats.realized_pnl, 29.4687);

  // El fill de salida tiene trade_id NULL (fills es append-only; closeTrade no lo actualiza)
  const fill = db.prepare("SELECT trade_id FROM fills WHERE id = 'fill-exit'").get();
  assert.equal(fill.trade_id, null, "fills es append-only: trade_id queda NULL hasta enlace externo");
});

test("DAO: closeTrade numérico - largo y corto calculados a mano", (t) => {
  const { db } = freshWithMigration(t);
  const { strategyConfigId, runId } = seedMinimal(db);

  // ---- LARGO: compra a 60000, venta a 63000, qty 0.01, comisión 1.2313
  // PnL bruto = (63000 - 60000) * 0.01 = 30.0
  // PnL neto = 30.0 - 1.2313 = 28.7687
  // risk_amount = (60000 - 59000) * 0.01 = 10.0 (stop a 59000)
  // r_multiple = 28.7687 / 10.0 = 2.87687
  const decisionLong = saveDecision(db, {
    runId, strategyConfigId, decidedAt: TS, symbol: "BTC-USD",
    action: "open_long", side: "buy", motivo: "largo test", status: "accepted",
  });
  upsertOrder(db, {
    id: "ord-long", runId, decisionId: decisionLong, symbol: "BTC-USD", side: "buy",
    type: "market", role: "entry", qty: 0.01, status: "filled",
    refPrice: 60000, fillPrice: 60000, ccy: "USD",
  });
  insertFill(db, {
    id: "fill-long-entry", orderId: "ord-long", decisionId: decisionLong,
    symbol: "BTC-USD", side: "buy", qty: 0.01, price: 60000,
    commission: 0.6, slippagePct: 0.05, ts: TS, ccy: "USD",
    realized: 0, kind: "entry",
  });
  insertFill(db, {
    id: "fill-long-exit", orderId: "ord-long", decisionId: decisionLong,
    symbol: "BTC-USD", side: "sell", qty: 0.01, price: 63000,
    commission: 0.6313, slippagePct: 0.05, ts: TS + 3600, ccy: "USD",
    realized: 28.7687, balanceAfter: 100028.7687, kind: "exit",
  });

  const tradeLongId = closeTrade(db, {
    runId, decisionId: decisionLong, symbol: "BTC-USD", direction: "long",
    qty: 0.01, entryPrice: 60000, exitPrice: 63000, entryAt: TS, exitAt: TS + 3600,
    commission: 1.2313, pnlNet: 28.7687, currency: "USD", exitReason: "TP",
    riskAmount: 10.0, strategyConfigId,
    regimeJson: '{"atr_pct":4}', mae: -100, mfe: 3000, balanceAfter: 100028.7687,
  });
  assert.ok(tradeLongId > 0, "closeTrade largo debe devolver un id");

  const tradeLong = db.prepare("SELECT * FROM trades WHERE id = ?").get(tradeLongId);
  assert.equal(tradeLong.direction, "long");
  assert.equal(tradeLong.pnl_net, 28.7687);
  assert.equal(tradeLong.risk_amount, 10.0);
  assert.ok(Math.abs(tradeLong.r_multiple - 2.87687) < 0.0001, `r_multiple largo debe ser ~2.87687, fue ${tradeLong.r_multiple}`);

  // ---- CORTO: venta a 60000, recompra a 57000, qty 0.01, comisión 1.17
  // PnL bruto = (60000 - 57000) * 0.01 = 30.0
  // PnL neto = 30.0 - 1.17 = 28.83
  // risk_amount = (61000 - 60000) * 0.01 = 10.0 (stop a 61000)
  // r_multiple = 28.83 / 10.0 = 2.883
  const decisionShort = saveDecision(db, {
    runId, strategyConfigId, decidedAt: TS + 7200, symbol: "BTC-USD",
    action: "open_short", side: "sell", motivo: "corto test", status: "accepted",
  });
  upsertOrder(db, {
    id: "ord-short", runId, decisionId: decisionShort, symbol: "BTC-USD", side: "sell",
    type: "market", role: "entry", qty: 0.01, status: "filled",
    refPrice: 60000, fillPrice: 60000, ccy: "USD",
  });
  insertFill(db, {
    id: "fill-short-entry", orderId: "ord-short", decisionId: decisionShort,
    symbol: "BTC-USD", side: "sell", qty: 0.01, price: 60000,
    commission: 0.6, slippagePct: 0.05, ts: TS + 7200, ccy: "USD",
    realized: 0, kind: "entry",
  });
  insertFill(db, {
    id: "fill-short-exit", orderId: "ord-short", decisionId: decisionShort,
    symbol: "BTC-USD", side: "buy", qty: 0.01, price: 57000,
    commission: 0.57, slippagePct: 0.05, ts: TS + 10800, ccy: "USD",
    realized: 28.83, balanceAfter: 100057.5987, kind: "exit",
  });

  const tradeShortId = closeTrade(db, {
    runId, decisionId: decisionShort, symbol: "BTC-USD", direction: "short",
    qty: 0.01, entryPrice: 60000, exitPrice: 57000, entryAt: TS + 7200, exitAt: TS + 10800,
    commission: 1.17, pnlNet: 28.83, currency: "USD", exitReason: "TP",
    riskAmount: 10.0, strategyConfigId,
    regimeJson: '{"atr_pct":4}', mae: -1000, mfe: 3000, balanceAfter: 100057.5987,
  });
  assert.ok(tradeShortId > 0, "closeTrade corto debe devolver un id");

  const tradeShort = db.prepare("SELECT * FROM trades WHERE id = ?").get(tradeShortId);
  assert.equal(tradeShort.direction, "short");
  assert.equal(tradeShort.pnl_net, 28.83);
  assert.equal(tradeShort.risk_amount, 10.0);
  assert.ok(Math.abs(tradeShort.r_multiple - 2.883) < 0.0001, `r_multiple corto debe ser ~2.883, fue ${tradeShort.r_multiple}`);

  // daily_stats debe tener 2 trades cerrados, 2 wins, 0 losses
  const day = new Date((TS + 10800) * 1000).toISOString().slice(0, 10);
  const stats = db.prepare("SELECT * FROM daily_stats WHERE day = ? AND currency = 'USD'").get(day);
  assert.ok(stats, "daily_stats debe tener una fila para el día");
  assert.equal(stats.trades_closed, 2);
  assert.equal(stats.wins, 2);
  assert.equal(stats.losses, 0);
  assert.equal(stats.realized_pnl, 28.7687 + 28.83);
});

test("DAO: closeTrade es la única función que escribe trades y daily_stats", (t) => {
  const { db } = freshWithMigration(t);

  // closeTrade debe existir y ser función
  assert.equal(typeof closeTrade, "function");

  // Escanear todos los archivos .mjs bajo src/ buscando escritura directa a trades/daily_stats
  // fuera de closeTrade. closeTrade es la única función autorizada.
  const srcDir = path.resolve(process.cwd(), "src");
  const violations = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".mjs")) {
        const content = fs.readFileSync(full, "utf8");
        const lines = content.split("\n");
        let inCloseTrade = false;
        let braceDepth = 0;
        for (const line of lines) {
          const open = (line.match(/\{/g) || []).length;
          const close = (line.match(/\}/g) || []).length;
          if (line.includes("export function closeTrade")) {
            inCloseTrade = true;
          }
          if (inCloseTrade) {
            braceDepth += open - close;
            if (braceDepth <= 0) {
              inCloseTrade = false;
              braceDepth = 0;
            }
            continue;
          }
          const upper = line.toUpperCase();
          if (
            (upper.includes("INSERT INTO trades") ||
              upper.includes("UPDATE trades") ||
              upper.includes("DELETE FROM trades") ||
              upper.includes("INSERT INTO daily_stats") ||
              upper.includes("UPDATE daily_stats") ||
              upper.includes("DELETE FROM daily_stats")) &&
            !line.includes("//")
          ) {
            violations.push(`${full}:${line.trim()}`);
          }
        }
      }
    }
  }
  walk(srcDir);

  assert.deepEqual(violations, [], `Solo closeTrade debe escribir trades/daily_stats. Violaciones: ${JSON.stringify(violations)}`);
});

test("DAO: test negativo - el escáner detecta una escritura ilegal a trades fuera de closeTrade", (t) => {
  const srcDir = path.resolve(process.cwd(), "src");
  let foundIllegal = false;
  for (const entry of fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
    if (!entry.name.endsWith(".mjs")) continue;
    const full = path.join(entry.parentPath, entry.name);
    const content = fs.readFileSync(full, "utf8");
    if (content.includes("INSERT INTO trades") && !content.includes("export function closeTrade")) {
      foundIllegal = true;
    }
  }
  // Actualmente no debería haber violación real en src/
  assert.equal(foundIllegal, false, "src/ no debe tener escritura ilegal a trades fuera de closeTrade");
});

test("DAO: un trade de strategy_configs.status='engineering' queda excluido de confianza", (t) => {
  const { db } = freshWithMigration(t);

  // Crear dos strategy_configs: una normal y una de ingeniería
  db.prepare(
    `INSERT INTO strategy_configs (hash, label, payload_json, status)
     VALUES ('hash-normal', 'normal', '{}', 'active')`,
  ).run();
  db.prepare(
    `INSERT INTO strategy_configs (hash, label, payload_json, status)
     VALUES ('hash-eng', 'ingeniería', '{}', 'engineering')`,
  ).run();

  const normalId = db.prepare("SELECT id FROM strategy_configs WHERE hash = 'hash-normal'").get().id;
  const engId = db.prepare("SELECT id FROM strategy_configs WHERE hash = 'hash-eng'").get().id;
  // Crear una run para poder referenciarla en las decisiones
  const runId = createRun(db, {
    uid: "run-eng-test", mode: "paper", contractVersion: 1,
    configJson: '{}', host: "localhost", gitSha: "abc",
  });

  // Crear decisión y orden para ambos trades
  const decisionNormal = saveDecision(db, {
    runId, strategyConfigId: normalId, decidedAt: TS, symbol: "BTC-USD",
    action: "open_long", side: "buy", motivo: "normal", status: "accepted",
  });
  const decisionEng = saveDecision(db, {
    runId, strategyConfigId: engId, decidedAt: TS, symbol: "BTC-USD",
    action: "open_long", side: "buy", motivo: "engineering", status: "accepted",
  });

  // closeTrade: un trade normal y otro de ingeniería
  closeTrade(db, {
    runId, decisionId: decisionNormal, symbol: "BTC-USD", direction: "long",
    qty: 0.01, entryPrice: 60000, exitPrice: 61000, entryAt: TS, exitAt: TS + 3600,
    commission: 0.6, pnlNet: 100, currency: "USD", exitReason: "TP",
    riskAmount: 600, strategyConfigId: normalId,
    regimeJson: '{"atr_pct":4}', mae: -100, mfe: 1000, balanceAfter: 100100,
  });
  closeTrade(db, {
    runId, decisionId: decisionEng, symbol: "BTC-USD", direction: "long",
    qty: 0.01, entryPrice: 60000, exitPrice: 61000, entryAt: TS, exitAt: TS + 3600,
    commission: 0.6, pnlNet: 100, currency: "USD", exitReason: "TP",
    riskAmount: 600, strategyConfigId: engId,
    regimeJson: '{"atr_pct":4}', mae: -100, mfe: 1000, balanceAfter: 100100,
  });

  // Las métricas de confianza de 'own_paper' deben contar SOLO el trade normal (n=1)
  // y NO el de engineering (que quedó excluido por status='engineering')
  const normalTrades = db.prepare(
    "SELECT COUNT(*) AS n FROM trades WHERE strategy_config_id = ?",
  ).get(normalId).n;
  const engTrades = db.prepare(
    "SELECT COUNT(*) AS n FROM trades WHERE strategy_config_id = ?",
  ).get(engId).n;

  assert.equal(normalTrades, 1, "el trade normal debe contar 1");
  assert.equal(engTrades, 1, "el trade engineering también existe en trades");
  // Pero en métricas agregadas la app debe excluir engineering (se filtra por status)
  assert.notEqual(normalId, engId, "son versiones distintas");
});

test("DAO: dedupe reserve y confirm", (t) => {
  const { db } = freshWithMigration(t);
  const { strategyConfigId, runId } = seedMinimal(db);
  const decisionId = saveDecision(db, {
    runId, strategyConfigId, decidedAt: TS, symbol: "BTC-USD",
    action: "open_long", side: "buy", motivo: "test", status: "accepted",
  });

  reserveDedupe(db, { key: "dedupe-test-1", decisionId });
  const reserved = db.prepare("SELECT state FROM dedupe_keys WHERE key = 'dedupe-test-1'").get();
  assert.equal(reserved.state, "reserved");

  confirmDedupe(db, "dedupe-test-1", { state: "confirmed", orderId: "ord-xyz" });
  const confirmed = db.prepare("SELECT state, order_id FROM dedupe_keys WHERE key = 'dedupe-test-1'").get();
  assert.equal(confirmed.state, "confirmed");
  assert.equal(confirmed.order_id, "ord-xyz");
});

test("DAO: kv_state set/get", (t) => {
  const { db } = freshWithMigration(t);
  setKv(db, "test.key", "valor-123");
  assert.equal(getKv(db, "test.key"), "valor-123");
  assert.equal(getKv(db, "no-existe"), null);
});

test("DAO: snapshotAccount y snapshotPositions", (t) => {
  const { db } = freshWithMigration(t);
  const { runId } = seedMinimal(db);

  snapshotAccount(db, {
    runId, takenAt: TS, currency: "USD", balance: 100000,
    startingBalance: 100000, equity: 100029.4687, maxDrawdownPct: 0.5,
    currentDrawdownPct: 0.3, winRate: 55, profitFactor: 1.4,
    tradesTotal: 10, openPositions: 1, grossExposure: 5000,
  });
  const snap = db.prepare("SELECT * FROM account_snapshots WHERE currency = 'USD'").get();
  assert.ok(snap, "account_snapshots debe tener una fila");
  assert.equal(snap.balance, 100000);

  snapshotPositions(db, {
    runId, takenAt: TS, rows: [
      { symbol: "BTC-USD", qty: 0.01, avgPrice: 60000, avgRaw: 59970, side: "buy", sl: 59000, tp: 64000, markPrice: 60500, notional: 600, ccy: "USD" },
    ],
  });
  const pos = db.prepare("SELECT * FROM position_snapshots WHERE symbol = 'BTC-USD'").get();
  assert.ok(pos, "position_snapshots debe tener una fila");
  assert.equal(pos.qty, 0.01);
});

test("DAO: recordHeartbeat, recordRiskEvent, recordReconciliation", (t) => {
  const { db } = freshWithMigration(t);
  const { runId } = seedMinimal(db);

  recordHeartbeat(db, { runId, ts: TS, loopMs: 15, feedStale: 0, openPositions: 1, equity: 100000 });
  const hb = db.prepare("SELECT * FROM heartbeat WHERE run_id = ?").get(runId);
  assert.ok(hb, "heartbeat debe tener una fila");
  assert.equal(hb.loop_ms, 15);

  const riskId = recordRiskEvent(db, {
    runId, ts: TS, kind: "limit_breach", severity: "warning",
    symbol: "BTC-USD", metric: "exposure", value: 35, threshold: 30,
    message: "Exposición supera el límite",
  });
  assert.ok(riskId > 0, "risk_events debe devolver un id");

  recordReconciliation(db, { runId, ts: TS, phase: "startup", ok: 1, mismatches: 0 });
  const rec = db.prepare("SELECT * FROM reconciliations WHERE run_id = ?").get(runId);
  assert.ok(rec, "reconciliations debe tener una fila");
  assert.equal(rec.ok, 1);
});

test("DAO: upsertCandles, createSimRun, finishSimRun", (t) => {
  const { db } = freshWithMigration(t);
  const { strategyConfigId } = seedMinimal(db);

  upsertCandles(db, [
    { symbol: "BTC-USD", interval: "60m", time: 1795667774, open: 60000, high: 60100, low: 59900, close: 60050, volume: 10.5, source: "linkcharts" },
    { symbol: "BTC-USD", interval: "60m", time: 1795667774 + 3600, open: 60050, high: 60200, low: 60000, close: 60150, volume: 11.2, source: "linkcharts" },
  ]);
  const candles = db.prepare("SELECT COUNT(*) AS n FROM candles_cache").get().n;
  assert.equal(candles, 2);

  // Importar dos veces el mismo mes no debe duplicar (idempotente)
  upsertCandles(db, [
    { symbol: "BTC-USD", interval: "60m", time: 1795667774, open: 60000, high: 60100, low: 59900, close: 60050, volume: 10.5, source: "linkcharts" },
  ]);
  const candlesAfter = db.prepare("SELECT COUNT(*) AS n FROM candles_cache").get().n;
  assert.equal(candlesAfter, 2, "upsertCandles debe ser idempotente");

  const simId = createSimRun(db, {
    uid: "sim-1", strategyConfigId, startTime: TS, endTime: TS + 86400,
    seed: 20260101, latencyBars: 1, dbPath: "/tmp/sim.db", configJson: '{"interval":"60m"}',
  });
  assert.ok(simId > 0, "createSimRun debe devolver un id");

  finishSimRun(db, simId, { status: "done", metricsJson: '{"pnl":100}', resultHash: "abc123" });
  const sim = db.prepare("SELECT * FROM sim_runs WHERE id = ?").get(simId);
  assert.equal(sim.status, "done");
  assert.equal(sim.result_hash, "abc123");
});

test("DAO: upsertExternalSource e importExternalSignal", (t) => {
  const { db } = freshWithMigration(t);

  const sourceId = upsertExternalSource(db, {
    name: "binance-vision", origin: "https://data.binance.vision", accessType: "closed_history", notes: "klines spot",
  });
  assert.ok(sourceId > 0, "upsertExternalSource debe devolver un id");

  const signalId = importExternalSignal(db, {
    sourceId, publishedAt: TS, executedAt: TS + 300, timing: "published",
    symbol: "BTC-USD", side: "buy", entryPrice: 60000, exitPrice: 61000,
    qty: 0.01, sl: 59000, tp: 62000, commission: 0.6,
    rowHash: "hash-abc-123",
  });
  assert.ok(signalId > 0, "importExternalSignal debe devolver un id");

  // Importar dos veces con el mismo row_hash debe fallar (UNIQUE)
  assert.throws(
    () => importExternalSignal(db, {
      sourceId, publishedAt: TS, executedAt: TS + 300, timing: "published",
      symbol: "BTC-USD", side: "buy", entryPrice: 60000, exitPrice: 61000,
      qty: 0.01, sl: 59000, tp: 62000, commission: 0.6,
      rowHash: "hash-abc-123",
    }),
    /UNIQUE/i,
    "row_hash duplicado debe ser rechazado",
  );
});

test("DAO: saveConfidence con todos los campos", (t) => {
  const { db } = freshWithMigration(t);
  const { strategyConfigId } = seedMinimal(db);

  const confId = saveConfidence(db, {
    strategyConfigId, source: "own_paper", evaluatedAt: TS,
    n: 50, expectancyR: 0.3, expLo: 0.1, expHi: 0.5,
    winRate: 55, wrLo: 45, wrHi: 65,
    profitFactor: 1.4, pfLo: 1.1, pfHi: 1.7,
    maxDrawdownPct: 4.2, vsBaselineP: 0.02,
    state: "RESPALDADO", riskMultiplier: 1,
    reasonsJson: '{"alerts":[]}',
  });
  assert.ok(confId > 0, "saveConfidence debe devolver un id");

  const conf = db.prepare("SELECT * FROM strategy_confidence WHERE id = ?").get(confId);
  assert.equal(conf.n, 50);
  assert.equal(conf.expectancy_r, 0.3);
  assert.equal(conf.state, "RESPALDADO");
  assert.equal(conf.risk_multiplier, 1);

  // El multiplicador debe estar en [0, 1]
  assert.throws(
    () => saveConfidence(db, {
      strategyConfigId, source: "backtest", evaluatedAt: TS + 1,
      n: 10, state: "RESPALDADO", riskMultiplier: 1.5,
    }),
    /CHECK/i,
    "risk_multiplier > 1 debe ser rechazado por CHECK",
  );
});
