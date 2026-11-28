# Arquitectura de la base local — `bot_training.db`

**Motor:** SQLite 3.54.1 embebido vía `node:sqlite` (sin servidor, sin dependencias)
**Archivo:** `bot_trading/data/bot_training.db` (configurable con `BOT_DB_PATH`)
**Esquema:** v1 aplicado (22 tablas, 8 vistas) · **v2 propuesta** en
[`../db/migrations/0002_f7b_f10.sql`](../db/migrations/0002_f7b_f10.sql) (27 tablas, 8 vistas) ·
WAL · `STRICT`

---

## 1. Por qué SQLite y no JSONL/Postgres

| Opción | Veredicto |
|---|---|
| JSONL (sugerido por el prompt) | Insuficiente para el gate: no permite joins ni agregados; se conserva como **export** derivado |
| **SQLite** | **Elegida**: un archivo, transaccional, consultable, portable, cero operación |
| Postgres | Overkill para un proceso local y un solo escritor |
| DuckDB | Bueno para analítica, peor para escritura transaccional del loop |

La DB **no reemplaza** a LinkCharts: es auditoría, seguimiento y evidencia del gate paper. El saldo
y las posiciones se leen siempre de `/api/trading/state`.

---

## 2. Configuración y convenciones

```
PRAGMA journal_mode = WAL;      -- lectores (CLI/reportes) sin bloquear al bot
PRAGMA synchronous  = NORMAL;   -- durabilidad suficiente para paper
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

- **Timestamps:** `INTEGER` en segundos epoch UTC (los de LinkCharts ya vienen así). `ticks.ts_ms`
  en milisegundos para ordenar dentro del segundo.
- **Booleanos:** `INTEGER` 0/1 con `CHECK`.
- **Dinero/cantidades:** `REAL` (la API usa `round8`). El step de cantidad se guarda como **texto
  decimal** (`symbols.qty_step`) y el redondeo se hace con aritmética decimal en la app.
- **JSON:** columnas `*_json` como `TEXT`; se validan al escribir, no en la DB.
- **`STRICT`:** obliga a tipos correctos y evita coerciones silenciosas.
- **Sin secretos:** nunca tokens, headers ni rutas sensibles.

---

## 3. Modelo relacional

```
strategy_configs ──┬─< runs ──< decisions ──< orders ──< fills
symbols            │              │             │
                   │              └────< trades ─┘
                   ├─< sim_runs ──< experiments
                   └─< strategy_confidence

candles_cache ──> replay ──> sim_runs
external_sources ──< external_signals ──> (señales copiadas → decisions)

