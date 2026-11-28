-- =============================================================================
-- 0002_f7b_f10.sql · Migración coordinada de las adendas F7b y F10 (schema v1 → v2)
-- =============================================================================
-- ESTADO: PROPUESTA. NO APLICADA. Este archivo no se ejecuta solo.
--
-- Requisitos antes de aplicarla:
--   1. `npm run db:backup` (VACUUM INTO) y verificar el backup con `db:check`.
--   2. Bot detenido: es la única conexión escritora.
--   3. Runner de migraciones con `PRAGMA foreign_keys = OFF` ANTES de esta sesión,
--      `BEGIN IMMEDIATE` ... `COMMIT`, y luego `PRAGMA foreign_keys = ON` +
--      `PRAGMA foreign_key_check` + subir `SCHEMA_VERSION` a 2 en db/db.mjs (etapa F1).
--   4. Un test que aplique esta migración a una copia descartable y verifique conteos.
--
-- Qué cambia y por qué:
--   · F7b: velas cacheadas, corridas de simulación, fuentes y señales externas.
--   · F10: confianza por versión/fuente, MAE/MFE, régimen, modo sombra.
--   · `trades.source` se agrega UNA sola vez (F7b y F10 lo comparten).
--   · `decisions` se reconstruye porque SQLite no permite alterar un CHECK ni
--     quitar el NOT NULL de `side`: hay que aceptar `hold` y `shadow` y `action`.
--   · Nada se borra: todas las filas de `decisions` se copian con su id.
--
-- Rollback: no hay migración inversa. Se restaura el backup y se baja la versión.
-- =============================================================================

BEGIN IMMEDIATE;

-- -----------------------------------------------------------------------------
-- 1. strategy_configs pasa a cumplir el rol de "strategy_versions" (adenda §16)
-- -----------------------------------------------------------------------------
ALTER TABLE strategy_configs ADD COLUMN name TEXT;
ALTER TABLE strategy_configs ADD COLUMN code_hash TEXT;
ALTER TABLE strategy_configs ADD COLUMN status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('active', 'engineering', 'shadow', 'retired'));

-- Nombres alineados con la adenda: `strategy_config_id` en todas las tablas.
ALTER TABLE runs RENAME COLUMN strategy_id TO strategy_config_id;

-- -----------------------------------------------------------------------------
-- 2. F7b · simulaciones y replay
-- -----------------------------------------------------------------------------
CREATE TABLE sim_runs (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  uid                 TEXT NOT NULL UNIQUE,
  strategy_config_id  INTEGER NOT NULL REFERENCES strategy_configs(id),
  start_time          INTEGER NOT NULL,
  end_time            INTEGER NOT NULL,
  seed                INTEGER NOT NULL,
  latency_bars        INTEGER NOT NULL DEFAULT 1 CHECK (latency_bars >= 0),
  db_path             TEXT,        -- DB propia de la corrida (aislamiento por archivo)
  config_json         TEXT NOT NULL,
  result_hash         TEXT,        -- hash determinista del resultado
  status              TEXT NOT NULL DEFAULT 'running'
                      CHECK (status IN ('running', 'done', 'failed')),
  metrics_json        TEXT,
  created_at          INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK (end_time > start_time)
) STRICT;

CREATE TABLE candles_cache (
  symbol     TEXT NOT NULL,
  interval   TEXT NOT NULL,
  time       INTEGER NOT NULL,     -- apertura de la vela (epoch UTC)
  open       REAL NOT NULL,
  high       REAL NOT NULL,
  low        REAL NOT NULL,
  close      REAL NOT NULL,
  volume     REAL,
  source     TEXT,
  fetched_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (symbol, interval, time),
  CHECK (high >= low),
  CHECK (high >= open AND high >= close),
  CHECK (low <= open AND low <= close)
) STRICT, WITHOUT ROWID;

