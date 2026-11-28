# Plan de programación — `bot_training` (12 etapas)

**Base:** [`INFORME-FACTIBILIDAD.md`](./INFORME-FACTIBILIDAD.md) · contrato LinkCharts v1
**Adendas incorporadas:** [`ADENDA-PROMPT-A-B-C.md`](./ADENDA-PROMPT-A-B-C.md),
[`F7b-SIMULADOR-COPY-TRADING.md`](./F7b-SIMULADOR-COPY-TRADING.md),
[`F10-MEMORIA-CONFIANZA.md`](./F10-MEMORIA-CONFIANZA.md)
**Duración:** ~158 h de desarrollo (rango 154–161) · ~4 semanas full-time · ventana de paper según C22
**Estado:** F0 ejecutada · esquema v1 aplicado · migración v2 **propuesta, no aplicada**

> Las adendas amplían el alcance: simulador y replay, copy trading como fuente de señales, y
> memoria estadística con intervalos y estados de confianza. Nada de eso cambia la regla base:
> LinkCharts es la fuente de verdad y la DB local es auditoría.

---

## 0. Principios de implementación

1. **LinkCharts es la fuente de verdad.** La DB local audita; nunca decide el saldo ni las posiciones.
2. **Separación dura:** la estrategia produce `Signal[]` y no conoce HTTP. La ejecución valida y
   ejecuta; el cliente solo habla HTTP.
3. **Fail fast:** `assertContract()` al arrancar, alimentado por un descriptor versionado
   (`contract/v1.json`); si falta un campo usado, el proceso no opera.
4. **Todo rechazo y toda decisión de no operar se persisten** con código, motivo e insumos.
5. **Nunca reintentar una orden a ciegas.** Ante error de red: releer estado, reconciliar, decidir.
6. **Solo `market`.** Cualquier `limit` se rechaza antes de salir del proceso.
7. **El tick es seguridad, no telemetría.** Sin tick fresco no se abre; sin feed, se alerta y se
   evalúa flatten. El ciclo de tick no se detiene mientras haya posiciones u órdenes abiertas.
8. **Mismo código, otro broker.** El bot habla con una interfaz (`order`, `tick`, `state`,
   `metrics`); LinkCharts y `SimBroker` son implementaciones intercambiables.
9. **Aprender es medir, no reescribirse solo.** El bot solo baja riesgo automáticamente; cambiar
   parámetros o lógica exige aprobación humana y una nueva `strategy_config`.
10. **Nada se mezcla.** Paper, backtest y fuentes externas se reportan por separado (`source`).
11. **Sin secretos en logs.** Redactar `Authorization`, tokens y rutas de datos.
12. **Determinismo testeable:** reloj, semilla y transporte inyectables.
13. **Un único escritor de la DB.** El proceso del bot; el CLI abre en modo lectura.

---

## 1. Mapa de etapas

| Etapa | Objetivo | Horas | Depende de |
|---|---|---:|---|
| **F0** | Verificar contrato, andamiaje, DB local | 4 | — |
| **F1** | Persistencia, migraciones v1→v2, export + DAO + closeTrade | 20 | F0 |
| **F2** | Cliente HTTP + contrato versionado + errores + recolector de velas | 10 | F1 |
| **F3** | Estrategia, señales y configuración | 10 | F2 |
| **F4** | Sizing con costos + `RiskGuard` + kill switch | 14 | F1, F2 |
| **F5** | Executor + idempotencia + reconciliación de error + captura de R/régimen | 14 | F4 |
| **F6** | Ticker, watchdog, heartbeat, arranque seguro + MAE/MFE | 13 | F5 |
| **F7b** | Simulador, replay, paridad, copy trading e importador de datos históricos | 25–30 | F5, F6 |
| **F7** | Suite unitaria + integración + migración | 14 | F5, F6, F7b |
| **F8** | Régimen paper, reporte diario y gate `PAPER_OK` | 10 | F6, F7 |
| **F10** | Memoria, confianza y corrección | 14–16 | F7b, F8 |
| **F9** | Hardening, runbook, backup, retención | 8 | todas |
| | **Total** | **156–163** | |

Nominal: 159 h (F1 20, F7b 27, F10 15). Ruta crítica:
**F0 → F1 → F2 → F4 → F5 → F6 → F7b → F8 → F10 → F9**. F3 corre en paralelo con F2/F4; F7 valida todo
y no bloquea el arranque del paper; la ventana de paper corre en paralelo con F7b/F7/F10 y su duración
depende de C22 (14 días si el timeframe es 60m con 15 símbolos; ~107 días si es diario).

> Nota de orden: F7b se construye **después de F6** (necesita executor, ticker y datos reales para
> la paridad) y F7 queda como la suite que valida también F7b. F10 va después de F8 porque consume
> el paper ya registrado y la línea base de simulación.

> **Ajuste de horas F7b/F10 por trabajo ya hecho en F1 (sin doble conteo):**
> - F7b S1 Caché de velas: 2 h → 1 h (upsertCandles() ya en F1; tabla creada en migración v2). Descuento: 1 h.
> - F7b S5 Runner: 2–3 h → 1–2 h (createSimRun()/finishSimRun() ya en F1). Descuento: 1 h.
> - F7b C1 Importación: 2 h → 1 h (upsertExternalSource()/importExternalSignal() ya en F1). Descuento: 1 h.
> - F7b total descuento: 3 h → Nueva F7b: 25–30 h.
> - F10 M1 Migración: 2 h → 0 h (migración 0002 ya creada y validada en F1). Descuento: 2 h.
> - F10 M4 Confianza: 6–7 h → 5–6 h (saveConfidence() ya en F1). Descuento: 1 h.
> - F10 total descuento: 3 h → Nueva F10: 14–16 h.
> - Total descontado: 6 h. Nuevo total: 156–163 h (nominal 159 h).

---

## F0 · Verificación y andamiaje — 4 h · ✅ ejecutado

**Objetivo:** confirmar que el contrato existe y dejar el terreno listo.

Tareas:

- [x] Levantar instancia descartable (`LINKCHARTS_DATA=/tmp/...`, `LINKCHARTS_PORT=5399`).
- [x] Correr `tools/api-check.mjs` → **17/17**.
- [x] Ejecutar buy → tick → TP y leer `state`, `metrics`, `tradeHistory`.
- [x] Revisar `server.mjs`: auth, env vars, validaciones, fills, sizing.
- [x] Documentar hallazgos (H1–H13 del informe).
- [x] Crear `bot_trading/` con `db/`, `scripts/`, `tests/`, `docs/`, `src/`, `data/`.
- [x] Habilitar SQLite: esquema v1, semillas, CLI, 6 tests.
- [x] Incorporar las tres adendas a `docs/`.
- [x] Proponer y validar la migración v2 en copia descartable (18/18), sin aplicarla.
- [ ] Copiar `tools/linkcharts-client.mjs` a `src/linkcharts/client.base.mjs` como referencia
      (no se importa en runtime; sirve para diff y para `assertContract`).