runs ──< heartbeat / reconciliations / risk_events / alerts
kill_switch · daily_anchors · daily_stats · paper_gate · kv_state · tick_health
```

Relaciones clave:

- `decisions.order_id` ↔ `orders.id` (orden de entrada; las OCO hijas también apuntan a la decisión).
- `orders.parent_id` → orden de entrada; `orders.oco_group` agrupa SL/TP.
- `fills.order_id` → `orders.id`; `fills.trade_id` → `trades.id`.
- `trades.decision_id` → decisión de entrada; `trades.strategy_config_id` → versión que la produjo;
  `trades.sim_run_id` → corrida de simulación (NULL en paper).
- `decisions.strategy_config_id` → versión de la señal; `decisions.run_id` → proceso que la evaluó.
- `external_signals.source_id` → `external_sources.id`; una señal copiada entra como `decisions`
  con `inputs_json` que nombra la fuente.

---

## 4. Diccionario de tablas

| Tabla | Propósito | Crecimiento |
|---|---|---|
| `kv_state` | Estado propio: modo, `paper_ok`, kill switch, umbrales del gate | fijo |
| `symbols` | Universo con moneda y step de cantidad | manual |
| `strategy_configs` | Versiones inmutables de parámetros (`hash` único); `status` incluye `engineering` para pruebas de ingeniería excluidas de confianza | por cambio |
| `runs` | Una fila por arranque: modo, config, contrato, commit | por corrida |
| `decisions` | Señal + validación + resultado + motivo de rechazo | por señal |
| `orders` | Espejo de LinkCharts (entrada, SL, TP, salidas) | por orden |
| `fills` | Ejecuciones reales, **append-only** | por fill |
| `trades` | Rondas cerradas: PnL neto, R múltiplo, MAE/MFE, régimen y fuente | por trade |
| `dedupe_keys` | Idempotencia: reserva → enviado → confirmado | por envío |
| `account_snapshots` | Equity, DD, PF, WR, exposición por moneda | periódico |
| `position_snapshots` | Posiciones abiertas y su nocional | periódico |
| `ticks` | Precio/high/low enviados, **append-only** | por tick (retención) |
| `tick_health` | Último tick/quote y staleness por símbolo | fijo |
| `heartbeat` | Latido del loop: `loop_ms`, `feed_stale` | cada minuto |
| `reconciliations` | Arranque/reintento: `ok`, `mismatches` | por evento |
| `risk_events` | Límites, feed, contrato, rechazos y **alerta de drawdown** (C4: 5 %) | por evento |
| `alerts` | Entrega de alertas (log/webhook) y errores | por alerta |
| `kill_switch` | Activaciones y resets auditados (C4: kill switch al 10 %) | por evento |
| `daily_anchors` | Equity de apertura y pico por día/moneda | por día |
| `daily_stats` | Rollup diario que alimenta el gate | por día |
| `paper_gate` | Evaluaciones del gate con motivos | por evaluación |
| `experiments` | Comparación de variantes (backtest/paper/walk-forward) | manual |
| `candles_cache` | Velas históricas para replay repetible (v2) | por descarga |
| `sim_runs` | Una fila por simulación: rango, semilla, latencia, hash (v2) | por corrida |
| `external_sources` | Fuentes externas y su tipo de acceso (v2) | manual |
| `external_signals` | Operaciones importadas, con `timing` y `row_hash` (v2) | por importación |
| `strategy_confidence` | Confianza por versión/fuente y fecha de cálculo (v2); bootstrap por bloques diarios | por evaluación |

### Columnas críticas

**`decisions`** — `action` (`open_long|open_short|close|hold`), `side` (NULL en `close`/`hold`),
`decided_at`, `motivo`, `inputs_json`, `risk_percent`, `entry_price`, `atr`, `stop_price`,
`tp_price`, `qty_sized`, `qty_final`, `status`, `reject_code`, `reject_reason`, `order_id`,
`dedupe_key`. En v1 `side` era obligatorio y no existían `hold`/`shadow`; la v2 los agrega con
rebuild. Los `reject_code` previstos: `MAX_POSITIONS`, `MAX_EXPOSURE`, `MAX_NOTIONAL`, `MIN_STOP`,
`KILL_SWITCH`, `STALE_TICK`, `MARKET_CLOSED`, `LIMIT_FORBIDDEN`, `NO_FLIP`, `ALLOW_SHORT`,
`CONTRACT`, `DUPLICATE`, `INSUFFICIENT_BALANCE`, `RISK_TOO_SMALL`, `ATR_UNAVAILABLE`.

**`orders`** — `role` (`entry|exit|sl|tp|flatten|manual`), `type`, `status`, `fill_price`,
`commission`, `slippage_pct`, `oco_group`, `parent_id`, `raw_json`. Restricción:
`CHECK (role <> 'entry' OR type = 'market')` materializa la regla "solo market".

**`fills`** — `price`, `commission`, `slippage_pct`, `realized`, `balance_after`, `kind`
(`entry|exit`), `trade_id`. Es la **verdad del PnL**: el TP puede llenarse mejor que el límite.

**`trades`** — `direction`, `qty`, `entry_price`, `exit_price`, `pnl_net`, `exit_reason`,
`r_multiple`, `risk_amount`; en v2 suma `source` (`own_paper|backtest|external:<nombre>`),
`strategy_config_id`, `sim_run_id`, `mae`, `mfe`, `regime_json`. `exit_reason` incluye
`kill_switch`, `stale_flatten` y `reconcile`.

**`daily_stats`** — `gross_profit`/`gross_loss` permiten recalcular `profit_factor` sin ambigüedad;
`daily_loss_pct` se mide contra `start_equity` del día. En v2 suma `duplicate_orders` y
`positions_without_oco` (criterios de la adenda §7.9).

### Migración v2 propuesta (F7b + F10)

> **Timing de la captura:** las columnas `mae`, `mfe`, `r_multiple`, `regime_json` y
> `strategy_config_id` se llenan **desde el primer trade** (tareas F5b y F6b del plan), no
> desde F10. F10 solo las analiza. Si algún trade quedara sin MAE/MFE, F10 lo reconstruye desde
> `ticks` (append-only, retenidas 90 días) y marca `reconstructed = 1`; si los ticks ya no
> están, el trade cuenta para PnL pero **no** para las métricas de calidad.

`db/migrations/0002_f7b_f10.sql` — **no aplicada**; validada en una copia descartable con
**18/18 verificaciones** (integridad, FK, conservación de filas, `hold`/`shadow`, `source`,
multiplicador ≤ 1, `row_hash` único, vistas).

| Objeto | Cambio |
|---|---|
| `strategy_configs` | + `name`, `code_hash`, `status` (`active`/`engineering`/`shadow`/`retired`; `engineering` excluye de confianza) |
| `runs` | `strategy_id` → `strategy_config_id` (rename) |
| `trades` | + `source`, `strategy_config_id`, `sim_run_id`, `mae`, `mfe`, `regime_json` |
| `decisions` | **Rebuild**: + `action`, `risk_percent`; `side` nullable; `status` acepta `hold` y `shadow`; se copian todas las filas con su `id` |
| `sim_runs` | Nueva: corrida de simulación con `seed`, `latency_bars`, `db_path`, `result_hash` |
| `candles_cache` | Nueva: OHLCV por `symbol`/`interval`/`time` |
| `external_sources` | Nueva: fuente, procedencia, `access_type` |
| `external_signals` | Nueva: operación importada con `timing` y `row_hash` único |
| `strategy_confidence` | Nueva: `n`, intervalos, PF, DD, `state`, `risk_multiplier` |
| `experiments` | + `sim_run_id` |
| `daily_stats`, `paper_gate` | + `duplicate_orders`, `positions_without_oco` |
| `kv_state` | Umbrales de confianza y deterioro (valores de partida) |

Por qué el rebuild: SQLite no permite alterar un `CHECK` ni quitar el `NOT NULL` de `side`; aceptar
`hold` y `shadow` exige recrear `decisions`. El runner debe abrir con `foreign_keys = OFF`, ejecutar
`BEGIN IMMEDIATE`, copiar, renombrar, recrear índices y vistas, y cerrar con `foreign_key_check`.
El backup previo es obligatorio; no hay migración inversa.

---

## 5. Vistas

| Vista | Devuelve |
|---|---|
| `v_open_orders` | Órdenes `open` (OCO y salidas pendientes) |
| `v_trade_audit` | Trade + motivo/acción de la decisión + fuente + MAE/MFE + timestamps UTC |
| `v_daily_pnl` | PnL y comisiones por día/moneda desde `trades` |
| `v_decision_funnel` | Conteo de decisiones por día, **acción** y estado |
| `v_latest_account` | Último snapshot por moneda |
| `v_latest_gate` | Última evaluación del gate |
| `v_gate_inputs` | Agregados para el gate (días, trades, WR, PF, DD, peor día) |
| `v_unresolved_risk` | Eventos de riesgo abiertos (warning/critical) |

Consultas típicas:

```sql
-- Embudo de decisiones de hoy (v2 incluye action)
SELECT action, status, n FROM v_decision_funnel WHERE day = date('now');

