# Trazabilidad — requisito → artefacto → etapa

Contrato: `PROMPT-AGENTE-BOT.md` v1 + adendas [`ADENDA-PROMPT-A-B-C.md`](./ADENDA-PROMPT-A-B-C.md),
[`F7b-SIMULADOR-COPY-TRADING.md`](./F7b-SIMULADOR-COPY-TRADING.md),
[`F10-MEMORIA-CONFIANZA.md`](./F10-MEMORIA-CONFIANZA.md).

**Estado a 2026-11-26:** F0 completada · esquema **v1 aplicado** · migración **v2 propuesta y
validada en copia descartable (18/18), no aplicada** · resto planificado con artefacto asignado.

---

## 1. Prompt original (§0–§11)

| § | Requisito | Artefacto | Etapa | Estado |
|---|---|---|---|---|
| 0 | Verificación previa 17/17 | instancia descartable + `api-check` | F0 | ✅ verificado |
| 1 | Cliente HTTP: timeout, errores tipados, backoff selectivo, sin secretos, un método por endpoint, `X-LinkCharts-Contract`, `assertContract()` | `src/linkcharts/{config,client,errors}.mjs` | F2 | planificado |
| 2 | Separación señal → validación → ejecución; log de decisiones | `src/strategy/*`, `src/execution/executor.mjs`, `decisions` | F3/F5 | esquema ✅ / código planificado |
| 3 | 8 límites, tope de nocional, kill switch, no-flip, ancla diaria | `src/risk/guard.mjs`, `daily_anchors`, `kill_switch` | F4 | esquema ✅ / código planificado |
| 4 | Watchdog, `high`/`low`, reconciliación al reiniciar | `ticker.mjs`, `tick_health`, `heartbeat`, `reconciliations` | F6 | esquema ✅ |
| 5 | Dedupe local + relectura tras timeout; test de no duplicación | `dedupe_keys`, `executor.mjs`, test de integración | F5/F7 | tabla ✅ |
| 6 | Sizing con fees/slippage, redondeo, moneda, `marketOpen` | `src/risk/sizing.mjs`, `symbols.qty_step` | F4 | planificado |
| 7 | Solo `market`; `limit` rechazado con test | `CHECK` + `LIMIT_FORBIDDEN` | F4/F5 | restricción ✅ |
| 8 | Unitarios + integración descartable + `npm test` | `tests/unit`, `tests/integration` | F7 | infra DB ✅ |
| 9 | 14 días / 30 trades, umbrales, reporte, `PAPER_OK` | `daily_stats`, `paper_gate`, `src/monitoring/gate.mjs` | F8 | tablas ✅ |
| 10 | Contrato versionado + fail-fast | `contract/v1.json`, `assertContract()`, `runs.contract_version` | F2 | kv seed ✅ |
| 11 | Estructura `src/` | `src/README.md` | F1–F3 | mapa ✅ |

---

## 2. Adenda A — criterios ampliados (§7.1–§7.9)

| § | Requisito | Artefacto | Etapa | Estado |
|---|---|---|---|---|
| 7.1 | Integración end-to-end (config, estado, métricas, orden+OCO, tick→fill, cierre) | suite F7 + `api-check` | F7 | planificado |
| 7.2 | Contrato en archivo versionado; porcentaje `0.1` = 0,1 % | `contract/v1.json`, test de porcentajes | F2/F7 | planificado |
| 7.3 | Estrategia produce `Signal`, no importa HTTP; **toda** decisión, incluida no operar | `src/strategy/types.mjs`, `decisions.status='hold'` | F3 | migración v2 propuesta |
| 7.4 | Límites: 3 posiciones, exposición 30 %, nocional 10 %, pérdida diaria 3 %, DD 10 % (el proyecto adopta 5 %, C4), short off | `kv_state`/`.env`, `RiskGuard` | F4 | planificado |
| 7.5 | Heartbeat, tick > 3× `TICK_MS` bloquea, `high`/`low`, reconciliación, posición sin OCO alerta | `tick_health`, `heartbeat`, `reconciliations` | F6 | esquema ✅ |
| 7.6 | 400 no se reintenta, 404/422 salta símbolo, timeout sin duplicar, verificación antes de 200 fills, bloqueo por símbolo | `executor.mjs`, `dedupe_keys`, `locks` | F5 | planificado |
| 7.7 | Solo market; tamaño con **entrada+salida**; redondeo por símbolo; recorte por saldo; `marketOpen`; moneda | `sizing.mjs`, `symbols` | F4 | planificado |
| 7.8 | Unitarios, mock de errores, integración descartable, `--dry-run`, backtest/replay | `tests/*`, `src/sim/*` | F7/F7b | planificado |
| 7.9 | 30 días/50 trades (o lo último), umbrales, informe semanal, advertencia de paper | `paper_gate`, `report.mjs`, `strategy_confidence` | F8/F10 | propuesto |