CREATE TABLE external_sources (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL UNIQUE,
  origin      TEXT,
  access_type TEXT NOT NULL CHECK (access_type IN ('realtime', 'closed_history')),
  notes       TEXT,
  added_at    INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TABLE external_signals (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id    INTEGER NOT NULL REFERENCES external_sources(id) ON DELETE CASCADE,
  published_at INTEGER,            -- cuándo fue pública la señal
  executed_at  INTEGER NOT NULL,   -- cuándo la ejecutó la fuente
  timing       TEXT NOT NULL CHECK (timing IN ('published', 'executed_only')),
  symbol       TEXT NOT NULL,
  side         TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  entry_price  REAL NOT NULL CHECK (entry_price > 0),
  exit_price   REAL NOT NULL CHECK (exit_price > 0),
  qty          REAL NOT NULL CHECK (qty > 0),
  sl           REAL,
  tp           REAL,
  commission   REAL,
  row_hash     TEXT NOT NULL UNIQUE,   -- importar dos veces no duplica
  imported_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK (
    (timing = 'published' AND published_at IS NOT NULL)
    OR (timing = 'executed_only' AND published_at IS NULL)
  )
) STRICT;

-- Variantes probadas: enlazarlas a su corrida de simulación.
ALTER TABLE experiments ADD COLUMN sim_run_id INTEGER REFERENCES sim_runs(id);

-- -----------------------------------------------------------------------------
-- 3. trades: `source` una sola vez + métricas de excursión y régimen (F10)
-- -----------------------------------------------------------------------------
ALTER TABLE trades ADD COLUMN source TEXT NOT NULL DEFAULT 'own_paper'
  CHECK (source = 'own_paper' OR source = 'backtest' OR source LIKE 'external:%');
ALTER TABLE trades ADD COLUMN strategy_config_id INTEGER REFERENCES strategy_configs(id);
ALTER TABLE trades ADD COLUMN sim_run_id INTEGER REFERENCES sim_runs(id);
ALTER TABLE trades ADD COLUMN mae REAL;          -- máxima excursión adversa
ALTER TABLE trades ADD COLUMN mfe REAL;          -- máxima excursión favorable
ALTER TABLE trades ADD COLUMN regime_json TEXT;  -- percentil ATR, tendencia, etc.

UPDATE trades
SET strategy_config_id = (
  SELECT d.strategy_id FROM decisions d WHERE d.id = trades.decision_id
)
WHERE strategy_config_id IS NULL AND decision_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 4. F10 · confianza por versión y fuente
-- -----------------------------------------------------------------------------
CREATE TABLE strategy_confidence (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  strategy_config_id  INTEGER NOT NULL REFERENCES strategy_configs(id),
  source              TEXT NOT NULL,      -- own_paper | backtest | external:<nombre>
  evaluated_at        INTEGER NOT NULL,
  n                   INTEGER NOT NULL CHECK (n >= 0),
  expectancy_r        REAL,
  exp_lo              REAL,
  exp_hi              REAL,
  win_rate            REAL,
  wr_lo               REAL,
  wr_hi               REAL,
  profit_factor       REAL,
  pf_lo               REAL,
  pf_hi               REAL,
  max_drawdown_pct    REAL,
  vs_baseline_p       REAL,
  state               TEXT NOT NULL
                      CHECK (state IN ('INSUFICIENTE', 'EN_OBSERVACION', 'RESPALDADO', 'DETERIORO')),
  risk_multiplier     REAL NOT NULL CHECK (risk_multiplier >= 0 AND risk_multiplier <= 1),
  reasons_json        TEXT,
  UNIQUE (strategy_config_id, source, evaluated_at)
) STRICT;

-- -----------------------------------------------------------------------------
-- 5. Gate de ingeniería: órdenes duplicadas y posiciones sin OCO (adenda §7.9)
-- -----------------------------------------------------------------------------
ALTER TABLE daily_stats ADD COLUMN duplicate_orders INTEGER NOT NULL DEFAULT 0;
ALTER TABLE daily_stats ADD COLUMN positions_without_oco INTEGER NOT NULL DEFAULT 0;
ALTER TABLE paper_gate ADD COLUMN duplicate_orders INTEGER;
ALTER TABLE paper_gate ADD COLUMN positions_without_oco INTEGER;

-- -----------------------------------------------------------------------------
-- 6. decisions: hold, shadow y action (reconstrucción obligatoria)
-- -----------------------------------------------------------------------------
DROP VIEW v_trade_audit;
DROP VIEW v_decision_funnel;

CREATE TABLE decisions_v2 (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id             INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  strategy_config_id INTEGER REFERENCES strategy_configs(id),
  decided_at         INTEGER NOT NULL,
  symbol             TEXT NOT NULL,
  action             TEXT NOT NULL
                     CHECK (action IN ('open_long', 'open_short', 'close', 'hold')),
  side               TEXT CHECK (side IN ('buy', 'sell')),   -- NULL en close/hold
  timeframe          TEXT,
  motivo             TEXT NOT NULL,
  sl_multiplier      REAL,
  tp_rr              REAL,
  risk_percent       REAL,        -- Signal.riskPercent (adenda §9)
  inputs_json        TEXT,
  entry_price        REAL,
  atr                REAL,
  stop_price         REAL,
  tp_price           REAL,
  qty_sized          REAL,
  qty_final          REAL,
  status             TEXT NOT NULL
                     CHECK (status IN ('accepted', 'rejected', 'hold', 'shadow',
                                       'sent', 'filled', 'error')),
  reject_code        TEXT,
  reject_reason      TEXT,
  order_id           TEXT,
  dedupe_key         TEXT,
  created_at         INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK (
    (action IN ('open_long', 'open_short') AND side = CASE action
       WHEN 'open_long' THEN 'buy' ELSE 'sell' END)
    OR (action IN ('close', 'hold') AND side IS NULL)
  ),
  CHECK (status <> 'hold' OR action = 'hold'),
  CHECK (status <> 'shadow' OR action IN ('open_long', 'open_short', 'close'))
) STRICT;

INSERT INTO decisions_v2 (
  id, run_id, strategy_config_id, decided_at, symbol, action, side, timeframe, motivo,
  sl_multiplier, tp_rr, inputs_json, entry_price, atr, stop_price, tp_price,
  qty_sized, qty_final, status, reject_code, reject_reason, order_id, dedupe_key, created_at
)
SELECT
  id, run_id, strategy_id, decided_at, symbol,
  CASE side WHEN 'buy' THEN 'open_long' ELSE 'open_short' END,
  side, timeframe, motivo,
  sl_multiplier, tp_rr, inputs_json, entry_price, atr, stop_price, tp_price,
  qty_sized, qty_final,
  CASE status WHEN 'skipped' THEN 'shadow' ELSE status END,
  reject_code, reject_reason, order_id, dedupe_key, created_at
FROM decisions;

DROP TABLE decisions;
ALTER TABLE decisions_v2 RENAME TO decisions;

CREATE INDEX idx_decisions_time     ON decisions(decided_at);
CREATE INDEX idx_decisions_symbol   ON decisions(symbol, decided_at);
CREATE INDEX idx_decisions_status   ON decisions(status, decided_at);
CREATE INDEX idx_decisions_action   ON decisions(action, decided_at);

CREATE VIEW v_trade_audit AS
SELECT t.id, t.symbol, t.direction, t.qty, t.entry_price, t.exit_price,
       t.pnl_net, t.r_multiple, t.exit_reason, t.currency, t.run_id, t.source,
       t.strategy_config_id, t.mae, t.mfe, t.sim_run_id,
       datetime(t.entry_at, 'unixepoch') AS entry_utc,
       datetime(t.exit_at,  'unixepoch') AS exit_utc,
       t.decision_id, d.motivo AS motivo_entrada,
       d.action AS accion_entrada, d.risk_percent
FROM trades t
LEFT JOIN decisions d ON d.id = t.decision_id;

CREATE VIEW v_decision_funnel AS
SELECT date(decided_at, 'unixepoch') AS day, action, status, COUNT(*) AS n
FROM decisions
GROUP BY day, action, status;

-- -----------------------------------------------------------------------------
-- 7. Índices de las tablas nuevas
-- -----------------------------------------------------------------------------
CREATE INDEX idx_trades_source        ON trades(source, exit_at);
CREATE INDEX idx_sim_runs_strategy    ON sim_runs(strategy_config_id, created_at);
CREATE INDEX idx_external_signals_src ON external_signals(source_id, executed_at);
CREATE INDEX idx_confidence_lookup    ON strategy_confidence(strategy_config_id, source, evaluated_at);

-- -----------------------------------------------------------------------------
-- 8. Umbrales configurables (valores de partida, no constantes de código)
-- -----------------------------------------------------------------------------
INSERT OR IGNORE INTO kv_state (key, value) VALUES
  ('confidence.min_trades_insufficient',   '30'),
  ('confidence.min_trades_supported',      '100'),
  ('confidence.bootstrap_resamples',       '5000'),
  ('confidence.bootstrap_seed',            '20260101'),
  ('confidence.bootstrap_block_size',      '1'),
  ('confidence.risk_multiplier.INSUFICIENTE',  '0.5'),
  ('confidence.risk_multiplier.EN_OBSERVACION','0.5'),
  ('confidence.risk_multiplier.RESPALDADO',    '1.0'),
  ('confidence.risk_multiplier.DETERIORO',     '0.25'),
  ('deterioration.expectancy_window',      '30'),
  ('deterioration.losing_streak_prob',     '0.01'),
  ('deterioration.drawdown_multiplier',    '1.5'),
  ('deterioration.slippage_tolerance_pct', '0.1'),
  ('shadow.enabled',                       '0');

PRAGMA user_version = 2;

COMMIT;