-- ¿Por qué se rechazó?
SELECT symbol, reject_code, COUNT(*) n
FROM decisions WHERE status = 'rejected' GROUP BY symbol, reject_code ORDER BY n DESC;

-- PnL y comisiones por día
SELECT * FROM v_daily_pnl ORDER BY day DESC LIMIT 14;

-- Insumos del gate
SELECT * FROM v_gate_inputs;

-- Exposición abierta (último snapshot por símbolo)
SELECT symbol, qty, avg_raw, notional, ccy
FROM position_snapshots p
WHERE taken_at = (SELECT MAX(taken_at) FROM position_snapshots q WHERE q.symbol = p.symbol);

-- Ticks por minuto (auditoría de feed)
SELECT strftime('%Y-%m-%d %H:%M', ts_ms/1000, 'unixepoch') minute, COUNT(*) n,
       MIN(price) lo, MAX(price) hi
FROM ticks WHERE symbol = 'BTC-USD' GROUP BY minute ORDER BY minute DESC LIMIT 10;

-- v2 · confianza más reciente por versión y fuente (nunca mezcladas)
SELECT strategy_config_id, source, n, expectancy_r, exp_lo, exp_hi, state, risk_multiplier
FROM strategy_confidence c
WHERE evaluated_at = (
  SELECT MAX(evaluated_at) FROM strategy_confidence d
  WHERE d.strategy_config_id = c.strategy_config_id AND d.source = c.source
);

