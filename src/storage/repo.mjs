// src/storage/repo.mjs — DAO (Data Access Object) de la base SQLite local.
// Una sola conexión por proceso. Todas las escrituras que tocan más de una tabla
// van en transacción.
// closeTrade() es la ÚNICA función que escribe trades y daily_stats.

import { openDb, DEFAULT_DB_PATH } from "../../db/db.mjs";
import { uid, hashSha256, dedupeKey } from "./ids.mjs";

/** Abre la base en modo escritura (una conexión por proceso). */
function open() {
  return openDb(DEFAULT_DB_PATH, { create: true });
}

/** ---------------------------------------------------------------------------
 *  Runs
 * -------------------------------------------------------------------------- */

export function createRun(db, { uid: runUid, mode, contractVersion, configJson, host, gitSha }) {
  const insert = db.prepare(
    `INSERT INTO runs (uid, mode, status, started_at, contract_version, config_json, host, git_sha)
     VALUES (?, ?, 'running', unixepoch(), ?, ?, ?, ?)`,
  );
  const info = insert.run(runUid, mode, contractVersion, configJson, host, gitSha);
  return Number(info.lastInsertRowid);
}

export function closeRun(db, runId, { status = "stopped", stopReason } = {}) {
  const update = db.prepare(
    `UPDATE runs SET status = ?, ended_at = unixepoch(), stop_reason = ? WHERE id = ?`,
  );
  update.run(status, stopReason ?? null, runId);
}

/** ---------------------------------------------------------------------------
 *  Decisiones (reconstruida en v2: action, hold, shadow, risk_percent)
 * -------------------------------------------------------------------------- */

