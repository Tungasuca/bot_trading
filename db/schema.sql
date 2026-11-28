-- =============================================================================
-- bot_training · esquema SQLite v1
-- Contrato: PROMPT-AGENTE-BOT.md (LinkCharts API v1)
-- Convenciones:
--   · Timestamps INTEGER en segundos epoch UTC (unixepoch()).
--   · Booleanos INTEGER 0/1.
--   · JSON en columnas TEXT *_json (validar en la app).
--   · STRICT en todas las tablas: tipos explícitos, sin coerciones silenciosas.
--   · La fuente de verdad de la cuenta es LinkCharts. Esta DB es auditoría,
--     seguimiento y evaluación del gate paper; nunca reemplaza el estado remoto.
-- =============================================================================

PRAGMA foreign_keys = ON;

-- -----------------------------------------------------------------------------
-- 1. Configuración y estado propio del bot
-- -----------------------------------------------------------------------------

CREATE TABLE kv_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TABLE symbols (
  symbol   TEXT PRIMARY KEY,
  kind     TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('crypto','stock','index','other')),
  currency TEXT NOT NULL,
  qty_step TEXT NOT NULL DEFAULT '0.00000001', -- decimal como texto: evita error de float
  enabled  INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  notes    TEXT
) STRICT;

CREATE TABLE strategy_configs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  hash         TEXT NOT NULL UNIQUE,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
  label        TEXT,
  payload_json TEXT NOT NULL
) STRICT;

-- Una corrida = un proceso del bot desde el arranque hasta el apagado.
CREATE TABLE runs (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  uid              TEXT NOT NULL UNIQUE,
  mode             TEXT NOT NULL CHECK (mode IN ('paper','backtest','live')),
  status           TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','stopped','crashed','finished')),
  started_at       INTEGER NOT NULL,
  ended_at         INTEGER,
  stop_reason      TEXT,
  contract_version INTEGER NOT NULL,
  strategy_id      INTEGER REFERENCES strategy_configs(id),
  config_json      TEXT NOT NULL,
  host             TEXT,
  git_sha          TEXT
) STRICT;

-- -----------------------------------------------------------------------------
-- 2. Señal → decisión → orden → fill → trade
-- -----------------------------------------------------------------------------

CREATE TABLE decisions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id       INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  strategy_id  INTEGER REFERENCES strategy_configs(id),
  decided_at   INTEGER NOT NULL,
  symbol       TEXT NOT NULL,
  side         TEXT NOT NULL CHECK (side IN ('buy','sell')),
  timeframe    TEXT,
  motivo       TEXT NOT NULL,
  sl_multiplier REAL,
  tp_rr        REAL,
  inputs_json  TEXT,          -- barras/indicadores usados por la señal
  entry_price  REAL,
  atr          REAL,
  stop_price   REAL,
  tp_price     REAL,
  qty_sized    REAL,          -- tamaño base (API calculate-position)
  qty_final    REAL,          -- tras tope de nocional y redondeo al step
  status       TEXT NOT NULL CHECK (status IN ('accepted','rejected','sent','filled','error','skipped')),
  reject_code  TEXT,          -- MAX_POSITIONS, MAX_EXPOSURE, MAX_NOTIONAL, MIN_STOP, KILL_SWITCH,
                              -- STALE_TICK, MARKET_CLOSED, LIMIT_FORBIDDEN, NO_FLIP, ALLOW_SHORT,
                              -- CONTRACT, DUPLICATE, INSUFFICIENT_BALANCE, RISK_TOO_SMALL, ...
  reject_reason TEXT,
  order_id     TEXT,          -- id de LinkCharts (trazabilidad)
  dedupe_key   TEXT,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

-- Órdenes espejo de LinkCharts (entrada + OCO hijos + salidas manuales).
CREATE TABLE orders (
  id           TEXT PRIMARY KEY,             -- order.id de LinkCharts
  run_id       INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  decision_id  INTEGER REFERENCES decisions(id) ON DELETE SET NULL,
  symbol       TEXT NOT NULL,
  side         TEXT NOT NULL CHECK (side IN ('buy','sell')),
  type         TEXT NOT NULL CHECK (type IN ('market','stop','limit')),
  role         TEXT NOT NULL CHECK (role IN ('entry','exit','sl','tp','flatten','manual')),
  qty          REAL NOT NULL CHECK (qty > 0),
  ref_price    REAL,
  price        REAL,
  sl           REAL,
  tp           REAL,
  status       TEXT NOT NULL CHECK (status IN ('open','filled','cancelled','rejected')),
  fill_price   REAL,
  commission   REAL,
  slippage_pct REAL,
  ccy          TEXT,
  oco_group    TEXT,
  parent_id    TEXT REFERENCES orders(id) ON DELETE SET NULL,
  created_at   INTEGER,
  filled_at    INTEGER,
  source       TEXT,
  raw_json     TEXT,
  inserted_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  -- Regla dura del prompt (sección 7): una entrada del bot siempre es market.
  CHECK (role <> 'entry' OR type = 'market')
) STRICT;