-- v2 · qué tan lejos está el simulador del servidor
SELECT uid, result_hash, status, json_extract(metrics_json, '$.parity') AS paridad
FROM sim_runs ORDER BY created_at DESC LIMIT 5;
```

---

## 6. Invariantes activas

1. `fills` y `ticks` son **append-only** (triggers `RAISE(ABORT)`).
2. Toda entrada (`orders.role = 'entry'`) debe ser `type = 'market'`.
3. `decisions.status`, `orders.status`, `trades.exit_reason` y `orders.role` tienen conjuntos
   cerrados (`CHECK`).
4. Las FK están forzadas en cada conexión (`PRAGMA foreign_keys = ON`).
5. `dedupe_keys.key` es única: una clave, una orden.
6. `strategy_configs.hash` es único: misma config, misma fila.
7. `paper_gate` es único por `(evaluated_at, currency)`.
8. Las cantidades y precios de `fills`/`trades` son positivos.
9. v2 · `decisions.action` y `side` son coherentes entre sí; `status='hold'` solo con
   `action='hold'` y `status='shadow'` solo con acciones de apertura/cierre.
10. v2 · `strategy_confidence.risk_multiplier` está en `[0, 1]` y `state` pertenece al conjunto.
11. v2 · `trades.source` es `own_paper`, `backtest` o `external:<nombre>`; ninguna métrica mezcla
    fuentes distintas.
12. v2 · `external_signals.row_hash` es único y `timing='published'` exige `published_at`.
13. v2 · `candles_cache` cumple `high ≥ max(open, close)` y `low ≤ min(open, close)`, y
    `sim_runs.end_time > start_time`.
14. v2 · `strategy_configs.status='engineering'` excluye la versión de las métricas de confianza
    de F10; sus trades no entran en `strategy_confidence`.

---

## 7. Flujo de escritura de un ciclo

```
señal
  └─ INSERT decisions (status='accepted', qty_sized, entry, stop, tp, motivo)
       └─ RiskGuard rechaza ⇒ UPDATE decisions(status='rejected', reject_code, reject_reason)
       └─ acepta ⇒ INSERT dedupe_keys (reserved)
            └─ POST /api/trading/order
                 ├─ OK ⇒ UPDATE decisions(order_id, qty_final, status='sent')
                 │        INSERT orders (entry + oco hijas, fill_price, commission)
                 │        INSERT fills (kind='entry')
                 │        UPDATE dedupe_keys (confirmed)
                 └─ timeout/red ⇒ GET /api/trading/state
                      ├─ coincide en orders/fills ⇒ confirmed (no reenviar)
                      └─ no coincide ⇒ abandoned + risk_events

tick → fill de salida
  └─ INSERT fills (kind='exit', realized, balance_after)
       └─ UNA función closeTrade(): INSERT trades + UPDATE fills.trade_id + upsert daily_stats
          + r_multiple, mae, mfe, regime_json, strategy_config_id (v2 · capturado en F5b/F6b)

señal hold o rechazada
  └─ INSERT decisions (action, status='hold'|'rejected', reject_code, inputs_json)

señal en sombra (dry-run o versión nueva)
  └─ INSERT decisions (status='shadow'); se valida, NO se envía; nunca entra en métricas activas

simulación (F7b)
  └─ candles_cache → ReplayFeed → misma Signal → risk_gate → SimBroker
       └─ DB de campaña + resumen en sim_runs + experiments (result_hash)

confianza (F10)
  └─ trades propios por versión/fuente → strategy_confidence (n, intervalos, estado)
       └─ multiplicador ≤ 1 → RiskGuard; alerta de deterioro → alerts + risk_events

niveles de drawdown (C4)
  └─ 5 %  → risk_events (kind='drawdown_alert') + reducción de riesgo, sin cortar la muestra
       └─ 10 % → kill_switch (halt) + flatten de posiciones + reset manual