- [ ] Definir `.env` real a partir de `.env.example`.

**Aceptación:** `npm run db:init`, `npm run db:check` y `npm test` en verde; `api-check` 17/17.
**Riesgo:** que LinkCharts cambie mientras se desarrolla → congelar versión y hash del commit.

---

## F1 · Persistencia y migraciones — 20 h

**Objetivo:** que ninguna decisión, orden, fill, señal ni métrica se pierda, y que el bot pueda
reconstruir su historial sin depender del estado remoto.

**Horas reales por tarea (suma del detalle, no de la cabecera):**
- Runner de migraciones v1→v2 con protocolo seguro (FK OFF, BEGIN IMMEDIATE, COMMIT, FK check): 4 h
- `src/storage/ids.mjs` (uid, hashSha256, dedupeKey, datasetHash): 1 h
- `src/storage/repo.mjs` DAO completo (closeTrade, decisiones, órdenes, fills, dedupe, snapshots, heartbeat, eventos, k/v, upsertCandles, createSimRun, finishSimRun, upsertExternalSource, importExternalSignal, saveConfidence): 6 h
- Tests de migración (tests/db/migration-0002.test.mjs, 12 checks): 3 h
- Tests de DAO y closeTrade (tests/db/dao.test.mjs, 22 checks, numérico largo/corto, scanner src/): 5 h
- Debugging y correcciones (placeholders created_at, camelCase→snake_case, fills append-only): 1 h
- **Total F1: ~20 h** (vs 12 h planificado, +8 h de desvío)

Tareas:

1. **Runner de migraciones** en `db/db.mjs`:
   - `SCHEMA_VERSION = 2`; tabla/registro de migraciones aplicadas (`schema_migrations` o
     `PRAGMA user_version` + archivos `db/migrations/000N_*.sql`).
   - Aplicar 0002 con `foreign_keys = OFF`, `BEGIN IMMEDIATE`, `COMMIT`, luego
     `PRAGMA foreign_key_check` y verificación de conteos. Rollback solo por backup.
   - Test `tests/db/migration-0002.test.mjs`: copia v1 con datos → aplica → 18 verificaciones
     (las mismas de la validación hecha en F0) → `db:check` limpio.
2. `src/storage/repo.mjs`: DAO con una conexión por proceso.
   - `createRun()`, `closeRun()`, `saveDecision()` (action/hold/shadow), `markDecision()`,
     `upsertOrder()`, `insertFill()`, `closeTrade()` (única función), `reserveDedupe()`,
     `confirmDedupe()`, `snapshotAccount()`, `snapshotPositions()`, `recordHeartbeat()`,
     `recordRiskEvent()`, `recordReconciliation()`, `setKv()`, `getKv()`.
   - `closeTrade()` escribe **desde el primer trade** las columnas de v2 que no dependen del feed:
     `r_multiple` (contra el fill real), `risk_amount`, `strategy_config_id` y `regime_json`
     (ATR%, tendencia y volatilidad relativa al momento de la entrada). Esto evita que el paper
     arranque con trades incompletos (ver F5b/F6b).
   - DAO de F7b/F10: `upsertCandles()`, `createSimRun()`, `finishSimRun()`, `upsertExternalSource()`,
     `importExternalSignal()`, `saveConfidence()`.
   - Todas las escrituras en transacción cuando tocan más de una tabla.
3. `src/storage/ids.mjs`: `uid()` (`crypto.randomUUID`), hashes sha256, clave de dedupe canónica.
4. Mapeo de estados remotos → locales, sin inventar estados.
5. `src/monitoring/decisions.mjs`: escribe en `decisions` **antes** de enviar; completa
   `status`, `reject_code`, `order_id` después. Export JSONL derivado:
   `npm run export:decisions`.
6. `src/monitoring/metrics.mjs`: snapshots periódicos y rollup diario a `daily_stats`.
7. Test de integración de persistencia: ciclo completo sin huérfanos.

Entregables: `db/db.mjs` (runner), `db/migrations/0002_f7b_f10.sql` (ya propuesto),
`src/storage/*`, `src/monitoring/{decisions,metrics}.mjs`, tests de migración y persistencia.

**Aceptación:** migración aplicada a copia descartable sin pérdida de filas; `v_trade_audit` con
motivo, acción y PnL; `db:check` sin huérfanos; export de decisiones reproduce el ciclo.
**Riesgo:** el rebuild de `decisions` (SQLite no permite ALTER CHECK) → backup obligatorio y test
de migración antes de tocar la DB real.

---

## F2 · Cliente HTTP y contrato — 10 h

**Objetivo:** un cliente tipado, con timeout, backoff selectivo y verificación de contrato.

Tareas:

1. `src/linkcharts/config.mjs`: `baseUrl`, `token`, `timeoutMs`, `CONTRACT_VERSION = 1`,
   `userAgent`, lectura de `.env` (parser mínimo, sin `dotenv`).
2. `contract/v1.json`: descriptor único y versionado con endpoints y campos requeridos (adenda
   §7.2). `assertContract()` lo consume; el bot registra la versión en `runs.contract_version`.
3. `src/linkcharts/client.mjs` (base: `tools/linkcharts-client.mjs`):
   - `AbortController` + timeout configurable; error tipado `LinkChartsError` con `status`,
     `code`, `body`; `status: null` si es red.
   - Reintentos con backoff **solo** para red / 502 / 503 / 504. Nunca para 400/404/422.
   - Header `X-LinkCharts-Contract: 1` y `Authorization: Bearer` si hay token.
   - Un método por endpoint; cero URLs armadas fuera del cliente.
   - Mensaje de fallo: `LinkCharts API contract mismatch: GET /api/trading/state → falta 'positions' (esperado v1)`.
4. `src/linkcharts/errors.mjs`: clasificación (`NETWORK`, `TIMEOUT`, `BAD_REQUEST`, `NOT_FOUND`,
   `UNPROCESSABLE`, `UPSTREAM`, `CONTRACT`), con `retryable` explícito y separación
   `retryableRead` / `retryableWrite` (los POST de orden no se reintentan).
5. Tests: timeout, reintento en 502, **no** reintento en 400, contrato roto ⇒ error claro, y
   porcentajes: `0.1` significa 0.1 % (adenda §7.2).
6. **Recolector de velas (2 h)** — cada ventana descargada de `/api/chart` se guarda en
   `candles_cache` (tabla creada por la migración de F1), con `source = 'linkcharts'`, de forma
   idempotente. Depende del cliente HTTP de F2; usa `upsertCandles()` del DAO. Debe funcionar
   aunque el bot todavía no opere.

**Aceptación:** `assertContract()` pasa contra 5174 y falla con mensaje claro ante payload mutilado.
**Riesgo:** reintentar POST; el cliente debe separar lecturas de escrituras.

---

## F3 · Estrategia, señales y configuración — 10 h

**Objetivo:** producir señales explicables y reproducibles, sin tocar la red de ejecución.

