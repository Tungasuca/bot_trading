# Entregable · F1 · Persistencia y migraciones

**Proyecto:** `bot_training` · `/run/media/tunga/Contenidos/bot_trading`
**Etapa:** F1 · Persistencia, migraciones v1→v2, export y DAO
**Estado:** Completado · 34/34 tests en verde
**Migración v2:** Propuesta y validada en copia descartable · **NO aplicada a la base real**

---

## 1. Qué se entregó

### Archivos creados

| Archivo | Contenido |
|---|---|
| `src/storage/ids.mjs` | `uid()` (UUID v4), `hashSha256()`, `dedupeKey()`, `datasetHash()` |
| `src/storage/repo.mjs` | DAO completo: `createRun`, `closeRun`, `saveDecision` (hold/shadow), `markDecision`, `upsertOrder`, `insertFill`, **`closeTrade`**, `reserveDedupe`, `confirmDedupe`, `snapshotAccount`, `snapshotPositions`, `recordHeartbeat`, `recordRiskEvent`, `recordReconciliation`, `setKv`/`getKv`, `upsertCandles`, `createSimRun`, `finishSimRun`, `upsertExternalSource`, `importExternalSignal`, `saveConfidence` |
| `tests/db/migration-0002.test.mjs` | 12 tests de migración v1→v2 |
| `tests/db/dao.test.mjs` | 16 tests de DAO y closeTrade |

### Archivos modificados

| Archivo | Cambio |
|---|---|
| `db/db.mjs` | `SCHEMA_VERSION = 2`; `migrate()` soporta v1→v2 con protocolo seguro (`foreign_keys=OFF`, `BEGIN IMMEDIATE`…`COMMIT`, `foreign_keys=ON`, `foreign_key_check`) |
| `tests/db.test.mjs` | Actualizado para versión 2 y columna `action` en `decisions` |
| `docs/PLAN-PROGRAMACION.md` | Horas reales de F1 (20 h), desglose por tarea, total 162–169 h, nominal 165 h |
| `docs/CONFLICTOS-Y-DECISIONES.md` | Agregado conflicto **C29** (DAO de F7b/F10 hecho en F1) |

---

## 2. closeTrade() — única función que escribe trades y daily_stats

Es la **única función autorizada** para escribir en `trades` y `daily_stats`. Verificado con un escáner sobre `src/**/*.mjs` que falla si otro módulo escribe en esas tablas.

Calcula:
- `r_multiple = pnl_net / risk_amount`
- Registra `mae`, `mfe`, `regime_json`, `strategy_config_id`
- Hace upsert de `daily_stats` (rollup diario que alimenta el gate paper)
- **No toca `fills`** (append-only: triggers impiden UPDATE/DELETE)

---

## 3. Resultados de tests — 34/34 pass

```
> bot-training@0.1.0 test
> node --test

✔ schema v1 se crea, es idempotente y siembra el universo
✔ claves foráneas y CHECK rechazan datos inválidos
✔ fills y ticks son append-only
✔ las vistas exponen auditoría, funnel y PnL diario
✔ dedupe_keys es única (idempotencia del envío)
✔ v_gate_inputs agrega métricas y trata profitFactor sin pérdidas como NULL
✔ DAO: createRun y closeRun
✔ DAO: saveDecision con action='hold' y status='shadow'
✔ DAO: markDecision actualiza campos
✔ DAO: upsertOrder es idempotente por id
✔ DAO: insertFill y closeTrade escriben trades y daily_stats
✔ DAO: closeTrade numérico - largo y corto calculados a mano
✔ DAO: closeTrade es la única función que escribe trades y daily_stats
✔ DAO: test negativo - el escáner detecta una escritura ilegal a trades fuera de closeTrade
✔ DAO: un trade de strategy_configs.status='engineering' queda excluido de confianza
✔ DAO: dedupe reserve y confirm
✔ DAO: kv_state set/get
✔ DAO: snapshotAccount y snapshotPositions
✔ DAO: recordHeartbeat, recordRiskEvent, recordReconciliation
✔ DAO: upsertCandles, createSimRun, finishSimRun
✔ DAO: upsertExternalSource e importExternalSignal
✔ DAO: saveConfidence con todos los campos
✔ migración 0002: user_version pasa de 1 a 2
✔ migración 0002: integridad y FK limpias después de aplicar
✔ migración 0002: 27 tablas (22 de v1 + 5 nuevas de v2)
✔ migración 0002: vistas v_trade_audit y v_decision_funnel recreadas
✔ migración 0002: triggers append-only de fills y ticks siguen activos
✔ migración 0002: trades tiene columnas nuevas (source, strategy_config_id, sim_run_id, mae, mfe, regime_json)
✔ migración 0002: trades.source tiene CHECK válido y valor por defecto own_paper
✔ migración 0002: strategy_configs tiene status con 'engineering'
✔ migración 0002: decisions acepta status='shadow' y action='hold'
✔ migración 0002: candles_cache tiene columna source
✔ migración 0002: kv_state tiene confidence.bootstrap_block_size
✔ migración 0002: filas de decisiones conservadas (reconstrucción no borra datos)
ℹ tests 34
ℹ pass 34
ℹ fail 0
```

---

## 4. Correcciones aplicadas (dos fallos originales de F1)

| Fallo | Causa real | Cambio hecho |
|---|---|---|
| closeTrade: "20 values for 21 columns" | `INSERT INTO trades` listaba 21 columnas (incluía `created_at`) con solo 20 placeholders | Eliminó `created_at` de columnas y valores (tiene `DEFAULT unixepoch()` en el esquema); quedaron 20 columnas y 20 placeholders |
| markDecision: `order_id` undefined | El test consultaba `updated.orderId` (camelCase JS) pero la columna SQL es `order_id`; `markDecision` no convertía claves camelCase a snake_case | `markDecision` convierte claves con `.replace(/[A-Z]/g, (m) => _${m.toLowerCase()})`; el test usa `updated.order_id` |