> 7.9 se satisface con **dos gates**: `PAPER_OK` (14 días/30 trades, ingeniería) y `RESPALDADO`
> (30/100, evidencia). Ver conflicto C11 del plan.

---

## 3. Adenda B — capa de decisión (§8–§14)

| § | Requisito | Artefacto | Etapa | Estado |
|---|---|---|---|---|
| 8 | Capa que decide si/qué/cómo, separada de ejecución | `strategy/` + `orchestrator` | F3/F6 | planificado |
| 9 | `Signal` tipada; `hold` válido y registrado; `evaluate()` pura | `src/strategy/types.mjs`, `decisions.action` | F3 | migración v2 |
| 10 | Estrategia marcador: SMA50, ruptura 20, ATR 2, RR 2, salida por SMA, 1 eval/barra | `src/strategy/default.mjs` | F3 | planificado |
| 11 | `risk_gate` con 8 rechazos, sizing y recorte | `src/risk/guard.mjs` | F4 | planificado |
| 12 | Orquestación: arranque, tick, decisión por barra, kill switch, `SIGINT` | `src/orchestrator.mjs` | F6 | planificado |
| 13 | Configuración por entorno | `.env.example`, `src/config.mjs` | F2/F6 | `.env` ✅ |
| 14 | Estructura `strategy/`, `risk_gate`, `orchestrator`, `contract`, `journal` | `src/README.md` | F1–F3 | mapa ✅ |

---

## 4. Adenda C — memoria y confianza (§15–§21)

| § | Requisito | Artefacto | Etapa | Estado |
|---|---|---|---|---|
| 15 | Aprender es medir; solo se reduce riesgo automáticamente | `strategy_confidence.risk_multiplier` ≤ 1 | F10 | tabla propuesta |
| 16 | Journal append-only: versiones, señales (todas), trades con source, MAE/MFE, régimen; importar `tradeHistory` | `strategy_configs`, `decisions`, `trades.source/mae/mfe/regime_json`, `closeTrade()` | F1/F10 | migración v2 |
| 17 | Datos externos con `source=external:<nombre>`, CSV mínimo, nunca mezclados | `external_sources`, `external_signals`, `trades.source` | F7b/F10 | migración v2 |
| 18 | Confianza por versión: expectativa R (bootstrap), Wilson, PF, DD, baseline, siempre `n`; estados 30/100 | `strategy_confidence`, `confidence.mjs` | F10 | tabla + plan |
| 19 | Deterioro: 5 alertas, multiplicador 0,5/0,5/1,0/0,25, nueva versión en sombra | `alerts`, `risk_events`, `decisions.status='shadow'` | F10 | tablas + plan |
| 20 | Anti-autoengaño: walk-forward, parámetros congelados, contar variantes, no borrar | `splits.mjs`, `experiments`, `kv_state` | F7b/F10 | tablas ✅ |
| 21 | Criterios de aceptación de C | tests de F10 | F10 | planificado |

---

## 5. F7b — simulador, replay y copy trading