Tareas:

1. `src/strategy/types.mjs`: contrato `Signal` de la adenda §9:
   `{ symbol, action: open_long|open_short|close|hold, slAtrMultiplier, tpRiskReward, riskPercent, reason, inputs, timestamp }`.
2. `src/strategy/config.mjs`: universo (desde `symbols`), `INTERVAL`, `UNIVERSE`, `SL_ATR_MULT`,
   `TP_RR`, `RISK_PERCENT`, reglas; `strategyHash` persistido en `strategy_configs` con
   `name`, `code_hash` y `status`.
3. `src/strategy/default.mjs`: estrategia marcador de posición de la adenda §10:
   - velas `1d` **cerradas** (descarta la barra en curso);
   - tendencia: cierre > SMA(50);
   - disparador: cierre > máximo de 20 días;
   - stop: `entry − ATR(14)·2`; TP: `entry + (entry−stop)·2`;
   - salida anticipada: cierre < SMA(50) con posición ⇒ `close`;
   - evaluación una vez por barra cerrada, nunca por tick.
4. `src/strategy/indicators.mjs`: SMA y máximo móvil; ATR viene de la API con caché TTL.
5. **Todas** las señales se registran, incluidas `hold` (status `hold`) y las rechazadas por
   `risk_gate` (status `rejected` + motivo), con `inputs` e indicadores usados.
6. Tests: señal long/short determinista con velas sintéticas; `hold` sin side; sin look-ahead
   (cambiar velas futuras no cambia señales pasadas); mismo `strategyHash` en dos corridas.

**Aceptación:** con un fixture de 30 velas, la señal produce exactamente la decisión esperada y el
mismo hash; `candles.at(-2)` como última cerrada. **Riesgo:** look-ahead; test dedicado.

---

## F4 · Sizing y `RiskGuard` — 14 h (núcleo)

**Objetivo:** que ninguna orden pueda violar los límites, aun con datos raros, y que el riesgo real
coincida con el presupuesto.

Tareas:

1. `src/risk/sizing.mjs`:
   - `stopPrice(entry, atr, side, slMultiplier)`; long `e − ATR·m`, short `e + ATR·m`.
   - `tpPrice(entry, stop, tpRR, side)` simétrico.
   - **Ecuación de costo real corregida** (H1 + adenda §7.7 y F7b §4):

     ```
     D = |e − s|·(1 + c·sl) + (c + sl)·(e + s)
     qty = R / D
     ```

     con `c` = comisión por lado, `sl` = slippage por lado, `R` = `equity · riskPercent/100`.
     Incluye **slippage de entrada** (`e·sl`), comisión de entrada y salida, y el slippage de
     salida en el stop. Para el ejemplo `e=60.000`, `s=59.400`, `c=0,001`, `sl=0,0005`,
     `R=1.000`: `D=779,1003` ⇒ `qty≈1,28353`.
   - Tope de nocional: `qtyCap = MAX_NOTIONAL_PCT/100 · equity / e`.
   - `floor` al `qty_step` (decimal string, sin float drift); nunca redondear hacia arriba.
   - Rechazo si `stopDistancePct < MIN_STOP_DISTANCE_PCT` **o** `stopDistance < MIN_STOP_ATR·ATR`
     (dos guardas: la del prompt y la de la adenda §11.7).
   - Verificación cruzada con `POST /api/risk/calculate-position` **solo como sanity check**
     (si difiere > 5 %, alerta y se usa el cálculo local; el de la API ignora costos).
2. `src/risk/guard.mjs`: `validate(signal, ctx) -> {ok, code, reason, qty, riskMultiplier}` con, en
   orden: contrato → kill switch → `marketOpen` → tick fresco → `ALLOW_SHORT` → no-flip →
   max posiciones → exposición → nocional → stop mínimo → sizing → multiplicador de confianza.
   - Las acciones `close` **siempre** pasan: el gate bloquea aperturas, nunca cierres.
   - `hold` no llega al executor: se registra y termina.
3. Kill switch: `MAX_DAILY_LOSS_PCT` (ancla diaria en `daily_anchors`) y `MAX_DRAWDOWN_PCT`
   (desde `metrics.currentDrawdownPercent`). Activación, `risk_events`, alerta, flatten si
   corresponde y reset manual auditado (`reset-kill --by`).
4. `src/risk/exposure.mjs`: nocionales por moneda, equity por moneda, sin mezclar USD/INR.
5. Tests: escenarios numéricos (incluido el de la ecuación), kill switch que bloquea y no se
   resetea solo al reiniciar, stop mínimo por ambas guardas, short con tope, redondeo hacia abajo,
   `close` permitido con kill switch activo.

**Aceptación:** los 8 límites tienen test y código de rechazo propio; la ecuación da `1,28353` y,
con tope de 50 %, `0,8333` unidades y `0,65 %` de riesgo efectivo.
**Riesgo:** calibrar mal los topes (H12) → `docs/CALIBRACION-RIESGO.md` con 3 escenarios
(stop 0,5 %, 2 %, 5 %) y la decisión de producto.

---

## F5 · Executor e idempotencia — 12 h

**Objetivo:** una señal aceptada se convierte en **a lo sumo una** orden.

Tareas:

1. `src/execution/executor.mjs`: `execute(signal)`:
   - Revalidar con `RiskGuard` (defensa en profundidad; el guard puede cambiar entre señal y envío).
   - Rechazar `type !== 'market'` con código `LIMIT_FORBIDDEN`.
   - `entryPrice` = último tick fresco; construir SL/TP desde ATR y `tpRR`.
   - `action=close`: market opuesto por `abs(qty)`, esperar `qty === 0` con timeout, verificar OCO
     canceladas.
   - Reservar dedupe (`dedupe_keys`, estado `reserved`) **antes** del POST; clave
     `${symbol}|${action}|${qty}|${round(entry,5)}|${minute}|${decisionId}`.
   - Enviar; persistir `order.id`, OCO ids y `fill`; marcar `sent`/`confirmed`.
   - En error de red/timeout: releer `state` y buscar coincidencia en `orders` + `fills`; si existe,
     `confirmed` (no reenviar); si no, `abandoned` + `risk_events`.
   - Señales con `status='shadow'` nunca se envían.
2. `src/execution/reconcile.mjs`: `reconcileState(state)` → posiciones, OCO abiertas, long+short,
   órdenes huérfanas, `fills` faltantes, posiciones sin OCO; devuelve `{ok, mismatches[]}`.
3. **F5b · Captura al cerrar (2 h)** — la ruta de salida llama a `closeTrade()` con el fill real:
   `r_multiple = pnl_real / riesgo_planificado`, `strategy_config_id` de la versión vigente,
   `regime_json` de la entrada. Test: un round-trip completo deja `trades.r_multiple` y
   `trades.strategy_config_id` no nulos.
4. Tests: timeout post-procesamiento ⇒ una sola orden/fill; doble ejecución ⇒ segundo rechazo por
   dedupe; `limit` rechazado; señal shadow no envía.