```

Regla: **una sola** función cierra un trade y actualiza `daily_stats`; nadie más escribe esas filas.

---

## 8. Retención y mantenimiento

| Dato | Retención sugerida | Motivo |
|---|---|---|
| `ticks` | 90 días | Auditoría de feed; crece más rápido |
| `account_snapshots` / `position_snapshots` | 1 año | Curvas de equity y exposición |
| `decisions`, `orders`, `fills`, `trades` | permanente | Evidencia del gate y de auditoría |
| `heartbeat` | 90 días | Diagnóstico de caídas |
| `alerts` entregadas | 1 año | Trazabilidad de incidentes |
| `candles_cache` | permanente | Es la base de replays repetibles |
| `external_signals` | permanente | Evidencia de lo copiado |
| `strategy_confidence` | permanente | Histórico de estados y multiplicadores |
| `sim_runs` | permanente (resumen) | Hash y métricas de cada variante |
| `data/sims/*.db` | 90 días tras el resumen | Ocupan espacio; el `result_hash` queda |

Job `db:prune` (F9):

```sql
DELETE FROM ticks           WHERE ts_ms < (strftime('%s','now') - 90*86400) * 1000;
DELETE FROM heartbeat       WHERE ts    <  strftime('%s','now') - 90*86400;
DELETE FROM account_snapshots WHERE taken_at < strftime('%s','now') - 365*86400;
DELETE FROM position_snapshots WHERE taken_at < strftime('%s','now') - 365*86400;
```

Backup consistente (no copiar el `.db` en caliente):

```bash
npm run db:backup                     # VACUUM INTO data/backup-<timestamp>.db
# restaurar: detener el bot, mover el backup a data/bot_training.db, npm run db:check
```

Permisos recomendados: `chmod 600 data/bot_training.db .env`.

---

## 9. Migraciones

- La versión vive en `PRAGMA user_version` (v1 aplicada; **v2 propuesta**).
- **v1** (`db/schema.sql`): 22 tablas, 8 vistas, triggers. Aplicada.
- **v2** (`db/migrations/0002_f7b_f10.sql`): coordinada para F7b y F10. Agrega 5 tablas, columnas
  en `trades`, `decisions` (rebuild), `strategy_configs`, `experiments`, `daily_stats`, `paper_gate`
  y umbrales en `kv_state`. `PRAGMA user_version = 2`.
- **Runner previsto (F1):** `db/migrate.mjs` con `foreign_keys = OFF` antes de la sesión,
  `BEGIN IMMEDIATE`, ejecución del archivo, `COMMIT`, luego `PRAGMA foreign_keys = ON` y
  `PRAGMA foreign_key_check`. Actualiza `SCHEMA_VERSION` en `db.mjs`. Hoy `db.mjs` solo conoce la
  v1 y falla con mensaje claro si encuentra una base más nueva.
- **Rebuild de `decisions`:** SQLite no permite cambiar un `CHECK` ni quitar `NOT NULL`; la
  migración copia todas las filas con su `id`, recrea índices y las vistas `v_trade_audit` y
  `v_decision_funnel`. No hay rollback: se restaura el backup.
- **Validación hecha:** copia descartable de una base v1 con datos → migración aplicada →
  18/18 verificaciones (integridad, FK, filas conservadas, `hold`/`shadow`, `source`, multiplicador,
  `row_hash`, vistas). La base real sigue en v1.
- Política: cambios aditivos suben la versión; los destructivos exigen backup, test de migración y
  ventana sin bot. Nunca renombrar columnas usadas por vistas sin recrearlas en la misma migración.

---

## 10. Concurrencia, seguridad y portabilidad

- **Un escritor:** el proceso del bot. El CLI abre en modo lectura salvo `--write` explícito.
- **WAL + `busy_timeout`:** permite leer mientras se escribe; no usar la DB desde dos bots.
- **Sin secretos** en la DB; si se guarda un token, va en `.env` con permisos `600`.
- **Portabilidad:** el archivo se abre con `python3 -c "import sqlite3..."`, `sqlite3` CLI,
  DB Browser for SQLite o DBeaver. No hay extensiones ni funciones propietarias.
- **Plan B de motor:** `better-sqlite3` expone una API síncrona equivalente; migrar es cambiar
  `db.mjs`, no el esquema.

---

## 11. Relación con el prompt

| Requisito del prompt | Dónde vive |
|---|---|
| Log de decisiones con motivo y resultado (§2) | `decisions` (+ `export:decisions` a JSONL) |
| Límites y kill switch (§3) | `kill_switch`, `risk_events`, `decisions.reject_code` |
| Reset diario persistido (§3) | `daily_anchors`, `daily_stats` |
| Tick fresco y watchdog (§4) | `tick_health`, `heartbeat`, `ticks` |
| Reconciliación al reiniciar (§4) | `reconciliations`, `position_snapshots` |
| Idempotencia (§5) | `dedupe_keys`, `fills`, `orders` |
| Solo market (§7) | `CHECK` en `orders` + `decisions.reject_code` |
| Gate paper y métricas (§9) | `daily_stats`, `paper_gate`, `account_snapshots` |
| Contrato versionado (§10) | `runs.contract_version`, `kv_state` |
| Trazabilidad de fills/OCO (§A.4) | `orders.oco_group`, `orders.parent_id`, `fills` |
| Señal tipada, `hold`, `shadow` (adenda §9/F10) | `decisions.action`, `decisions.status` |
| Journal por versión (adenda §16) | `strategy_configs`, `trades.strategy_config_id`, `decisions` |
| Fuentes externas separadas (adenda §17) | `external_sources`, `external_signals`, `trades.source` |
| Confianza y deterioro (adenda §18–§19) | `strategy_confidence`, `alerts`, `risk_events` |
| Simulación y replay (F7b) | `candles_cache`, `sim_runs`, `experiments.sim_run_id` |
| Copy trading (F7b) | `external_*`, `decisions` con la fuente en `inputs_json` |