| Requisito | Artefacto | Etapa | Estado |
|---|---|---|---|
| Caché de velas repetible | `candles_cache` | F1/F7b | migración v2 |
| Importador de datos históricos (Binance Vision) | `candles_cache` + `FUENTES-DATOS-BACKTEST.md` | **F7b (S1b)** | planificado |
| Recolector de velas de LinkCharts | `candles_cache` (source='linkcharts') | **F1** | planificado |
| Broker simulado con la misma interfaz | `src/sim/broker.mjs` | F7b | planificado |
| Replay con reloj inyectado, regla pesimista, gaps | `src/sim/{feed,clock}.mjs` | F7b | planificado |
| Paridad con LinkCharts en 6 escenarios (< 1e-6) | `tests/sim/parity.test.mjs` | F7b | planificado |
| Prueba de sensibilidad de costos (60m vs 1d, stop 2/3 ATR, TP 2R/3R) | `tests/sim/cost-sensitivity.test.mjs` + reporte | **F7b (S6)** | planificado |
| Runner con DB propia, semilla, `result_hash` | `sim_runs`, `src/sim/runner.mjs` | F7b | migración v2 |
| No look-ahead, determinismo, walk-forward | `tests/sim/*`, `src/sim/splits.mjs` | F7b | planificado |
| Importación CSV sin duplicados y `executed_only` | `external_signals`, `src/copy/import.mjs` | F7b | migración v2 |
| Copy trading sin fuente real (variantes simuladas) | `src/copy/{source,import,model,report}.mjs` | **F7b (C6)** | planificado |
| Copy con costos propios, latencia y modos de tamaño | `src/copy/model.mjs` | F7b | planificado |
| Reporte "reportado vs. copiado" | `src/copy/report.mjs` | F7b | planificado |
| Cada variante probada queda registrada | `experiments.sim_run_id` | F7b | migración v2 |

---

## 6. F10 — memoria, confianza y corrección

| Requisito | Artefacto | Etapa | Estado |
|---|---|---|---|
| `r_multiple` contra fill real; MAE/MFE con ticks | `trades.r_multiple/mae/mfe`, `closeTrade()` | F1/F5b/F6b | columnas propuestas |
| Régimen al entrar (percentil ATR, tendencia) | `trades.regime_json` | F1/F5b | columna propuesta |
| Bootstrap por bloques diarios (trades mismo día = 1 observación) | `strategy_confidence`, `confidence.mjs` | **F10 (M4)** | tabla propuesta |
| Consistencia hacia adelante (paper dentro del rango del backtest) | `confidence.mjs`, `report.mjs` | **F10 (M4)** | tabla propuesta |
| Intervalos (bootstrap con semilla, Wilson) | `strategy_confidence`, `confidence.mjs` | F10 | tabla propuesta |
| Estados y multiplicador ≤ 1 | `strategy_confidence.state/risk_multiplier` | F10 | tabla propuesta |
| `RESPALDADO`: backtest + 60 días paper + 100 trades bootstrap + consistencia | `strategy_confidence`, `kv_state` (`RESPALDADO_MIN_DAYS=60`) | **F10 (M4/M8)** | tabla propuesta |
| Excluir trades de versiones `status='engineering'` | `strategy_configs.status`, `confidence.mjs` | **F10 (M4)** | tabla propuesta |
| Alertas de deterioro con cifras | `alerts`, `reasons_json` | F10 | tablas ✅ |
| Modo sombra sin contaminar métricas | `decisions.status='shadow'`, `strategy_configs.status` | F10 | migración v2 |
| Aprobación manual de versión | `scripts/approve-config` + `risk_events` | F10 | planificado |
| Reporte semanal con n y `PAPER_OK` ≠ `RESPALDADO` | `src/monitoring/report.mjs` | F8/F10 | planificado |

---

## 7. Requisitos de datos → tabla/columna

| Dato exigido | Tabla | Columnas |
|---|---|---|
| Decisión/señal con motivo, action y resultado | `decisions` | `action`, `side`, `motivo`, `inputs_json`, `risk_percent`, `status` |
| Señales de no operar (`hold`) | `decisions` | `action='hold'`, `status='hold'` |
| Señales en sombra | `decisions` | `status='shadow'` |
| Órdenes y OCO | `orders` | `id`, `role`, `status`, `oco_group`, `parent_id`, `sl`, `tp` |
| Fills y comisiones | `fills` | `price`, `commission`, `slippage_pct`, `realized`, `balance_after` |
| Trades por fuente y versión | `trades` | `source`, `strategy_config_id`, `sim_run_id`, `pnl_net`, `r_multiple`, `mae`, `mfe`, `regime_json` |
| Velas para replay | `candles_cache` | `symbol`, `interval`, `time`, OHLCV |
| Corridas de simulación | `sim_runs` | `seed`, `latency_bars`, `db_path`, `result_hash`, `metrics_json` |
| Fuentes externas y sus señales | `external_sources`, `external_signals` | `access_type`, `timing`, `row_hash`, precios y fechas |
| Confianza por versión/fuente | `strategy_confidence` | `n`, `exp_lo/hi`, `wr_lo/hi`, `pf_lo/hi`, `state`, `risk_multiplier` |
| Gate de ingeniería | `paper_gate`, `daily_stats` | `paper_ok`, `duplicate_orders`, `positions_without_oco` |
| Idempotencia | `dedupe_keys` | `key`, `state`, `order_id`, `attempts` |
| Reconciliación y alertas | `reconciliations`, `alerts`, `risk_events` | `phase`, `mismatches`, `severity`, `delivered` |