**Aceptación:** test de integración con transporte stub que simula "procesó pero timeout" deja
exactamente 1 orden y 1 fill. **Riesgo:** el dedupe por minuto puede bloquear señales legítimas;
por eso se agrega `decisionId`.

---

## F6 · Ticker, watchdog y arranque seguro — 12 h

**Objetivo:** que el bot no opere a ciegas y que un reinicio no duplique ni desordene nada.

Tareas:

1. `src/execution/ticker.mjs`:
   - Loop con `TICK_MS` (default 3 s); por símbolo: `price`, `high`/`low` desde el tick anterior
     (no solo el precio), `source`.
   - `lastTickAt`/`lastQuoteAt` en `tick_health`; `TICKS_FRESH_MS = TICKS_FRESH_MULT × TICK_MS`
     (default 3, adenda §7.5; el prompt decía 2).
   - Watchdog global: `feedStale` a los `STALE_ALERT_MS`, bloqueo total de aperturas; a
     `STALE_FLATTEN_MS` y `STALE_FLATTEN=true`, flatten con market al último precio conocido.
   - Heartbeat cada minuto en `heartbeat` (loop_ms, feed_stale, posiciones, equity).
   - El ciclo de tick **no se detiene** mientras haya posiciones u órdenes abiertas.
2. `src/orchestrator.mjs` (arranque y ciclos):
   1. `assertContract()`; 2. `GET state` + `metrics`; 3. registrar posiciones y órdenes `open`;
   4. verificar long+short y límites; 5. `reconcileState()` y persistir; 6. esperar un tick fresco
   por símbolo antes de la primera orden; 7. ciclo de decisión por barra cerrada.
3. `--dry-run` (`DRY_RUN=true` por defecto): evalúa, persiste decisiones `shadow`, no envía nada.
4. Apagado ordenado (`SIGINT`): no abrir nuevas, mantener tick hasta confirmar OCO, resumen en log.
5. **F6b · MAE/MFE (1 h)** — mientras hay posición abierta, el ticker acumula los extremos
   (`high`/`low` de cada tick) y los entrega a `closeTrade()` como `mae`/`mfe`. Requiere que el
   ticker guarde `high`/`low` de cada tick, no solo el precio. Test: una posición que va a favor y
   vuelve deja `mae > 0` y `mfe > 0` consistentes con los extremos observados.
6. Tests: sin tick ⇒ no abre y alerta; `feedStale` global bloquea; reinicio con posición abierta no
   reenvía; flatten por staleness (stub); dry-run no envía.

**Aceptación:** con el feed detenido, ninguna apertura sale `accepted`; el heartbeat se ve en
`db:stats`; reiniciar con posición abierta deja `reconciliations.ok = 1`.
**Riesgo:** ráfagas de ticks contra el JSON del servidor → throttle y un tick por símbolo por ciclo.

---

## F7b · Simulador, replay y copy trading — 25 a 29 h (nominal 27)

**Objetivo:** probar la estrategia sobre historial sin esperar semanas, con el **mismo código** del
bot, y aceptar señales externas como una fuente más sometida al mismo `risk_gate`.

Entregables: `src/sim/{broker,feed,clock,runner,splits,report}.mjs`,
`src/copy/{source,import,model,report}.mjs`, `tests/sim/*`, `tests/copy/*`.

### Parte 1 · Simulador y replay (16 a 19 h)

| Tarea | Qué |
|---|---|
| S1 · Caché de velas (2 h) | `candles_cache`; carga idempotente desde `/api/chart`; registrar profundidad real |
| S1b · Importador de datos históricos (3–4 h) | Descarga historial de Binance Vision con verificación de checksum, normalización de timestamps (ms/μs → segundos UTC), detección de huecos, importación idempotente, tabla de equivalencias de símbolos y hash del dataset. Especificado en [`FUENTES-DATOS-BACKTEST.md`](./FUENTES-DATOS-BACKTEST.md) §7 |
| **Equivalencias intervalos y símbolos (nota)** | LinkCharts acepta: `1m`, `5m`, `15m`, `30m`, `60m`, `1d`, `1mo`. Rechaza `1h` y `1w` con 400. El recolector (`src/linkcharts/candle-collector.mjs`) acepta solo `1m`, `5m`, `15m`, `30m`, `60m`, `1d`; excluye `1mo` porque su duración es variable (28-31 días). Equivalencia LinkCharts ↔ Binance: `60m` ↔ `1h`, `1d` ↔ `1d`. Los demás intervalos de LinkCharts no tienen equivalente directo en Binance spot y viceversa; verificar en la documentación de Binance antes de usarlos en el importador. |
| S2 · `SimBroker` (5–6 h) | `market` a `entryPrice ± slippage` (también en la entrada); comisión por fill; SL con slippage; **TP al precio del tick**; OCO hermana cancelada; `avg`/`avgRaw`; `realized` neto; short permitido; mismos `state`/`metrics` |
| S3 · Replay y reloj (3 h) | vela → tick (`price=close`, `high`, `low`); regla pesimista intra-vela (SL antes que TP); gaps a la apertura + slippage; señales solo con velas cerradas |
| S4 · **Paridad** (3 h) | 6 escenarios contra instancia descartable; tolerancia `< 1e-6`; bloquea la etapa si falla; valida la ecuación de sizing |
| S5 · Runner y anti-sesgos (2–3 h) | DB de campaña, semilla, `result_hash`, test de no look-ahead y de determinismo; `splits.mjs` walk-forward; `experiments` |
| S6 · Reporte y sensibilidad de costos (1–2 h) | trades, R, expectativa, WR, PF, DD, rechazos, línea base; siempre `n`; `<30` = "datos insuficientes". **Prueba de sensibilidad de costos:** reutilizar el script de medición de cadencia sobre los datos de S1b y producir una tabla con: timeframe (60m y 1d), múltiplo de stop (2 y 3 ATR), relación TP (2R y 3R), costo del ida y vuelta en R, win rate de equilibrio y expectativa resultante con intervalo. Se ejecuta antes de decidir D3 (ver plan §4.1 y D3 reformulada) |

### Parte 2 · Copy trading (9 a 10 h)

| Tarea | Qué |
|---|---|
| C1 · Importación (2 h) | CSV mínimo; `published_at` vs `executed_only`; descartar incompletos; dedupe por `row_hash` |
| C2 · Modelo (3 h) | retraso por latencia (default 1 vela); costos de LinkCharts; modos `follow_stop` y `own_atr`; universo permitido |
| C3 · Risk gate (1 h) | misma validación que una señal propia; rechazos en `decisions` con fuente en `inputs_json` |
| C4 · Reporte (2 h) | "reportado vs. copiado", diferencia descompuesta en retraso, costos y rechazos |
| C5 · Validación (1–2 h) | contar fuentes probadas; modo sombra para señales nuevas; sin tiempo real = "solo exploración" |
| C6 · Copy trading sin fuente real (1 h) | No existe una fuente pública verificada con `published_at`. Validar la tubería (importador, modelo de retraso, reporte "reportado vs. copiado") usando variantes de la propia estrategia como fuentes externas simuladas. Las fuentes reales se incorporan después, exigiendo fechas de entrada y salida, precios, tamaño, costos y marca de publicación |