CREATE TABLE trades (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id       INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  decision_id  INTEGER REFERENCES decisions(id) ON DELETE SET NULL,
  symbol       TEXT NOT NULL,
  direction    TEXT NOT NULL CHECK (direction IN ('long','short')),
  qty          REAL NOT NULL CHECK (qty > 0),
  entry_price  REAL NOT NULL,
  exit_price   REAL NOT NULL,
  entry_at     INTEGER NOT NULL,
  exit_at      INTEGER NOT NULL,
  commission   REAL NOT NULL DEFAULT 0,
  pnl_gross    REAL,
  pnl_net      REAL NOT NULL,
  currency     TEXT NOT NULL,
  exit_reason  TEXT NOT NULL CHECK (exit_reason IN ('TP','SL','manual','kill_switch','stale_flatten','reconcile','external')),
  risk_amount  REAL,
  r_multiple   REAL,
  bars_held    INTEGER,
  balance_after REAL,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

-- Fills: append-only (ver triggers al final). LinkCharts solo conserva 200.
CREATE TABLE fills (
  id           TEXT PRIMARY KEY,
  order_id     TEXT REFERENCES orders(id) ON DELETE SET NULL,
  decision_id  INTEGER REFERENCES decisions(id) ON DELETE SET NULL,
  trade_id     INTEGER REFERENCES trades(id) ON DELETE SET NULL,
  symbol       TEXT NOT NULL,
  side         TEXT NOT NULL CHECK (side IN ('buy','sell')),
  qty          REAL NOT NULL CHECK (qty > 0),
  price        REAL NOT NULL CHECK (price > 0),
  commission   REAL NOT NULL DEFAULT 0,
  slippage_pct REAL NOT NULL DEFAULT 0,
  ts           INTEGER NOT NULL,
  ccy          TEXT NOT NULL,
  realized     REAL NOT NULL DEFAULT 0,
  balance_after REAL,
  kind         TEXT CHECK (kind IN ('entry','exit')),
  raw_json     TEXT,
  inserted_at  INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

-- Dedupe/idempotencia local (sección 5 del prompt: el server no tiene clientOrderId).
CREATE TABLE dedupe_keys (
  key         TEXT PRIMARY KEY,
  decision_id INTEGER REFERENCES decisions(id) ON DELETE SET NULL,
  order_id    TEXT,
  state       TEXT NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','sent','confirmed','abandoned')),
  attempts    INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  detail_json TEXT,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at  INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

-- -----------------------------------------------------------------------------
-- 3. Seguimiento: snapshots, ticks, watchdog, reconciliación, alertas
-- -----------------------------------------------------------------------------

CREATE TABLE account_snapshots (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id             INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  taken_at           INTEGER NOT NULL,
  currency           TEXT NOT NULL,
  balance            REAL NOT NULL,
  starting_balance   REAL,
  equity             REAL,
  max_drawdown_pct   REAL,
  current_drawdown_pct REAL,
  win_rate           REAL,
  profit_factor      REAL,
  trades_total       INTEGER,
  open_positions     INTEGER,
  gross_exposure     REAL,
  source             TEXT NOT NULL DEFAULT 'api'
) STRICT;

CREATE TABLE position_snapshots (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id      INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  taken_at    INTEGER NOT NULL,
  symbol      TEXT NOT NULL,
  qty         REAL NOT NULL,
  avg_price   REAL,
  avg_raw     REAL,
  side        TEXT CHECK (side IN ('buy','sell')),
  sl          REAL,
  tp          REAL,
  mark_price  REAL,
  notional    REAL,
  ccy         TEXT
) STRICT;

CREATE TABLE ticks (
  symbol TEXT NOT NULL,
  ts_ms  INTEGER NOT NULL,
  price  REAL NOT NULL CHECK (price > 0),
  high   REAL,
  low    REAL,
  source TEXT,
  PRIMARY KEY (symbol, ts_ms)
) STRICT, WITHOUT ROWID;

CREATE TABLE tick_health (
  symbol        TEXT PRIMARY KEY,
  last_tick_at  INTEGER,
  last_quote_at INTEGER,
  last_price    REAL,
  stale         INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0,1)),
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TABLE heartbeat (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id         INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  ts             INTEGER NOT NULL,
  loop_ms        INTEGER,
  feed_stale     INTEGER NOT NULL DEFAULT 0 CHECK (feed_stale IN (0,1)),
  open_positions INTEGER,
  equity         REAL,
  note           TEXT
) STRICT;

CREATE TABLE reconciliations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id      INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  ts          INTEGER NOT NULL,
  phase       TEXT NOT NULL CHECK (phase IN ('startup','runtime','error_recovery')),
  ok          INTEGER NOT NULL CHECK (ok IN (0,1)),
  mismatches  INTEGER NOT NULL DEFAULT 0,
  detail_json TEXT,
  resolved    INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0,1))
) STRICT;