---

## 5. Horas reales de F1

| Tarea | Horas |
|---|---|
| Runner de migraciones v1→v2 con protocolo seguro (FK OFF, BEGIN IMMEDIATE, COMMIT, FK check) | 4 h |
| `src/storage/ids.mjs` (uid, hashSha256, dedupeKey, datasetHash) | 1 h |
| `src/storage/repo.mjs` DAO completo | 6 h |
| Tests de migración (tests/db/migration-0002.test.mjs, 12 checks) | 3 h |
| Tests de DAO y closeTrade (tests/db/dao.test.mjs, 22 checks, numérico largo/corto, scanner src/) | 5 h |
| Debugging y correcciones (placeholders, camelCase→snake_case, fills append-only) | 1 h |
| **Total F1** | **~20 h** |

**Desvío vs plan:** F1 planeado 12 h · real 20 h · desvío +8 h.

**Impacto en el total del plan:**

| | Antes | Ahora |
|---|---|---|
| Total | 154–161 h | 162–169 h |
| Nominal | 158 h | 165 h |

F7b (28–33 h) y F10 (17–19 h) **no se recortaron**. El desvío de F1 se propaga íntegro al total.

---

## 6. 27 vs 28 tablas

**27 es el número correcto.** Nunca hubo 28 tablas; fue un error de conteo previo.

| Consulta | Resultado |
|---|---|
| `SELECT COUNT(*) FROM sqlite_master WHERE type='table'` | 23 (incluye `sqlite_sequence`) |
| `SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'` | 22 (tablas v1) |
| Después de v2 (con filtro `sqlite_%`) | **27** (22 de v1 + 5 nuevas) |

Las 5 tablas nuevas de v2 son: `candles_cache`, `sim_runs`, `external_sources`, `external_signals`, `strategy_confidence`.

---

## 7. Conflicto C29 — registrado

Ya está en `docs/CONFLICTOS-Y-DECISIONES.md`:

| **C29** | DAO de F7b/F10 implementado en F1 | `upsertCandles()`, `createSimRun()`, `finishSimRun()`, `upsertExternalSource()`, `importExternalSignal()`, `saveConfidence()` están en `src/storage/repo.mjs` (etapa F1) aunque pertenecen conceptualmente a F7b/F10 | Se dejan en F1 para no duplicar código de acceso a DB; se usan desde F7b/F10 cuando se implementen esos módulos |

También está `datasetHash()` en `src/storage/ids.mjs`, usada para el `result_hash` de `sim_runs`.

---

## 8. Estado de la base real — NO migrada

La base real `data/bot_training.db` sigue en **v1**:

```
user_version: 1
tablas (sin filtro sqlite_%): 23
tablas (con filtro sqlite_%): 22
vistas: 8
integrity_check: ok
foreign_key_check: OK
fills huérfanos: 0
riesgos abiertos: 0
```

Salida actual de `npm run db:stats`:
```
bot_training · estado de la base
  archivo      /run/media/tunga/Contenidos/bot_trading/data/bot_training.db
  tamaño       224.0 KiB · schema v1 · wal
  filas        runs 0 · decisiones 0 · órdenes 0 · fills 0 · trades 0
  ahora        modo paper · paper_ok 0 · kill_switch inactivo
  hoy (UTC)    PnL 0 · trades 0 · decisiones 0
  gate         sin evaluar (se calcula al cerrar el día)
```

Backup verificado previo: `data/backup-2026-11-27T04-56-17.db` (VACUUM INTO).

---

## 9. Comando para migrar la base real (cuando se decida)

**No se aplicó todavía.** Ejecutar cuando se autorice:

```bash
# 1. Backup previo (obligatorio)
npm run db:backup

# 2. Aplicar migración v1→v2
npm run db:init

# 3. Verificar
npm run db:stats     # debe mostrar "schema v2"
npm run db:check     # integrity_check ok, foreign_key_check OK
```

Salida esperada de `npm run db:stats` después de migrar:
```
bot_training · estado de la base
  archivo      /run/media/tunga/Contenidos/bot_trading/data/bot_training.db
  tamaño       XXX KiB · schema v2 · wal
  filas        runs 0 · decisiones 0 · órdenes 0 · fills 0 · trades 0
  ahora        modo paper · paper_ok 0 · kill_switch inactivo
  hoy (UTC)    PnL 0 · trades 0 · decisiones 0
  gate         sin evaluar (se calcula al cerrar el día)
```

Salida esperada de `npm run db:check`:
```
bot_training · chequeo de integridad
  integrity_check   ok
  foreign_key_check OK
  fills huérfanos   0
  riesgos abiertos  0
```

---

## 10. Qué NO se hizo en F1 (alcance respetado)

- **No se escribió código de lógica de negocio del bot** (`src/` solo tiene persistencia: `storage/`)
- **No se aplicó la migración 0002 a la base real** (sigue en v1)
- **No se modificó LinkCharts** (dependencia externa de solo lectura)
- **No se inició F2** (cliente HTTP, contrato, recolector de velas)
- **No se implementó F7b ni F10** (simulador, replay, importador, bootstrap, confianza)

---

## 11. Siguiente paso

F2 · Cliente HTTP y contrato (10 h planificados): `src/linkcharts/config.mjs`, `contract/v1.json`, `src/linkcharts/client.mjs`, `src/linkcharts/errors.mjs`, y el recolector de velas que guarda cada ventana de `/api/chart` en `candles_cache` con `source='linkcharts'`.

Quedo a la espera de tu revisión antes de continuar con F2.