**Ecuación de sizing y prueba de paridad (respuesta a H1):**
el denominador correcto es `D = |e−s|·(1+c·sl) + (c+sl)·(e+s)`. El test de paridad que lo confirma
contra el servidor real es:

1. instancia descartable con `commission=0,1`, `slippage=0,05`, balance 100.000;
2. `q = 1000 / D` con `e=60.000`, `s=59.400`;
3. `POST /order` buy market `q`, SL 59.400, TP lejano;
4. `POST /tick` con `price = low = 59.400`;
5. leer `tradeHistory.pnlNeto` y afirmar `|pnlNeto + 1000| / 1000 < 1e-5`;
6. repetir short; y como control, usar la `positionSize` de `/api/risk/calculate-position`
   (ignora costos: `q = 1000/600 = 1,6667`) y verificar que la pérdida real ronda **1.298**
   (≈ 30 % más que el presupuesto).

**Aceptación (además de las de la adenda):** paridad 6/6, determinismo, no look-ahead, DB de
simulación separada, CSV sin duplicados, `executed_only` excluido de validación, señales copiadas
pasando por el gate, costos de LinkCharts, importador de datos históricos con checksum y test de
duplicados, prueba de sensibilidad de costos ejecutada y tabla entregada.
**Verificaciones a documentar (F7b):** confirmar con `/api/providers` qué fuente usa LinkCharts para
cripto y comparar un tramo reciente de `/api/chart` contra el mismo tramo de Binance Vision; tabla
de equivalencias de símbolos (`BTC-USD` ↔ `BTCUSDT`) y diferencia USDT/USD; disponibilidad de serie
completa para los 15 símbolos (por ejemplo MATIC, que migró a POL).
**Riesgo:** el simulador se vuelve un segundo bot → la interfaz `Broker` y el test de paridad son
el candado; si la paridad falla, no se avanza.

---

## F7 · Suite de tests y validación — 14 h

**Objetivo:** demostrar el comportamiento de todo el sistema, incluida la migración.

Tareas:

1. Unitarios (`tests/unit/`): sizing (costos, entrada+salida, redondeo, ambas guardas de stop),
   stop ATR long/short, `Signal`/`hold`, `RiskGuard` (8 límites), multiplicador de riesgo,
   kill switch, dedupe, rechazo de `limit`, `assertContract`, porcentajes, confianza (Wilson,
   bootstrap, estados) con datos sintéticos.
2. Integración (`tests/integration/`): `startTestServer()` con `LINKCHARTS_DATA` y puerto propios;
   flujo señal → orden → tick → cierre; timeout sin duplicación; paridad de sizing; migración
   0002 sobre copia v1.
3. `npm test` único: unitarios + integración + migración + limpieza; sin red externa obligatoria.
4. Cobertura mínima: 80 % en `risk/`, `execution/`, `sim/`; no se persigue cobertura global.

**Aceptación:** `npm test` verde en máquina limpia sin `npm install`; ningún test deja procesos,
puertos ni `/tmp` vivos. **Riesgo:** tests de integración frágiles por puertos ocupados → puerto
aleatorio + reintento acotado.

---

## F8 · Régimen paper y gate `PAPER_OK` — 10 h

**Objetivo:** convertir el paper en una decisión auditable, separando "la ingeniería funciona" de
"la evidencia respalda el método".

Tareas:

1. `src/monitoring/report.mjs`: reporte **diario** (00:00 UTC) y **semanal** (adenda §7.9 y F10 M8)
   con PnL, DD, PF, WR, trades, rechazos, `hold`, órdenes duplicadas y posiciones sin OCO;
   volcado a `daily_stats.report_json` y resumen a stdout.
2. `src/monitoring/gate.mjs`: evalúa `paper_gate` con criterios persistidos en `kv_state`:
   días consecutivos, trades cerrados, `maxDrawdownPercent`, `profitFactor`, `winRate`, peor día,
   duplicados y posiciones sin OCO. `profitFactor = null` ⇒ no cumple.
   - **Dos conceptos separados:** `PAPER_OK` = ingeniería validada (14 días / 30 trades, umbrales
     del prompt); `RESPALDADO` = evidencia estadística (F10, 30/100). Una versión puede tener lo
     primero sin lo segundo, y el reporte debe decirlo.
3. `PAPER_OK=false` bloquea `mode=live`; la API solo expone paper, así que el candado es de
   configuración + log.
4. `docs/RUNBOOK.md`: arranque, parada, backup, reset de kill switch, incidentes de feed, rotación
   de `userdata.json`, restauración, migración v2.
5. Simulación de 14 días con reloj inyectado para testear el gate.

**Aceptación:** fixture de 14 días/30 trades genera `paper_gate.paper_ok = 1` solo si cumple todos
los umbrales; con un día malo o duplicados, `0` y motivos listados.
**Riesgo:** 14 días son calendario real; el test usa reloj falso, la operación real no.

---

## F10 · Memoria, confianza y corrección — 15 a 16 h (nominal 15,5)

**Objetivo:** acumular evidencia propia, medir su fiabilidad con intervalos y `n`, y **bajar riesgo**
automáticamente cuando el método se deteriora. Cambiar el método es siempre decisión humana.

Entregables: `src/monitoring/{confidence,journal}.mjs`, `src/risk/confidence-multiplier.mjs`,
`scripts/approve-config`, `tests/confidence/*`, migración ya incluida en 0002.

| Tarea | Qué | Horas |
|---|---|---:|
| M1 · Migración | Ya propuesta en `0002_f7b_f10.sql`: `trades.source`, `mae`, `mfe`, `regime_json`, `strategy_config_id`, `strategy_confidence`, `decisions.shadow`, `strategy_configs.status` con `'engineering'`, `candles_cache.source` | 2 |
| ~~M2~~ | **Movida a F5b/F6b**: la captura de `r_multiple`, `regime_json`, `strategy_config_id`, `mae` y `mfe` se implementa antes del paper, no en F10. F10 solo la consume y, si hace falta, la reconstruye desde `ticks` (ver nota de abajo). | 0 |
| M3 · Conciliación con `tradeHistory` | Importación periódica idempotente; diferencias en `reconciliations` y `risk_events` | 2 |
| M4 · Confianza | Expectativa en R (bootstrap 95 %, semilla fija) **con bootstrap por bloques diarios** (trades abiertos el mismo día cuentan como una sola observación), Wilson para WR, PF con bootstrap, DD, comparación con línea base por permutación; **condición de consistencia hacia adelante** (expectativa del paper dentro del rango predicho por el backtest); estados con umbrales en `kv_state`; **excluir trades de versiones con `status = 'engineering'`** de todas las métricas de confianza | 6–7 |
| M5 · Deterioro | Expectativa de últimos 30 < límite inferior histórico; racha con p < 1 %; DD actual > 1,5× el de simulación; costos reales > supuestos; cambio de régimen | 2 |
| M6 · Multiplicador | Por estado, aplicado sobre `RISK_PERCENT`, tope 1,0; cambios en `risk_events` | 2 |
| M7 · Sombra y aprobación | Nueva `strategy_config` en `shadow`; reemplazo solo por CLI auditada; sin auto-cambio | 2–3 |
| M8 · Reporte semanal | n, intervalos, PF, DD, estado, multiplicador, alertas; distingue `PAPER_OK` de `RESPALDADO` | 1 |