CREATE TABLE risk_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id      INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  ts          INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('kill_switch','limit_breach','stale_feed','reconcile_mismatch','contract_mismatch','order_rejected','alert')),
  severity    TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  symbol      TEXT,
  metric      TEXT,
  value       REAL,
  threshold   REAL,
  message     TEXT NOT NULL,
  detail_json TEXT,
  resolved_at INTEGER
) STRICT;

CREATE TABLE alerts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ts            INTEGER NOT NULL,
  risk_event_id INTEGER REFERENCES risk_events(id) ON DELETE SET NULL,
  kind          TEXT NOT NULL,
  severity      TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  message       TEXT NOT NULL,
  channel       TEXT,                       -- log | webhook | desktop
  delivered     INTEGER NOT NULL DEFAULT 0 CHECK (delivered IN (0,1)),
  attempts      INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  delivered_at  INTEGER,
  error         TEXT
) STRICT;

CREATE TABLE kill_switch (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  activated_at  INTEGER NOT NULL,
  deactivated_at INTEGER,
  reason        TEXT NOT NULL,
  metric        TEXT,
  value         REAL,
  threshold     REAL,
  action        TEXT CHECK (action IN ('block','flatten')),
  reset_by      TEXT,
  note          TEXT
) STRICT;

-- Ancla diaria para el reset de "pérdida del día" (sección 3).
CREATE TABLE daily_anchors (
  day          TEXT NOT NULL,               -- YYYY-MM-DD UTC
  currency     TEXT NOT NULL,
  start_equity REAL NOT NULL,
  peak_equity  REAL NOT NULL,
  updated_at   INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (day, currency)
) STRICT;

-- Rollup diario: alimenta el gate paper (sección 9).
CREATE TABLE daily_stats (
  day                TEXT NOT NULL,
  currency           TEXT NOT NULL,
  start_equity       REAL,
  end_equity         REAL,
  realized_pnl       REAL NOT NULL DEFAULT 0,
  gross_profit       REAL NOT NULL DEFAULT 0,
  gross_loss         REAL NOT NULL DEFAULT 0,
  trades_closed      INTEGER NOT NULL DEFAULT 0,
  wins               INTEGER NOT NULL DEFAULT 0,
  losses             INTEGER NOT NULL DEFAULT 0,
  max_drawdown_pct   REAL,
  daily_loss_pct     REAL,
  decisions_accepted INTEGER NOT NULL DEFAULT 0,
  decisions_rejected INTEGER NOT NULL DEFAULT 0,
  kill_switch_active INTEGER NOT NULL DEFAULT 0 CHECK (kill_switch_active IN (0,1)),
  paper_ok           INTEGER NOT NULL DEFAULT 0 CHECK (paper_ok IN (0,1)),
  report_json        TEXT,
  updated_at         INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (day, currency)
) STRICT;

CREATE TABLE paper_gate (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  evaluated_at        INTEGER NOT NULL,
  currency            TEXT NOT NULL,
  days_consecutive    INTEGER NOT NULL,
  trades_closed       INTEGER NOT NULL,
  max_drawdown_pct    REAL,
  profit_factor       REAL,
  win_rate            REAL,
  worst_daily_loss_pct REAL,
  paper_ok            INTEGER NOT NULL CHECK (paper_ok IN (0,1)),
  reasons_json        TEXT,
  UNIQUE (evaluated_at, currency)
) STRICT;

-- Comparación de variantes (backtest, paper, walk-forward) sobre la misma DB.
CREATE TABLE experiments (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  kind          TEXT NOT NULL CHECK (kind IN ('backtest','paper','walk_forward')),
  label         TEXT NOT NULL,
  strategy_hash TEXT,
  params_json   TEXT,
  started_at    INTEGER,
  ended_at      INTEGER,
  metrics_json  TEXT,
  verdict       TEXT CHECK (verdict IN ('pass','fail','inconclusive')),
  notes         TEXT
) STRICT;

-- -----------------------------------------------------------------------------
-- 4. Índices
-- -----------------------------------------------------------------------------