export function saveDecision(db, {
  runId,
  strategyConfigId,
  decidedAt,
  symbol,
  action,
  side,
  timeframe,
  motivo,
  slMultiplier,
  tpRr,
  riskPercent,
  inputsJson,
  entryPrice,
  atr,
  stopPrice,
  tpPrice,
  qtySized,
  qtyFinal,
  status,
  rejectCode,
  rejectReason,
  orderId,
  dedupeKey: dk,
}) {
  const insert = db.prepare(
    `INSERT INTO decisions
       (run_id, strategy_config_id, decided_at, symbol, action, side, timeframe, motivo,
        sl_multiplier, tp_rr, risk_percent, inputs_json, entry_price, atr, stop_price, tp_price,
        qty_sized, qty_final, status, reject_code, reject_reason, order_id, dedupe_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const info = insert.run(
    runId ?? null,
    strategyConfigId ?? null,
    decidedAt,
    symbol,
    action,
    side ?? null,
    timeframe ?? null,
    motivo,
    slMultiplier ?? null,
    tpRr ?? null,
    riskPercent ?? null,
    inputsJson ?? null,
    entryPrice ?? null,
    atr ?? null,
    stopPrice ?? null,
    tpPrice ?? null,
    qtySized ?? null,
    qtyFinal ?? null,
    status,
    rejectCode ?? null,
    rejectReason ?? null,
    orderId ?? null,
    dk ?? null,
  );
  return Number(info.lastInsertRowid);
}

/** Columnas permitidas en decisions (clave camelCase JS → nombre SQL snake_case). */
const DECISIONS_COLUMNS = {
  action: "action",
  side: "side",
  timeframe: "timeframe",
  motivo: "motivo",
  slMultiplier: "sl_multiplier",
  tpRr: "tp_rr",
  riskPercent: "risk_percent",
  inputsJson: "inputs_json",
  entryPrice: "entry_price",
  atr: "atr",
  stopPrice: "stop_price",
  tpPrice: "tp_price",
  qtySized: "qty_sized",
  qtyFinal: "qty_final",
  status: "status",
  rejectCode: "reject_code",
  rejectReason: "reject_reason",
  orderId: "order_id",
  dedupeKey: "dedupe_key",
};

export function markDecision(db, decisionId, updates) {
  // Valida claves contra lista blanca y convierte camelCase → snake_case
  const sets = [];
  const values = [];
  for (const [key, val] of Object.entries(updates)) {
    const sqlCol = DECISIONS_COLUMNS[key];
    if (sqlCol === undefined) {
      throw new Error(`markDecision: columna no permitida '${key}'`);
    }
    sets.push(`${sqlCol} = ?`);
    values.push(val);
  }
  if (sets.length === 0) {
    throw new Error("markDecision: no hay columnas para actualizar");
  }
  values.push(decisionId);
  const update = db.prepare(`UPDATE decisions SET ${sets.join(", ")} WHERE id = ?`);
  update.run(...values);
}

/** ---------------------------------------------------------------------------
 *  Órdenes
 * -------------------------------------------------------------------------- */

export function upsertOrder(db, {
  id,
  runId,
  decisionId,
  symbol,
  side,
  type,
  role,
  qty,
  status,
  refPrice,
  price,
  sl,
  tp,
  fillPrice,
  commission,
  slippagePct,
  ccy,
  ocoGroup,
  parentId,
  source,
  rawJson,
  createdAt,
  filledAt,
}) {
  const insert = db.prepare(
    `INSERT INTO orders
       (id, run_id, decision_id, symbol, side, type, role, qty, ref_price, price, sl, tp,
        status, fill_price, commission, slippage_pct, ccy, oco_group, parent_id, source,
        raw_json, created_at, filled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       run_id=excluded.run_id, decision_id=excluded.decision_id, symbol=excluded.symbol,
       side=excluded.side, type=excluded.type, role=excluded.role, qty=excluded.qty,
       ref_price=excluded.ref_price, price=excluded.price, sl=excluded.sl, tp=excluded.tp,
       status=excluded.status, fill_price=excluded.fill_price, commission=excluded.commission,
       slippage_pct=excluded.slippage_pct, ccy=excluded.ccy, oco_group=excluded.oco_group,
       parent_id=excluded.parent_id, source=excluded.source, raw_json=excluded.raw_json,
       filled_at=excluded.filled_at`,
  );
  insert.run(
    id,
    runId ?? null,
    decisionId ?? null,
    symbol,
    side,
    type,
    role,
    qty,
    refPrice ?? null,
    price ?? null,
    sl ?? null,
    tp ?? null,
    status,
    fillPrice ?? null,
    commission ?? 0,
    slippagePct ?? 0,
    ccy ?? null,
    ocoGroup ?? null,
    parentId ?? null,
    source ?? null,
    rawJson ?? null,
    createdAt ?? null,
    filledAt ?? null,
  );
}

/** ---------------------------------------------------------------------------
 *  Fills (append-only: triggers impiden UPDATE/DELETE en la DB)
 * -------------------------------------------------------------------------- */

export function insertFill(db, {
  id,
  orderId,
  decisionId,
  symbol,
  side,
  qty,
  price,
  commission,
  slippagePct,
  ts,
  ccy,
  realized,
  balanceAfter,
  kind,
  tradeId,
  rawJson,
}) {
  const insert = db.prepare(
    `INSERT INTO fills
       (id, order_id, decision_id, trade_id, symbol, side, qty, price, commission,
        slippage_pct, ts, ccy, realized, balance_after, kind, raw_json, inserted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())`,
  );
  insert.run(
    id,
    orderId ?? null,
    decisionId ?? null,
    tradeId ?? null,
    symbol,
    side,
    qty,
    price,
    commission ?? 0,
    slippagePct ?? 0,
    ts,
    ccy,
    realized ?? 0,
    balanceAfter ?? null,
    kind ?? null,
    rawJson ?? null,
  );
}

/** ---------------------------------------------------------------------------
 *  Trades y daily_stats — SOLO closeTrade() escribe estas tablas
 * -------------------------------------------------------------------------- */

/**
 * Cierra un trade: escribe una fila en trades y actualiza/inserta el rollup de
 * daily_stats. Es la ÚNICA función que escribe trades y daily_stats.
 *
 * Parámetros de cálculo:
 *   r_multiple = pnl_net / risk_amount
 *   regime_json: percentil ATR, tendencia, volatilidad relativa a la entrada
 *   strategy_config_id: versión de la estrategia que produjo la señal
 */
export function closeTrade(db, {
  runId,
  decisionId,
  symbol,
  direction,
  qty,
  entryPrice,
  exitPrice,
  entryAt,
  exitAt,
  commission,
  pnlNet,
  currency,
  exitReason,
  riskAmount,
  strategyConfigId,
  regimeJson,
  mae,
  mfe,
  balanceAfter,
}) {
  const rMultiple = riskAmount && riskAmount > 0 ? pnlNet / riskAmount : null;

  const insertTrade = db.prepare(
    `INSERT INTO trades
       (run_id, decision_id, symbol, direction, qty, entry_price, exit_price,
        entry_at, exit_at, commission, pnl_net, currency, exit_reason, risk_amount,
        r_multiple, strategy_config_id, regime_json, mae, mfe, balance_after)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const info = insertTrade.run(
    runId ?? null,
    decisionId ?? null,
    symbol,
    direction,
    qty,
    entryPrice,
    exitPrice,
    entryAt,
    exitAt,
    commission ?? 0,
    pnlNet,
    currency,
    exitReason,
    riskAmount ?? null,
    rMultiple,
    strategyConfigId ?? null,
    regimeJson ?? null,
    mae ?? null,
    mfe ?? null,
    balanceAfter ?? null,
  );
  const tradeId = Number(info.lastInsertRowid);

  // Upsert de daily_stats (rollup diario que alimenta el gate paper)
  const day = new Date(exitAt * 1000).toISOString().slice(0, 10); // YYYY-MM-DD UTC
  const isWin = pnlNet > 0;
  const isLoss = pnlNet < 0;

  db.exec("BEGIN");
  try {
    const existing = db.prepare(
      `SELECT * FROM daily_stats WHERE day = ? AND currency = ?`,
    ).get(day, currency);

    if (existing) {
      db.prepare(
        `UPDATE daily_stats
           SET end_equity = COALESCE(end_equity, 0) + ?,
               realized_pnl = realized_pnl + ?,
               gross_profit = gross_profit + ?,
               gross_loss = gross_loss + ?,
               trades_closed = trades_closed + 1,
               wins = wins + ?,
               losses = losses + ?,
               updated_at = unixepoch()
         WHERE day = ? AND currency = ?`,
      ).run(
        pnlNet, pnlNet,
        isWin ? pnlNet : 0,
        isLoss ? -pnlNet : 0,
        isWin ? 1 : 0,
        isLoss ? 1 : 0,
        day, currency,
      );
    } else {
      db.prepare(
        `INSERT INTO daily_stats
           (day, currency, start_equity, end_equity, realized_pnl,
            gross_profit, gross_loss, trades_closed, wins, losses, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())`,
      ).run(
        day, currency, pnlNet, pnlNet, pnlNet,
        isWin ? pnlNet : 0, isLoss ? -pnlNet : 0,
        1, isWin ? 1 : 0, isLoss ? 1 : 0,
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  return tradeId;
}

/** ---------------------------------------------------------------------------
 *  Dedupe / idempotencia
 * -------------------------------------------------------------------------- */

export function reserveDedupe(db, { key, decisionId, orderId }) {
  const insert = db.prepare(
    `INSERT INTO dedupe_keys (key, decision_id, order_id, state, attempts, created_at, updated_at)
     VALUES (?, ?, ?, 'reserved', 0, unixepoch(), unixepoch())`,
  );
  insert.run(key, decisionId ?? null, orderId ?? null);
}

export function confirmDedupe(db, key, { state = "confirmed", orderId, attempts }) {
  const update = db.prepare(
    `UPDATE dedupe_keys
       SET state = ?, order_id = COALESCE(?, order_id),
           attempts = COALESCE(?, attempts), updated_at = unixepoch()
     WHERE key = ?`,
  );
  update.run(state, orderId ?? null, attempts ?? null, key);
}

/** ---------------------------------------------------------------------------
 *  Snapshots, heartbeat, eventos de riesgo, reconciliaciones, alertas
 * -------------------------------------------------------------------------- */

export function snapshotAccount(db, { runId, takenAt, currency, balance, startingBalance, equity, maxDrawdownPct, currentDrawdownPct, winRate, profitFactor, tradesTotal, openPositions, grossExposure, source }) {
  const insert = db.prepare(
    `INSERT INTO account_snapshots
       (run_id, taken_at, currency, balance, starting_balance, equity, max_drawdown_pct,
        current_drawdown_pct, win_rate, profit_factor, trades_total, open_positions,
        gross_exposure, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insert.run(
    runId ?? null, takenAt, currency, balance, startingBalance ?? null, equity ?? null,
    maxDrawdownPct ?? null, currentDrawdownPct ?? null, winRate ?? null,
    profitFactor ?? null, tradesTotal ?? null, openPositions ?? null,
    grossExposure ?? null, source ?? "api",
  );
}

export function snapshotPositions(db, { runId, takenAt, rows }) {
  const insert = db.prepare(
    `INSERT INTO position_snapshots
       (run_id, taken_at, symbol, qty, avg_price, avg_raw, side, sl, tp, mark_price, notional, ccy)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const r of rows) {
    insert.run(
      runId ?? null, takenAt, r.symbol, r.qty, r.avgPrice ?? null, r.avgRaw ?? null,
      r.side ?? null, r.sl ?? null, r.tp ?? null, r.markPrice ?? null,
      r.notional ?? null, r.ccy ?? null,
    );
  }
}

export function recordHeartbeat(db, { runId, ts, loopMs, feedStale, openPositions, equity, note }) {
  const insert = db.prepare(
    `INSERT INTO heartbeat (run_id, ts, loop_ms, feed_stale, open_positions, equity, note)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  insert.run(runId ?? null, ts, loopMs ?? null, feedStale ?? 0, openPositions ?? null, equity ?? null, note ?? null);
}

export function recordRiskEvent(db, { runId, ts, kind, severity, symbol, metric, value, threshold, message, detailJson }) {
  const insert = db.prepare(
    `INSERT INTO risk_events (run_id, ts, kind, severity, symbol, metric, value, threshold, message, detail_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const info = insert.run(runId ?? null, ts, kind, severity, symbol ?? null, metric ?? null, value ?? null, threshold ?? null, message, detailJson ?? null);
  return Number(info.lastInsertRowid);
}

export function recordReconciliation(db, { runId, ts, phase, ok, mismatches, detailJson, resolved }) {
  const insert = db.prepare(
    `INSERT INTO reconciliations (run_id, ts, phase, ok, mismatches, detail_json, resolved)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  insert.run(runId ?? null, ts, phase, ok ? 1 : 0, mismatches ?? 0, detailJson ?? null, resolved ?? 0);
}

/** ---------------------------------------------------------------------------
 *  kv_state
 * -------------------------------------------------------------------------- */

export function setKv(db, key, value) {
  db.prepare(
    `INSERT INTO kv_state (key, value, updated_at) VALUES (?, ?, unixepoch())
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`,
  ).run(key, String(value));
}

export function getKv(db, key) {
  const row = db.prepare("SELECT value FROM kv_state WHERE key = ?").get(key);
  return row ? row.value : null;
}

/** ---------------------------------------------------------------------------
 *  DAO de F7b / F10 (tablas creadas por la migración v2)
 * -------------------------------------------------------------------------- */

export function upsertCandles(db, rows) {
  const select = db.prepare("SELECT source FROM candles_cache WHERE symbol = ? AND interval = ? AND time = ?");
  const insert = db.prepare(
    `INSERT INTO candles_cache
       (symbol, interval, time, open, high, low, close, volume, source, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
     ON CONFLICT(symbol, interval, time) DO UPDATE SET
       open=excluded.open, high=excluded.high, low=excluded.low, close=excluded.close,
       volume=excluded.volume, fetched_at=unixepoch()`,
  );
  db.exec("BEGIN");
  try {
    for (const r of rows) {
      // No actualizar source si ya existe y difiere (regla de conflicto)
      const existing = select.get(r.symbol, r.interval, r.time);
      if (existing && existing.source !== r.source) {
        // No hacer nada, mantener el source existente
        continue;
      }
      insert.run(r.symbol, r.interval, r.time, r.open, r.high, r.low, r.close, r.volume ?? null, r.source ?? null);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function createSimRun(db, { uid: runUid, strategyConfigId, startTime, endTime, seed, latencyBars, dbPath, configJson, status }) {
  const insert = db.prepare(
    `INSERT INTO sim_runs (uid, strategy_config_id, start_time, end_time, seed, latency_bars, db_path, config_json, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const info = insert.run(runUid, strategyConfigId, startTime, endTime, seed, latencyBars ?? 1, dbPath ?? null, configJson, status ?? "running");
  return Number(info.lastInsertRowid);
}

export function finishSimRun(db, simRunId, { status = "done", metricsJson, resultHash }) {
  const update = db.prepare(
    `UPDATE sim_runs SET status = ?, end_time = unixepoch(), metrics_json = ?, result_hash = ? WHERE id = ?`,
  );
  update.run(status, metricsJson ?? null, resultHash ?? null, simRunId);
}

export function upsertExternalSource(db, { name, origin, accessType, notes }) {
  const insert = db.prepare(
    `INSERT INTO external_sources (name, origin, access_type, notes, added_at)
     VALUES (?, ?, ?, ?, unixepoch())
     ON CONFLICT(name) DO UPDATE SET origin=excluded.origin, access_type=excluded.access_type, notes=excluded.notes`,
  );
  const info = insert.run(name, origin ?? null, accessType, notes ?? null);
  return Number(info.lastInsertRowid);
}

export function importExternalSignal(db, {
  sourceId, publishedAt, executedAt, timing, symbol, side, entryPrice, exitPrice, qty, sl, tp, commission, rowHash,
}) {
  const insert = db.prepare(
    `INSERT INTO external_signals
       (source_id, published_at, executed_at, timing, symbol, side, entry_price, exit_price,
        qty, sl, tp, commission, row_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const info = insert.run(
    sourceId, publishedAt ?? null, executedAt, timing, symbol, side,
    entryPrice, exitPrice, qty, sl ?? null, tp ?? null, commission ?? null, rowHash,
  );
  return Number(info.lastInsertRowid);
}

export function saveConfidence(db, {
  strategyConfigId, source, evaluatedAt, n, expectancyR, expLo, expHi, winRate, wrLo, wrHi,
  profitFactor, pfLo, pfHi, maxDrawdownPct, vsBaselineP, state, riskMultiplier, reasonsJson,
}) {
  const insert = db.prepare(
    `INSERT INTO strategy_confidence
       (strategy_config_id, source, evaluated_at, n, expectancy_r, exp_lo, exp_hi,
        win_rate, wr_lo, wr_hi, profit_factor, pf_lo, pf_hi, max_drawdown_pct, vs_baseline_p,
        state, risk_multiplier, reasons_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(strategy_config_id, source, evaluated_at) DO UPDATE SET
       n=excluded.n, expectancy_r=excluded.expectancy_r, exp_lo=excluded.exp_lo,
       exp_hi=excluded.exp_hi, win_rate=excluded.win_rate, wr_lo=excluded.wr_lo,
       wr_hi=excluded.wr_hi, profit_factor=excluded.profit_factor, pf_lo=excluded.pf_lo,
       pf_hi=excluded.pf_hi, max_drawdown_pct=excluded.max_drawdown_pct,
       vs_baseline_p=excluded.vs_baseline_p, state=excluded.state,
       risk_multiplier=excluded.risk_multiplier, reasons_json=excluded.reasons_json`,
  );
  const info = insert.run(
    strategyConfigId, source, evaluatedAt, n, expectancyR ?? null, expLo ?? null, expHi ?? null,
    winRate ?? null, wrLo ?? null, wrHi ?? null, profitFactor ?? null, pfLo ?? null, pfHi ?? null,
    maxDrawdownPct ?? null, vsBaselineP ?? null, state, riskMultiplier ?? 1, reasonsJson ?? null,
  );
  return Number(info.lastInsertRowid);
}

/** Cierra la conexión. */
export function closeDb(db) {
  db.close();
}