**Nota (M2 movida):** si F5b/F6b se implementan como corresponde, los trades del paper llegan
completos a F10. El único caso con datos faltantes es un paper ya arrancado antes de este cambio: en
ese caso F10 reconstruye `mae`/`mfe` desde `ticks` (append-only, retenidas 90 días) y marca
`reconstructed = 1`; si los ticks ya no están, el trade queda con `mae`/`mfe` nulos y **no entra**
 en las métricas de calidad (solo en PnL).

**Aceptación:** `closeTrade()` con MAE/MFE testeado; importación sin duplicados; externos no
alteran métricas propias; `<30` ⇒ `INSUFICIENTE` y 0,5; 100+ con expectativa positiva ⇒
`RESPALDADO`; cada alerta con test sintético; multiplicador ≤ 1; bootstrap reproducible; `shadow`
fuera de métricas; aprobación auditada. **`RESPALDADO` exige todas:** (1) backtest con
walk-forward cuyo límite inferior de expectativa en R tras costos > 0; (2) ≥ 60 días calendario en
paper hacia adelante (`RESPALDADO_MIN_DAYS`, configurable); (3) ≥ 100 trades con bootstrap por
bloques diarios (trades del mismo día = 1 observación); (4) consistencia hacia adelante
(expectativa del paper dentro del rango predicho por el backtest). Los trades con
`strategy_configs.status = 'engineering'` quedan excluidos de todas las métricas de confianza.
**Riesgo:** muestras chicas y autocorrelación → reportar n e intervalos, documentar el sesgo
optimista; no prometer edge.

---

## F9 · Hardening y cierre — 8 h

Tareas:

- Rotación/archivo de `data/userdata.json` de LinkCharts (con backup y bot detenido).
- Retención con `db:prune`: `ticks`/`heartbeat` 90 días, snapshots 1 año,
  `candles_cache`/`external_signals`/`strategy_confidence` conservar.
- Limpieza de `data/sims/*.db` (conservar los `result_hash` y las métricas resumidas).
- Verificación de permisos `600` para DB y `.env`; redacción de secretos en logs.
- `tsc --noEmit` opcional con JSDoc (`// @ts-check`) sin build.
- Revisión final del checklist (13 criterios del prompt + 9 de la adenda + F7b/F10) y del RUNBOOK.
- Congelar `strategy_config` + `code_hash` + commit + versión en `runs`.

**Aceptación:** checklist completo, `db:check` limpio, backup restaurable en < 5 min.

---

## 2. Cronograma

| Semana | Etapas | Hito |
|---|---|---|
| 1 | F0, F1, F2 | DB v2 + cliente + contrato versionado |
| 2 | F3, F4, F5 | Estrategia, riesgo y ejecución idempotente |
| 3 | F6 + **arranque del paper** + inicio F7b | Bot operando en paper; primer heartbeat |
| 4 | F7b, F7 | Simulador con paridad y suite verde |
| 5 | F8, inicio F10 | Primer reporte diario/semanal y gate |
| 6 | F10, F9, cierre de paper | `PAPER_OK` (~día 29 con 60m + 15 símbolos) + runbook; `RESPALDADO` se evalúa tras el backtest y los 60 días de paper |

A medio tiempo (3 h/día): ~8 semanas de desarrollo, con la ventana de paper corriendo desde F6.

---

## 3. Definition of Done (global)

- [ ] `api-check` 17/17 y `assertContract()` con descriptor `contract/v1.json`.
- [ ] Señal separada de ejecución; toda decisión (incluido `hold` y rechazos) persistida con motivo.
- [ ] 8 límites con test; kill switch probado y con reset manual auditado.
- [ ] Sin tick fresco no hay apertura; watchdog + heartbeat operativos.
- [ ] Reconciliación al reiniciar antes de operar; posición sin OCO alerta.
- [ ] Test de timeout sin duplicación (1 orden, 1 fill).
- [ ] Solo `market`; `limit` rechazado con test.
- [ ] Sizing con entrada+salida, redondeo al step, dos guardas de stop, moneda y `marketOpen`.
- [ ] Migración 0002 aplicada a copia v1 sin pérdida y con `db:check` limpio.
- [ ] `SimBroker` con paridad 6/6 y determinismo; walk-forward ejecutable.
- [ ] Importador de datos históricos (S1b) con checksum, sin duplicados y hash del dataset.
- [ ] Prueba de sensibilidad de costos (60m vs 1d, stop 2/3 ATR, TP 2R/3R) entregada antes de decidir D3.
- [ ] Copy trading importa sin duplicar, excluye `executed_only` y pasa por el gate; sin fuente real se valida con variantes simuladas.
- [ ] Confianza con n, intervalos, estados y multiplicador ≤ 1; sombra fuera de métricas.
- [ ] `PAPER_OK` (14 días/30 trades) separado de `RESPALDADO` (30/100) en el reporte.
- [ ] Unitarios + integración descartable en `npm test`.
- [ ] Logs sin secretos, DB de auditoría completa, runbook + backup + retención.

---

## 4. Conflictos y decisiones pendientes

Las adendas no siempre coinciden entre sí, con el prompt original o con el esquema v1. No se
resolvieron en silencio: cada fila tiene propuesta y, cuando hace falta, requiere tu decisión.