---

## 8. Brechas y decisiones pendientes

| Tema | Situación | Decisión |
|---|---|---|
| `decisions` v1 → v2 | SQLite no permite ALTER del CHECK ni quitar NOT NULL de `side` | Rebuild en 0002; requiere backup (C2) |
| `strategy_configs` vs `strategy_versions` | Nombres distintos para la misma entidad | Mantener tabla + `name`/`code_hash`/`status` (C3) |
| Umbrales divergentes | Prompt y adendas proponen valores distintos | Defaults conservadores + todo en `kv_state`/`.env` (C4–C9) |
| Simulación con DB propia | F7b pide aislamiento; F10 agrega entre corridas | DB por campaña + resumen en `sim_runs` (C12) |
| Copy trading | Fuente de señales, no ejecución real | Solo paper/simulación (C13) |
| `1,5× drawdown` de F10 | Sin `sim_run` no hay base de comparación | Alerta no se evalúa sin base; estado `EN_OBSERVACION` (C17) |
| Migración v2 | Ya validada en copia descartable | Aplicar recién en F1, con backup y test (C2) |
| `decisions.jsonl` | El prompt sugiere JSONL | DB + `export:decisions` (se mantiene) |
## Requisitos derivados de la revisión del plan

| # | Requisito | Artefacto | Etapa | Estado |
|---|---|---|---|---|
| R22 | Timeframe y universo con cadencia medida (C22) | `UNIVERSE`/`INTERVAL` en `.env`, `candles_cache`, `sim_runs` | F0/F7b | **decisión pendiente (D3)** |
| R23 | Dataset cacheado como definición de la simulación (C23) | `candles_cache` + `result_hash` sobre dataset + config | F7b (S1, S5) | planificado |
| R24 | Captura de `r_multiple`, `regime_json`, `strategy_config_id` desde el primer trade | `closeTrade()` en `src/storage/repo.mjs`, `trades` | **F5b** | planificado |
| R25 | Captura de MAE/MFE desde el feed de ticks | `src/execution/ticker.mjs` → `trades.mae`/`mfe` | **F6b** | planificado |
| R26 | Drawdown en dos niveles: alerta 5 % / kill switch 10 % | `risk_events` (`drawdown_alert`), `kill_switch` | F4 | planificado |
| R27 | Rebuild de `decisions` antes del primer dato real | `db/migrations/0002_f7b_f10.sql` (propuesta, validada 18/18) | F1 | **decisión confirmada (D1)** |
| R28 | Importador de datos históricos (Binance Vision) a `candles_cache` | `FUENTES-DATOS-BACKTEST.md`, `candles_cache.source`, `upsertCandles()` | **F7b (S1b)** | planificado |
| R29 | Recolector de velas de LinkCharts a `candles_cache` | `candles_cache` (source='linkcharts'), `src/storage/repo.mjs` | **F2** | planificado |
| R30 | Bootstrap por bloques diarios en confianza (trades mismo día = 1 observación) | `strategy_confidence`, `confidence.mjs`, `kv_state` | **F10 (M4)** | planificado |
| R31 | Consistencia hacia adelante: expectativa del paper dentro del rango del backtest | `confidence.mjs`, `report.mjs` | **F10 (M4/M8)** | planificado |
| R32 | `RESPALDADO` requiere backtest walk-forward + 60 días paper + 100 trades bootstrap + consistencia | `strategy_confidence`, `paper_gate`, `kv_state` | **F10 (M4/M8)** | planificado |
| R33 | Excluir trades de versiones `status='engineering'` de métricas de confianza | `strategy_configs.status`, `confidence.mjs` | **F10 (M4)** | planificado |
| R34 | Prueba de sensibilidad de costos (60m vs 1d, stop 2/3 ATR, TP 2R/3R) | `tests/sim/cost-sensitivity.test.mjs` | **F7b (S6)** | planificado |
| R35 | Copy trading sin fuente real: validar con variantes simuladas | `src/copy/*.mjs` | **F7b (C6)** | planificado |