CREATE INDEX idx_decisions_time       ON decisions(decided_at);
CREATE INDEX idx_decisions_symbol     ON decisions(symbol, decided_at);
CREATE INDEX idx_decisions_status     ON decisions(status, decided_at);
CREATE INDEX idx_orders_symbol_time   ON orders(symbol, created_at);
CREATE INDEX idx_orders_status        ON orders(status);
CREATE INDEX idx_orders_decision      ON orders(decision_id);
CREATE INDEX idx_fills_time           ON fills(ts);
CREATE INDEX idx_fills_symbol_time    ON fills(symbol, ts);
CREATE INDEX idx_trades_exit          ON trades(exit_at);
CREATE INDEX idx_trades_symbol_exit   ON trades(symbol, exit_at);
CREATE INDEX idx_account_ccy_time     ON account_snapshots(currency, taken_at);
CREATE INDEX idx_position_sym_time    ON position_snapshots(symbol, taken_at);
CREATE INDEX idx_risk_events_time     ON risk_events(ts);
CREATE INDEX idx_heartbeat_time       ON heartbeat(ts);
CREATE INDEX idx_alerts_pending       ON alerts(delivered, ts);
CREATE INDEX idx_daily_stats_day      ON daily_stats(day);

-- -----------------------------------------------------------------------------
-- 5. Vistas de operación y evaluación
-- -----------------------------------------------------------------------------

CREATE VIEW v_open_orders AS
SELECT o.id, o.symbol, o.role, o.type, o.side, o.qty, o.price, o.sl, o.tp,
       o.oco_group, o.decision_id, o.created_at
FROM orders o
WHERE o.status = 'open';

CREATE VIEW v_trade_audit AS
SELECT t.id, t.symbol, t.direction, t.qty, t.entry_price, t.exit_price,
       t.pnl_net, t.r_multiple, t.exit_reason, t.currency, t.run_id,
       datetime(t.entry_at, 'unixepoch') AS entry_utc,
       datetime(t.exit_at,  'unixepoch') AS exit_utc,
       t.decision_id, d.motivo AS motivo_entrada
FROM trades t
LEFT JOIN decisions d ON d.id = t.decision_id;

CREATE VIEW v_daily_pnl AS
SELECT date(t.exit_at, 'unixepoch') AS day,
       t.currency,
       COUNT(*)                                        AS trades,
       SUM(CASE WHEN t.pnl_net > 0 THEN 1 ELSE 0 END)  AS wins,
       SUM(CASE WHEN t.pnl_net < 0 THEN 1 ELSE 0 END)  AS losses,
       ROUND(SUM(t.pnl_net), 8)                        AS pnl_net,
       ROUND(SUM(t.commission), 8)                     AS commission
FROM trades t
GROUP BY day, t.currency;

CREATE VIEW v_decision_funnel AS
SELECT date(decided_at, 'unixepoch') AS day,
       status,
       COUNT(*) AS n
FROM decisions
GROUP BY day, status;

CREATE VIEW v_latest_account AS
SELECT a.*
FROM account_snapshots a
WHERE a.taken_at = (
  SELECT MAX(b.taken_at) FROM account_snapshots b WHERE b.currency = a.currency
);

CREATE VIEW v_latest_gate AS
SELECT g.*
FROM paper_gate g
WHERE g.evaluated_at = (SELECT MAX(evaluated_at) FROM paper_gate);

-- Insumos agregados para evaluar el gate (sección 9). La decisión final la toma la app.
CREATE VIEW v_gate_inputs AS
SELECT currency,
       COUNT(*)                                                   AS days,
       SUM(trades_closed)                                         AS trades_closed,
       ROUND(SUM(wins) * 100.0 / NULLIF(SUM(trades_closed), 0), 2) AS win_rate,
       ROUND(SUM(gross_profit) / NULLIF(SUM(gross_loss), 0), 3)   AS profit_factor,
       ROUND(MAX(max_drawdown_pct), 3)                            AS max_drawdown_pct,
       ROUND(MIN(daily_loss_pct), 3)                              AS worst_daily_loss_pct
FROM daily_stats
GROUP BY currency;

CREATE VIEW v_unresolved_risk AS
SELECT id, ts, kind, severity, symbol, metric, value, threshold, message
FROM risk_events
WHERE resolved_at IS NULL AND severity IN ('warning', 'critical')
ORDER BY ts DESC;

-- -----------------------------------------------------------------------------
-- 6. Tablas append-only (auditoría inmutable)
-- -----------------------------------------------------------------------------

CREATE TRIGGER trg_fills_no_update BEFORE UPDATE ON fills
BEGIN
  SELECT RAISE(ABORT, 'fills es append-only');
END;

CREATE TRIGGER trg_fills_no_delete BEFORE DELETE ON fills
BEGIN
  SELECT RAISE(ABORT, 'fills es append-only');
END;

CREATE TRIGGER trg_ticks_no_update BEFORE UPDATE ON ticks
BEGIN
  SELECT RAISE(ABORT, 'ticks es append-only');
END;

CREATE TRIGGER trg_ticks_no_delete BEFORE DELETE ON ticks
BEGIN
  SELECT RAISE(ABORT, 'ticks es append-only');
END;

PRAGMA user_version = 1;