| # | Tema | Fuentes en conflicto | Propuesta |
|---|---|---|---|
| C1 | Forma de la señal | `Decision{symbol, side, buy/sell}` (prompt §2) vs `Signal{action, open_long/…, close, hold}` (adenda §9) | Adoptar `Signal` como contrato interno; `Decision` = `Signal` validada + sizing. Confirmar. |
| C2 | `decisions` no admite `hold`/`shadow` y `side` es NOT NULL | adenda §9/§7.3 + F10 M1 vs esquema v1 | Rebuild de tabla en 0002 (probado en copia). Requiere backup y ventana sin bot. Confirmar. |
| C3 | Nombre de la versión de estrategia | `strategy_configs` (v1) vs `strategy_versions` (adenda §16/F10) | Mantener tabla, agregar `name`, `code_hash`, `status`; documentar equivalencia. |
| C4 | Exposición y drawdown | 25 % y 5 % (prompt §3) vs 30 % y 10 % (adenda §7.4) | Exposición 30 %. Drawdown en **dos niveles**: **5 % = alerta + reducción de riesgo** (no corta la muestra) y **10 % = kill switch** (flatten + halt + reset manual). Racional: con 1 % de riesgo por trade, 5 % son ~5 pérdidas seguidas, algo normal por azar; un kill switch ahí truncaría la muestra. |
| C5 | `ALLOW_SHORT` | `true` (prompt) vs `false` (adenda §13, "solo largos al inicio") | `false` por defecto hasta F7; parametrizable. |
| C6 | Distancia mínima al stop | 0,5 % del precio (prompt §3) vs 0,5 ATR (adenda §11.7) | Aplicar **ambas** (`MIN_STOP_DISTANCE_PCT` y `MIN_STOP_ATR`); rechaza si falla cualquiera. |
| C7 | Frescura del tick | 2× intervalo (prompt §4) vs 3× (adenda §7.5) | `TICKS_FRESH_MULT=3` configurable; alerta temprana a 2×. |
| C8 | Destino del riesgo | formula naive del prompt §6 vs ecuación exacta (H1) vs "distancia+slippage+comisión" (adenda §7.7) | Ecuación exacta `D = abs(e−s)·(1+c·sl)+(c+sl)·(e+s)`; la API de sizing queda como cross-check. |
| C9 | `MAX_NOTIONAL_PCT` con riesgo 1 % | prompt/adenda 10 % vs H12 | **Depende del timeframe** (medido, ver C22): diario → stop 2 ATR = 13,2 %, el tope de 10 % apenas recorta (riesgo efectivo 0,90 %); 60m → stop 2 ATR = 1,69 %, el tope de 10 % recorta fuerte (riesgo efectivo 0,23 %). Recomendación: 10 % con el perfil 60m (riesgo conservative) y 50 % solo con el diario. |
| C10 | Kill switch: reset y cierre | prompt §3: reset manual, cierre opcional vs adenda §7.4: cierra todo y exige reinicio manual | Pérdida diaria: bloquea hasta el próximo día UTC (auto). Drawdown: flatten + halt + reset manual. |
| C11 | Gate de validación | 14 días/30 trades y DD ≤ 5 (prompt §9) vs 30 días/50 trades y DD ≤ 10 (adenda §7.9) | Dos gates: `PAPER_OK` (14/30, ingeniería) y `RESPALDADO` (30/100, evidencia). El reporte los distingue. |
| C12 | Aislamiento de simulaciones | "cada corrida en su propia DB" (F7b §2) vs DB única con `runs`/`source` | DB por **campaña** de simulación (`data/sims/<hash>.db`) + resumen en `sim_runs` de la DB principal. Confirmar. |
| C13 | Alcance del copy trading | "fuente más de `Signal`" (F7b) vs ejecución real | Solo paper/simulación; nunca real (la API no lo permite). |
| C14 | Contrato versionado | `assertContract()` en código (plan F2) vs `contract.json` (adenda §7.2) | Descriptor `contract/v1.json` + `assertContract()` que lo consume. |
| C15 | "Parte A reemplaza la sección 7" | adenda §3 vs prompt: §7 es "solo market", los criterios están al final | Tratar la Parte A como criterios **complementarios**, no como reemplazo. (Errata de la adenda.) |
| C16 | Título de la adenda | `# Bot de trading: (criterios ampliados, …` + línea "S" | Errata de formato; se copió verbatim. Confirmar si la corregimos. |
| C17 | Alerta de drawdown 1,5× | F10 M5 usa el máximo de `sim_runs`; sin simulación previa no hay base | Si no hay `sim_run`, la alerta no se evalúa y el estado queda `EN_OBSERVACION`; documentarlo. |
| C18 | `DRY_RUN` | adenda §13: `true` por defecto vs operación paper | `DRY_RUN=true` por defecto; el paper exige `DRY_RUN=false` explícito y `BOT_MODE=paper`. |
| C19 | Cierre anticipado | `close` como señal (adenda) vs cierre de ejecución (prompt §A.10) | `close` es señal de estrategia; el executor la ejecuta y el gate **nunca** la bloquea. |
| C20 | Día de reset | "hasta el día siguiente" sin zona | Día UTC (igual que `daily_anchors` y los reportes). |
| C21 | Horas internas de las adendas | F7b declara 22–28 h pero el detalle S1–S6+C1–C6 suma 28–33; F10 declara 14–18 h pero M1–M8 suma 17–19 | Se usa el **detalle**: total **154–161 h, nominal 158**. |
| C22 | **Timeframe y tamaño del universo** | adenda §7.6 dice "1d" pero el prompt §2 no fija timeframe; los umbrales de los gates (14 d/30 trades y 30/100) asumen una cadencia que depende de esta decisión | **Medido con velas reales de LinkCharts (15 símbolos cripto, estrategia marcador, 1000 velas por intervalo):** ver tabla en §4.1. Recomendación: **60m + 15 símbolos + tope 10 %** → 30 trades en ~7 días y 100 en ~22; con diario, 30 trades requieren ~107 días y 100 ~356. Decisión del dueño. |
| C23 | **Profundidad de historia** | `/api/chart` solo acepta `symbol` e `interval`: no hay `from`/`to`/`range`. Binance limita a 1000 velas ⇒ 41 días en 60m, 2,7 años en 1d; la ventana **se desliza** en cada llamada | La caché (`candles_cache`) deja de ser opcional: es la definición del dataset. Una simulación **nunca** vuelve a bajar velas; se corre sobre el dataset cacheado y el `result_hash` cubre dataset + configuración. El walk-forward inicial tiene 41 días (60m) y se enriquece a medida que el bot cachea. |

### 4.1 Medición del timeframe y del universo (resuelve C9 y C22)

Medido sobre **velas reales** servidas por LinkCharts (15 símbolos cripto: BTC, ETH, SOL, XRP, ADA,
DOGE, BNB, AVAX, LINK, DOT, LTC, TRX, MATIC, ATOM, NEAR; 1000 velas por símbolo e intervalo).
Estrategia marcador de la adenda §10 (`close > SMA50` y `close > máximo de las 20 velas previas`),
ATR(14), stop 2 ATR, TP 2R, salida bajo SMA50; costos de LinkCharts (comisión 0,1 %, slippage
0,05 %); regla pesimista intra-vela (el stop se evalúa antes que el TP); una posición por símbolo.

| Configuración | trades/día | días para 30 | días para 100 | stop 2 ATR | riesgo efectivo (tope 10 %) | riesgo efectivo (tope 50 %) |
|---|---:|---:|---:|---:|---:|---:|
| **60m · 15 símbolos** | **4,54** | **7** | **22** | 1,69 % | 0,23 % | 0,89 % |
| 60m · 2 símbolos | 0,53 | 57 | 189 | 1,5–1,7 % | 0,16–0,20 % | 0,69–0,87 % |
| 1d · 15 símbolos | 0,28 | 107 | 356 | 13,17 % | 0,90 % | 1,03 % |
| 1d · 2 símbolos | 0,04 | ~790 | ~2.600 | 9,8–12,4 % | 0,67–0,91 % | ~1,02 % |

Lecturas:

- Con el **diario** y 2 símbolos, los gates son inalcanzables: 30 trades piden ~2 años y 100 trades
  ~7 años. Con 15 símbolos, 100 trades siguen pidiendo ~12 meses.
- Con **60m** y 15 símbolos, los gates son alcanzables: 30 trades en **~7 días** y 100 en **~22**.
- El tope de nocional **sí** cambia el riesgo real según el timeframe: en diario el tope de 10 %
  apenas recorta (0,90 % de riesgo efectivo) y en 60m recorta fuerte (0,23 %). Por eso C9 no se
  puede decidir sin C22.
- El **nivel de drawdown** también depende: con 0,23 % de riesgo por trade, un kill switch en 5 %
  tardaría ~22 pérdidas seguidas en tocar; con 0,90 %, ~6. Por eso C4 se propone en dos niveles.

> El método y los datos son reproducibles: `tools/medir-cadencia.mjs` (a crear en F0) con la misma
> lógica y el mismo `result_hash` que usa el simulador.

### Decisiones que necesito antes de F1

Estado: **recomendación lista, falta tu confirmación.** Cada punto dice qué propongo, qué quedó
verificado y qué necesito de vos. El detalle está en
[`CONFLICTOS-Y-DECISIONES.md`](./CONFLICTOS-Y-DECISIONES.md).

| # | Decisión | Propuesta | Verificado |
|---|---|---|---|
| D1 | Rebuild de `decisions` (C2) | **Aprobar y aplicarlo en F1**, antes del primer dato real, con backup | La base está **vacía**: 0 decisiones, 0 órdenes, 0 fills, 0 trades. El rebuild no pierde nada. La migración se validó 18/18 en copia |
| D2 | Drawdown (C4) | **5 % = alerta + reducción de riesgo; 10 % = kill switch** (flatten + halt + reset manual) | Con 1 % por trade, 5 % son ~5 pérdidas seguidas: normal por azar. Un kill switch ahí truncaría la muestra |
| D3 | Timeframe y universo (C22, C9) | **60m + 15 símbolos + tope 10 %** (riesgo efectivo 0,23 %) | Medido: 30 trades en ~7 días, 100 en ~22. Con diario, 30 trades piden ~107 días y 100 ~356 |
| D4 | Dos gates (C11) | **Sí**: `PAPER_OK` (14 d / 30 trades) = ingeniería; `RESPALDADO` (30–100 trades con evidencia) = método | Los umbrales son configurables; con D3 los dos son alcanzables |
| D5 | Aislamiento de simulaciones (C12) | **Sí**: DB por campaña (`data/sims/<hash>.db`) + resumen en `sim_runs` | Además lo exige C23: la ventana de velas se desliza, así que el dataset cacheado es la única base reproducible |
| D6 | Copy trading (C13) | **Confirmado**: solo paper/simulación | La API no expone otro modo |
| D7 | Contrato versionado (C14) | **Sí**: `contract/v1.json` desde F2 | Sin impacto en la DB |
| D8 | Short (C5), frescura (C7), distancia de stop (C6), cierre (C19), día UTC (C20), erratas (C15/C16) | **Aceptar las propuestas** del plan | — |

Lo único que **no** puedo decidir por vos es el perfil de riesgo (D2 y D3 son la misma decisión
económica): 60m conserva el capital intacto pero tarda más en reunir 100 trades; diario arriesga
más por operación y tarda casi un año.

---

## 5. Riesgos del plan

| Riesgo | Prob. | Impacto | Mitigación |
|---|---|---|---|
| Cambio de contrato en LinkCharts | Media | Alto | `contract/v1.json`, `assertContract`, pin de commit |
| Sobredimensionamiento por fórmula naive | Alta | Alto | Ecuación exacta + paridad de sizing |
| Duplicación por timeout | Media | Alto | Dedupe persistido + relectura + test |
| Feed caído sin flatten | Media | Alto | Watchdog + `STALE_FLATTEN` + alerta |
| Rebuild de `decisions` con datos | **Baja** (base vacía, verificado) | Alto | Backup, test de migración, aplicar antes del primer dato |
| Simulador divergente del servidor | Media | Alto | Paridad 6/6 bloqueante |
| Sobreajuste y autoengaño | Alta | Alto | Walk-forward, `experiments`, sombra, n + intervalos |
| Copy trading con sesgo de supervivencia | Alta | Medio | `executed_only` excluido, modo sombra, reporte honesto |
| Defaults de riesgo inconsistentes (H12/C9) | Alta | Medio | C22/C9 resueltos con medición real (§4.1); calibración documentada en F4 |
| Gates inalcanzables con el timeframe por defecto (C22) | **Alta** sin decidir | Alto | 60m + 15 símbolos: 30 trades en ~7 días; si se elige diario, la ventana de paper se extiende a ~107 días |
| Ventana de historial deslizante (C23) | Alta | Medio | `candles_cache` como dataset; simulación siempre sobre datos cacheados; `result_hash` cubre dataset + config |
| Trades del paper sin MAE/MFE si F10 llega tarde | Media | Medio | M2 movida a F5b/F6b; si aun así faltan datos, reconstrucción desde `ticks` (90 días) |
| Sesgo de selección en backtest | Alta | Alto | Backtest explora y descarta variantes; no demuestra ventaja. `RESPALDADO` exige backtest + paper + consistencia hacia adelante |
| Datos de Binance Vision incompletos (MATIC→POL, etc.) | Media | Medio | Verificar los 15 símbolos; tabla de equivalencias; `candles_cache.source` registra la fuente |
| `userdata.json` crece | Baja | Medio | Tick 3–5 s, rotación mensual, DB propia |
| `node:sqlite` experimental | Baja | Bajo | Plan B `better-sqlite3`, misma API |
| 14 días de paper se alargan | Media | Medio | Arrancar paper al cerrar F6 |

---

## 6. Comandos de referencia

```bash
# Base local
npm run db:init && npm run db:stats && npm run db:check
npm run db:sql "SELECT * FROM v_decision_funnel"
npm run export:decisions

# Migración v2 (cuando F1 la habilite; hoy solo está propuesta)
npm run db:backup
node db/migrate.mjs --to 2        # nombre previsto, no implementado aún

# Contrato (instancia real)
cd ../../TradingViewClon/linkCharts && node tools/api-check.mjs --base http://127.0.0.1:5174

# Instancia descartable (nunca la cuenta real)
LINKCHARTS_DATA=/tmp/lc-test-$$ LINKCHARTS_PORT=5299 node server.mjs &
node tools/api-check.mjs --trade --base http://127.0.0.1:5299

# Bot (cuando exista)
node src/app.mjs --dry-run
node src/app.mjs --paper
npm test
```
