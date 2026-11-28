# Informe de factibilidad — `bot_training` sobre la API de LinkCharts v1

**Fecha:** 2026-11-26 · **Autor:** análisis técnico asistido
**Insumo:** `PROMPT-AGENTE-BOT.md` (354 líneas, contrato v1)
**Dependencia verificada:** LinkCharts 1.3.0 · commit `035fe8e` · `server.mjs` (46 KB)
**Entorno:** Node v24.22.3 · SQLite 3.54.1 · Linux ext4 · puerto de prueba 5399

---

## 1. Veredicto

**Factible, con reservas acotadas.** El prompt es implementable casi en su totalidad porque la API
que describe **existe y funciona**: levanté una instancia descartable, corrí el verificador oficial
(`17/17`) y ejecuté un ciclo compra → tick → take-profit contra el servidor real. La arquitectura
propuesta (señal → validación → ejecución, con `RiskGuard` propio) es la correcta para esta API,
que **no** modela margen, límites ni idempotencia.

Lo que impide llamarlo "listo para copiar y pegar" son cuatro cosas, todas corregibles en el diseño:

1. **La fórmula de sizing del prompt (sección 6) mezcla unidades** y sobreestima el riesgo real.
   Se reemplaza por una ecuación con costo explícito (§4·H1).
2. **El precio de llenado del TP no es el del límite**: LinkCharts llena al precio del tick cuando
   el mercado lo supera. El PnL real difiere del teórico (§4·H2).
3. **`riskConfig.accountBalance` es la caja viva**, no el capital inicial: un `PUT` descuidado
   reescribe el saldo (§4·H3).
4. **No hay `clientOrderId` ni reset de cuenta**: la idempotencia y el aislamiento de pruebas son
   responsabilidad exclusiva del bot (§4·H6, §4·H9).

| Dimensión | Nota | Comentario |
|---|---:|---|
| Contrato de API | 8/10 | Completo y verificado; sin versionado real ni auth |
| Arquitectura propuesta | 9/10 | Separación correcta; lista para implementar |
| Riesgo e idempotencia | 7/10 | Sin `clientOrderId`; exige dedupe local estricto |
| Testabilidad | 9/10 | Instancia descartable con `LINKCHARTS_DATA` funciona |
| Operación | 7/10 | Estado en un JSON único, una sola máquina, sin reset |
| **Rentabilidad** | **no evaluable** | 14 días de paper mínimo; el prompt no promete edge |

**Esfuerzo estimado:** ~158 h de desarrollo (rango 154–161; incluye las adendas F7b y F10) ·
~4 semanas full-time · ~8 semanas a medio tiempo · ventana de paper según C22 (14 días con 60m
+ 15 símbolos; ~107 días con el diario).

**Condiciones para arrancar:** (a) congelar el contrato en v1 y verificar campos al arrancar,
(b) adoptar el sizing corregido, (c) usar la DB local como auditoría y no como fuente de verdad.

---

## 2. Método de verificación

No me limité a leer el prompt: contrasté cada afirmación con el servidor y su código.

| Verificación | Cómo | Resultado |
|---|---|---|
| API operativa | Instancia descartable en `:5399` con `LINKCHARTS_DATA=/tmp/...` | OK, arranca en < 1 s |
| Contrato base | `node tools/api-check.mjs --base http://127.0.0.1:5399` | **17/17 en 4,4 s** |
| Ejecución | `POST /api/trading/order` (buy BTC) + `POST /api/trading/tick` (TP) | Fill real, OCO, `tradeHistory` |
| Métricas | `GET /api/account/metrics` tras el cierre | Coherente con el fill |
| Short sin saldo | `sell` SOL-USD sin posición | **Aceptado** (`qty: -2`): el server no controla margen |
| Env vars de aislamiento | `LINKCHARTS_PORT`, `LINKCHARTS_DATA` | Soportadas (líneas 14–16 de `server.mjs`) |
| Auth | Búsqueda en `server.mjs` | **No hay** ningún chequeo de `Authorization` |
| SQLite local | `node:sqlite` + `STRICT` + WAL + vistas + triggers | OK, 22 tablas y 8 vistas creadas |

Las latencias observadas importan para el diseño: `ATR` tardó **3.655 ms** en la primera llamada
(después se cachea), `chart` 11 ms, `quotes` 2 ms, `search` 485 ms. Regla derivada: **nunca** pedir
ATR por tick; cachear por `symbol|interval` durante minutos.

---

## 3. Contrato: lo que existe

Todos los endpoints del Apéndice A responden y devuelven los campos documentados. Además existen
tres rutas no incluidas en el prompt (`/api/routing`, `/api/bot/captura`, `/api/bot/capturas`) que
**no deben usarse**: no forman parte del contrato y pueden cambiar sin aviso.

| Endpoint | Estado | Observación verificada |
|---|---|---|
| `GET /api/risk/config` | OK | `accountBalance` devuelve **caja viva**, no el capital inicial |
| `PUT /api/risk/config` | OK | Valida campos desconocidos (400) y **permite pisar el saldo** |
| `POST /api/risk/calculate-position` | OK | `positionSize` sin redondeo y sin tope de nocional |
| `GET /api/indicators/atr` | OK | 3,6 s en frío; `bars`, `source` presentes |
| `POST /api/trading/order` | OK | `market` llena a `refPrice ± slippage`; `limit` llena al instante |
| `POST /api/trading/tick` | OK | Dispara SL/TP por mecha con `high`/`low`; `time` se ignora |
| `GET /api/trading/state` | OK | `fills` recortado a 200; `orders` y `fills` internos crecen sin tope |
| `GET /api/account/metrics` | OK | `profitFactor: null` sin pérdidas; `winRate` 0–100 |
| `GET /api/quotes` | OK | Incluye `marketOpen`, `dayHigh`, `dayLow`, `marketTime` |
| `GET /api/chart` | OK | `{ meta, candles[], source }` |
| `GET /api/search`, `/api/providers` | OK | Soporte para configurar universo |

**Contrato real vs. documentado:** hay tres diferencias que el bot debe asumir como verdad:

- `orders[].mode` vale `"live"` aun en paper (campo extra, ignorarlo).
- `tick` acepta `time` pero lo descarta: el timestamp lo pone el servidor.
- El TP (limit de venta) se llena a `max(precio_límite, precio_tick)`, no "a su precio".

---

## 4. Hallazgos que cambian el diseño

### H1 · La fórmula de sizing del prompt mezcla porcentajes de equity y de nocional — **crítico**

El prompt propone: `riskBudgetPct = riskPercent − (2·commissionPercent + slippagePercent)`.
Pero `commissionPercent` y `slippagePercent` son **% del nocional**, mientras que `riskPercent` es
**% del equity**. Restarlos es dimensionalmente incorrecto: el error depende de la distancia al stop.

Con equity 100.000, entrada 60.000 y stop 1 % (600), el nocional es ≈ 100.000; comisión 0,1 % +
salida 0,1 % + slippage 0,05 % ≈ 0,25 % del equity, que coincide *por casualidad*. Con stop 0,5 %
el nocional duplica el equity y el costo pesa el doble (≈ 0,5 % del equity, la mitad del
presupuesto de 1 %); con stop 5 % pesa una quinta parte.

**Corrección adoptada** (derivada del comportamiento verificado del servidor):

```
D = |e − s|·(1 + c·sl) + (c + sl)·(e + s)
qty = R / D
```

donde `R` = presupuesto de riesgo en moneda, `e` = entrada, `s` = stop, `c` = comisión (fracción),
`sl` = slippage (fracción). El market llena a `e·(1 ± sl)` y el stop a `s·(1 ∓ sl)`, por eso el
denominador incluye **slippage de entrada y de salida**, además de las dos comisiones. La forma
corta `|e−s| + (c+sl)·(e+s)` difiere solo en `c·sl·|e−s|` (≈ 5·10⁻⁷ relativo), pero se usa la
exacta para que la paridad cierre a 1·10⁻⁶.

Ejemplo con los defaults (R = 1.000; e = 60.000; s = 59.400; c = 0,001; sl = 0,0005):
`D = 600·(1,0000005) + 0,0015·119.400 = 779,1003` ⇒ `qty = 1,28353`. Nocional 77.012 → el tope de
50 % lo recorta a `0,8333` unidades y el riesgo efectivo queda en **0,65 %**. **El tope de nocional
manda**; el prompt ya lo anticipa, pero su fórmula no lo hace explícito.

> Corrección posterior a la adenda §7.7 y a F7b §4: la versión previa de este informe omitía el
> slippage de entrada (`e·sl`), un **4 % de sobre-tamaño** en el ejemplo (1,335 vs 1,28353). La
> prueba de paridad de F7b —6 escenarios contra el servidor y el caso de sizing— es la que lo
> confirma.

### H2 · El TP se llena al precio del tick, no al del límite — **alto**

Verificado: TP en 63.000 con tick en 63.100 → `fillPrice 63.100`, `realized 29,4687`. El RR real
puede ser **mejor** que el nominal; en un gap bajista el SL se llena **peor** (stop + slippage).
Consecuencia: los reportes deben usar `fills.price` y `realized`, nunca recalcular el PnL teórico.
El `R` múltiplo se calcula contra el fill real, no contra `entryPrice` de la señal.

### H3 · `riskConfig.accountBalance` es la caja viva y se puede sobrescribir — **alto**

`GET /api/risk/config` devolvió `accountBalance: 100029.4687` después de un trade. El `PUT` con ese
objeto "funciona" pero **reemplaza el saldo**: si el bot hace un round-trip de configuración con
valores viejos, pierde el PnL acumulado y desalinea `startBalance`. Regla: **el bot nunca envía
`accountBalance` en un `PUT`**; el baseline se lee de `state.account[ccy].startBalance` y el equity
de `state.account[ccy].balance`.

### H4 · La orden "market" se llena a `entryPrice ± slippage`, no al mercado — **alto**

El servidor no consulta precios: usa el `entryPrice` que manda el bot como referencia y aplica el
slippage fijo. Si el bot manda un precio viejo, el fill es ficticio. Regla: `entryPrice` = último
tick fresco del símbolo, y el tick debe enviarse en el mismo ciclo. Esto también explica por qué el
prompt exige ticks con `high`/`low`: son el único mecanismo que dispara SL/TP.

### H5 · El servidor no controla margen ni shorts — **alto**

Un `sell` sin posición se acepta y crea `qty: -2` sin verificar saldo (solo los `buy` validan caja).
El tope `MAX_NOTIONAL_PCT` es, para shorts, la **única** defensa. El `RiskGuard` no es opcional.

### H6 · Sin idempotencia y con `fills` recortado a 200 — **alto**

No hay `clientOrderId`. Un timeout post-procesamiento puede duplicar la orden si se reintenta a
ciegas. El prompt ya lo detecta; confirmo que `state.fills` devuelve solo los últimos 200 y que
`state.orders`/`fills` internos crecen sin límite dentro de `userdata.json`. Regla: dedupe local
persistido + relectura inmediata de `state` tras cualquier error de red; nunca reenviar.

### H7 · `userdata.json` se reescribe completo en cada mutación y se parsea en cada request — **medio**

No hay caché: `readUserData()` hace `readFileSync + JSON.parse` por llamada. Con ticks cada 5 s es
trivial (~17k lecturas/día), pero crece con `orders`/`fills`. Regla: tick ≥ 1 s (mejor 5 s), no
martillar endpoints pesados, archivar/rotar el estado cada 30 días con el bot detenido y backup.

### H8 · No hay autenticación — **medio**

Verificado: ningún chequeo de `Authorization`. El servidor escucha solo en `127.0.0.1`. El cliente
debe soportar `Bearer` para el futuro, y el despliegue no debe exponer el puerto. Si se expone:
token + firewall + túnel, nunca `0.0.0.0` directo.

### H9 · Sin reset de cuenta, sin margen, sin stops si el bot cae — **alto**

No hay endpoint de reset: la única forma de aislar pruebas es `LINKCHARTS_DATA` propio (verificado)
y backups. Y si el bot muere, **nadie vigila los precios**: los SL/TP no se ejecutan solos. El
watchdog de la sección 4 no es un extra, es el corazón de la seguridad operativa.

### H10 · `avg` incluye comisión; `avgRaw` no — **medio**

Verificado con dos compras ETH: `avgRaw 3051,525` vs `avg 3054,5765`. Usar `avgRaw` para distancias
y `avg` para PnL. El `realized` de cada fill ya descuenta la comisión de entrada prorrateada
(29,4687 en el ejemplo), así que sumar comisiones aparte duplica el costo.

### H11 · Detalles de contrato que el prompt no menciona

`mode: "live"` en paper · `time` ignorado en tick · `low > high` ⇒ 400 · `high`/`low` por defecto
iguales a `price` · `positions` netea (no puede haber long y short del mismo símbolo a la vez, así
que `NO_FLIP_SAME_SYMBOL` es una validación de intención, no de estado) · `profitFactor: null` sin
pérdidas y `winRate` incluye breakeven en el denominador.

### H12 · Los defaults del prompt se contradicen con su objetivo de riesgo — **alto**

`MAX_NOTIONAL_PCT = 10` y `riskPercent = 1` solo son compatibles con stops ≥ 10 %. Con stops de
1–2 % (lo normal en crypto), el riesgo efectivo queda en **0,1–0,2 %**, diez veces menos que el
objetivo. El `.env.example` entregado sube `MAX_NOTIONAL_PCT` a 50 y `MAX_EXPOSURE_PCT` a 100, y
deja el número final a calibrar en la etapa 4 con datos. No es un bug del prompt: es una decisión
de producto que hay que tomar explícitamente.

### H13 · La latencia del ATR obliga a cachear

3,6 s en frío. Pedirlo dentro del loop de ticks bloquearía el feed. Caché con TTL (p. ej. 15 min
para `1d`, 5 min para `1h`) y fallback a `null` con rechazo `ATR_UNAVAILABLE` si falla 404/422.

### H14 · Los umbrales de validación son inalcanzables con el timeframe por defecto — **crítico**

La adenda fija `1d` y el universo de 2 símbolos, pero los gates piden 30 trades en 14 días y 100
trades para `RESPALDADO`. Midiendo la cadencia real de la estrategia marcador sobre velas de
LinkCharts (15 símbolos cripto, 1000 velas por intervalo, stop 2 ATR, TP 2R, salida bajo SMA50):

| Configuración | trades/día | días para 30 | días para 100 | riesgo efectivo (tope 10 %) |
|---|---:|---:|---:|---:|
| 60m · 15 símbolos | 4,54 | **7** | **22** | 0,23 % |
| 60m · 2 símbolos | 0,53 | 57 | 189 | 0,16–0,20 % |
| 1d · 15 símbolos | 0,28 | 107 | 356 | 0,90 % |
| 1d · 2 símbolos | 0,04 | ~790 | ~2.600 | 0,67–0,91 % |

Con el perfil por defecto (diario, 2 símbolos) **no se llega nunca**: 30 trades piden ~2 años. El
timeframe y el tamaño del universo no son detalles de configuración: **deciden si el proyecto puede
validarse**. Se agrega el conflicto C22 con la recomendación **60m + 15 símbolos + tope 10 %**
(30 trades en ~7 días, 100 en ~22; riesgo efectivo 0,23 % por trade).

Consecuencia secundaria: el tope de nocional **sí** cambia el riesgo real según el timeframe
(0,90 % en diario vs 0,23 % en 60m), y el nivel de drawdown debe elegirse con ese número delante.

### H15 · El historial de velas es una ventana deslizante de 1000 barras — **alto**

`/api/chart` solo acepta `symbol` e `interval`: no hay `from`, `to` ni `range`. Binance limita a
1000 velas ⇒ **41 días** en 60m, **2,7 años** en 1d, 8,9 años en 1wk (todo el histórico de BTC).
La ventana **se desliza** en cada llamada, así que la misma simulación daría resultados distintos
mañana.

Esto convierte la caché en la **definición del dataset**: una simulación nunca vuelve a bajar
velas, corre sobre lo cacheado y su `result_hash` cubre dataset + configuración. El walk-forward
arranca con 41 días (60m) y se enriquece a medida que el bot cachea. Con el diario, 2,7 años
alcanzan para varios folds.

Consecuencia para F7b: la reproducibilidad no depende de la semilla sola, depende del snapshot del
dataset; por eso `candles_cache` es requisito de **F7b**, no una optimización.

### H16 · El backtest es una fuente de evidencia, no una prueba de ventaja — **crítico**

El backtest con walk-forward (F7b) sirve para **explorar y descartar variantes rápido**, no para
demostrar edge. Cuantas más variantes se prueban, más probable que una funcione por azar (sesgo de
selección). Por eso el proyecto define **tres fuentes de evidencia, cada una con su papel y sin
mezclar muestras**:

| Fuente | Papel | Limitación |
|---|---|---|
| Backtest con walk-forward | Explorar y descartar variantes con rapidez, sobre años de historia | Sesgo de selección; no modela liquidez, rechazos ni latencia |
| Paper hacia adelante | Validar con datos no vistos y ejecución real contra LinkCharts | Lento según el timeframe; no modela liquidez |
| Confianza (F10) | Combinar backtest y paper por separado (`source = backtest` vs `own_paper`) | Trades no independientes; intervalos optimistas |

`RESPALDADO` **no** se alcanza solo por acumular trades en pocos días. Exige **todas** estas
condiciones: (1) backtest con walk-forward cuyo límite inferior de expectativa en R tras costos
> 0; (2) ≥ 60 días calendario en paper hacia adelante; (3) ≥ 100 trades con bootstrap por bloques
diarios; (4) consistencia hacia adelante (expectativa del paper dentro del rango predicho por el
backtest). Los trades de pruebas de ingeniería (`status='engineering'`) quedan excluidos de todas
las métricas de confianza.

Esto cambia la decisión D3: el timeframe ya no se fija por la cadencia del paper, sino por un
backtest comparativo de 60m vs 1d con costos reales y walk-forward.

---

## 5. Defectos del texto del prompt

| Línea | Problema | Impacto | Acción |
|---|---|---|---|
| 58, 64, 196 | Mojibake: `订单`, `这些`, `纸` | Cosmético/confuso | Corregir en v1.1 del prompt |
| 68–75 | Límites sin unidad explícita (`0.5` ¿% o fracción?) | Implementaciones divergentes | Fijar "% del equity/nocional" |
| 69 | Exposición multi-moneda sin criterio de agregación | Límite ambiguo en carteras USD+INR | Evaluar por moneda y rechazar cruces |
| 85 | "Reset manual" sin mecanismo | Kill switch puede quedar trabado | CLI `reset-kill --by` con auditoría (ya implementado) |
| 89 | "esperar `qty === 0`" sin timeout | Espera infinita si el fill no llega | Timeout + reconciliación + alerta |
| 113 | Clave de dedupe con `round(entryPrice,5)` y minuto | Colisión entre señales legítimas del mismo minuto | Añadir `decided_at` y hash de señal |
| 126–127 | Fórmula de riesgo con unidades mezcladas | Sobre/sub-dimensionamiento | Reemplazar por §4·H1 |
| 162 | "14 días consecutivos" sin definir día | Zona horaria y días sin trades | Día UTC, días con actividad ≥ 1 trade |
| 166 | `PAPER_OK` sin relación con cuenta real | La API solo expone paper | `mode` del run + bloqueo explícito |
| 351 | "N días en paper" sin criterio de cierre | Criterio subjetivo | Gate calculado y persistido |

---

## 6. Factibilidad por criterio de aceptación

| # | Criterio del prompt | ¿Factible? | Evidencia / cómo |
|---|---|---|---|
| 1 | `api-check` 17/17 + `assertContract()` | Sí | 17/17 verificado; contrato congelado y chequeo de campos |
| 2 | Señal separada de ejecución, decisión logueada | Sí | Interfaz `Decision` + tabla `decisions` (y export JSONL) |
| 3 | Límites y kill switch probados | Sí | `RiskGuard` + `kill_switch` + `risk_events` |
| 4 | Sin ticks frescos no se abre; watchdog | Sí | `tick_health`, `heartbeat`, `STALE_*` |
| 5 | Reconciliación al reiniciar | Sí | `reconciliations` + relectura de `state` |
| 6 | Timeout sin duplicación | Sí | `dedupe_keys` + relectura; test de integración |
| 7 | Solo market, rechazo de limit | Sí | `CHECK (role <> 'entry' OR type = 'market')` + test |
| 8 | Sizing con fees/slippage, redondeo, moneda, `marketOpen` | Sí | Ecuación H1 + `symbols.qty_step` + `quotes.marketOpen` |
| 9 | Tests unitarios | Sí | `node:test`, sin dependencias |
| 10 | Integración contra instancia descartable | Sí | `LINKCHARTS_DATA`/`LINKCHARTS_PORT` verificados |
| 11 | N días en paper con umbrales | Sí, lento | 14 días calendario; `daily_stats` + `paper_gate` |
| 12 | Contrato versionado con error claro | Sí | `CONTRACT_VERSION` + `assertContract()` |
| 13 | Logs sin secretos | Sí | Logger con redacción de `Authorization` |

Los 13 criterios del prompt son alcanzables; los criterios de la adenda A (9 grupos), los 13 de F7b
y los 11 de F10 se agregan al mismo diseño y están mapeados en
[`TRAZABILIDAD-REQUISITOS.md`](./TRAZABILIDAD-REQUISITOS.md). El único "costoso" es el 11 (ventana
de paper): no se puede comprimir el calendario sin invalidar la validación.

---

## 7. Plataforma elegida: Node.js 24 + SQLite nativo

**Decisión: Node.js 24 (ESM, JavaScript con JSDoc), `node:sqlite`, `node:test`, cero dependencias
de runtime.**

Razones, en orden de peso:

1. **El contrato ya es JavaScript.** LinkCharts entrega `tools/linkcharts-client.mjs` y
   `tools/api-check.mjs` listos para reutilizar. Reimplementar el cliente en otro lenguaje duplica
   superficie de error y mantenimiento.
2. **Cero instalación.** `node:sqlite` (SQLite 3.54.1), `fetch`, `AbortController` y el test runner
   vienen en el binario. No hay `npm install`, ni `node-gyp`, ni venv, ni build step. En una máquina
   con Node 24 el proyecto corre con `node src/app.mjs`.
3. **Misma máquina que LinkCharts**, que ya requiere Node ≥ 18. No se agrega runtime.
4. **Depuración y despliegue simples**: un proceso, un archivo de DB, logs a stdout, `Ctrl+C`.

Alternativas evaluadas:

| Opción | A favor | En contra | Veredicto |
|---|---|---|---|
| **Node 24 + JS** | Contrato y cliente en el mismo lenguaje; sqlite/test/fetch nativos; sin build | Sin tipos estáticos | **Elegida** |
| Node + TypeScript | Tipos, refactors seguros | `tsc`/watch, `tsx`, configuración; fricción en MVP | Etapa 9 opcional (`tsc --noEmit`) |
| Python 3.14 | pandas/numpy para research; `sqlite3` | Cliente HTTP a reescribir; async extra; dos runtimes | Solo para research, leyendo la misma DB |
| Bun | Rápido, sqlite/test integrados | Compatibilidad Node parcial; LinkCharts asume Node | Riesgo innecesario |
| Deno / Go / Rust | — | Reescritura, ecosistema distinto | Descartado |

**Consecuencias de diseño:**

- Sin framework HTTP: el bot es un proceso CLI, no un servidor. Nada de Express.
- Sin ORM: SQL explícito en `db/schema.sql` + un DAO fino (`src/storage/repo.mjs`).
- `node:sqlite` es *experimental* en la API de Node, pero estable en la práctica y sin flag desde
  Node 23.4. Plan B documentado: `better-sqlite3` (misma API síncrona, requiere compilación).
- La DB es **SQLite**, no Postgres: un archivo, WAL, portable a `sqlite3`/Python/DBeaver.

---

## 8. Base local habilitada (entregada y verificada)

```
bot_trading/data/bot_training.db      ← 22 tablas, 8 vistas, WAL, STRICT, schema v1
```

| Grupo | Tablas |
|---|---|
| Configuración y corridas | `kv_state`, `symbols`, `strategy_configs`, `runs` |
| Auditoría de operación | `decisions`, `orders`, `fills`, `trades`, `dedupe_keys` |
| Seguimiento | `account_snapshots`, `position_snapshots`, `ticks`, `tick_health`, `heartbeat`, `reconciliations` |
| Riesgo y alertas | `risk_events`, `alerts`, `kill_switch`, `daily_anchors` |
| Evaluación | `daily_stats`, `paper_gate`, `experiments` |
| Simulación y confianza (v2) | `candles_cache`, `sim_runs`, `external_sources`, `external_signals`, `strategy_confidence` |

La **v2** está propuesta en `db/migrations/0002_f7b_f10.sql` y validada sobre una copia descartable
(**18/18**: integridad, FK, filas conservadas, `hold`/`shadow`, `source`, multiplicador, vistas).
Agrega 5 tablas (27 en total) y las columnas `trades.source/mae/mfe/regime_json`,
`decisions.action/risk_percent` y `strategy_confidence`. **No se aplicó**: la base real sigue en v1.

Invariantes ya activas: `fills` y `ticks` son **append-only** (triggers), las entradas solo pueden
ser `market` (CHECK), las FK están forzadas, y `dedupe_keys.key` es única. Comandos:

```bash
npm run db:init        # crear/migrar/sembrar (idempotente)
npm run db:stats       # estado operativo
npm run db:check       # integrity_check + foreign_key_check
npm run db:sql "SELECT * FROM v_open_orders"
npm run db:backup      # VACUUM INTO con timestamp
node scripts/db.mjs reset-kill --by "quien autoriza" --note "revisado"
```

Verificación: `node --test` → **6/6 tests OK**; `integrity_check ok`; `foreign_key_check` sin
violaciones. Detalle completo en [`ARQUITECTURA-DB.md`](./ARQUITECTURA-DB.md).

---

## 9. Estimación y cronograma

| Etapa | Entregable | Horas |
|---|---|---:|
| F0 | Verificación de contrato + andamiaje + DB local | 4 |
| F1 | Persistencia, DAO, runner de migraciones v1→v2, export + recolector de velas | 14 |
| F2 | Cliente LinkCharts + `contract/v1.json` + errores tipados | 8 |
| F3 | Estrategia `Signal`, `hold` y log de decisiones | 10 |
| F4 | Sizing corregido + `RiskGuard` + kill switch | 14 |
| F5 | Executor + dedupe/idempotencia + captura de R/régimen | 14 |
| F6 | Ticker, watchdog, heartbeat, reconciliación + MAE/MFE | 13 |
| F7b | Simulador, replay, paridad y copy trading | 28–33 |
| F7 | Suite unitaria + integración + migración | 14 |
| F8 | Régimen paper, reportes y gate `PAPER_OK` | 10 |
| F10 | Memoria, confianza y corrección | 17–19 |
| F9 | Hardening, runbook, backup, retención | 8 |
| | **Total** | **154–161** (nominal 158) |

Calendario realista: **semanas 1–2** F0–F5; **semana 3** F6 y arranque del paper + inicio de F7b;
**semana 4** F7b y F7; **semana 5** F8 + inicio de F10; **semana 6** F10, F9 y cierre de la ventana.
`PAPER_OK` no antes del **día 29**. A medio tiempo (3 h/día): 7–8 semanas de desarrollo + 14 días
de paper en paralelo desde F6.

### 9.1 Qué agregan las tres adendas

| Adenda | Aporte | Impacto en el proyecto |
|---|---|---|
| **A+B** (criterios, `Signal`, capa de decisión) | Contrato interno `Signal` con `hold`/`close`; estrategia marcador; `risk_gate` explícito; configuración por entorno | F3/F4 cambian de forma; `decisions` se reconstruye (migración v2) |
| **F7b** (simulador, replay, copy) | Mismo código contra dos brokers; paridad con el servidor; walk-forward; fuentes externas como señales | +28–33 h; exige `candles_cache`, `sim_runs`, `external_*` y `trades.source` |
| **F10** (memoria y confianza) | Intervalos con `n`, estados, multiplicador de riesgo que solo baja, modo sombra, aprobación humana | +17–19 h; exige `strategy_confidence`, MAE/MFE, régimen y `decisions.shadow`. La captura de MAE/MFE y R se adelanta a F5/F6 (§4.1 del plan) |

Consecuencia de diseño: el proyecto pasa a tener **dos veredictos separados** —`PAPER_OK` (la
ingeniería funciona: 14 días/30 trades) y `RESPALDADO` (la evidencia respalda el método: 30/100 con
intervalo positivo y mejor que la línea base)—. Confundirlos sería el error más caro del sistema.

Riesgos nuevos: divergencia del simulador (mitigada con paridad bloqueante), sobreajuste
(walk-forward + contar variantes), y sesgo de supervivencia en el copy trading (fuentes
`executed_only` excluidas de la validación).

---

## 10. Límites y riesgos residuales

- **No hay evidencia de rentabilidad.** El prompt valida ingeniería, no edge. 14 días y 30 trades
  son un mínimo estadístico, no una prueba; con 30 trades los intervalos son anchos y "datos
  insuficientes" es un resultado correcto.
- **El simulador puede mentir.** Solo es confiable si la paridad con LinkCharts pasa (6 escenarios,
  `< 1e-6`); por eso es bloqueante. Un backtest sobre velas no modela liquidez, rechazos ni latencia.
- **El copy trading no prueba nada por sí solo.** Historiales ajenos tienen costos distintos, sesgo
  de supervivencia y posible sobreajuste; las señales `executed_only` quedan fuera de la validación.
- **Backtesting de alta fidelidad no es posible con esta API**: no hay histórico de ticks ni libro
  de órdenes. El "backtest" será sobre velas de `/api/chart`, con slippage/comisión modelados.
- **La confianza estadística no es una garantía.** El multiplicador solo reduce riesgo; no cambia
  la estrategia ni promete resultados.
- **Una sola máquina y un solo escritor.** Dos bots contra la misma cuenta se pisan el estado.
- **Sin auth**: cualquier proceso local puede operar la cuenta paper. Aceptable en paper, no en real.
- **`userdata.json` sin retención**: el estado crece; hay que rotarlo y respaldarlo.
- **`node:sqlite` experimental**: si se necesita LTS estricta, migrar a `better-sqlite3` (misma API).

---

## 11. Recomendaciones

1. Implementar el sizing con la ecuación de costo real, incluyendo slippage de **entrada y salida**
   (§4·H1), y confirmarla con la prueba de paridad de F7b.
2. Tratar `fills.price`/`realized` como verdad del PnL; nunca recalcular desde la señal (§4·H2).
3. Prohibir `PUT /api/risk/config` con `accountBalance`; leer siempre de `state` (§4·H3).
4. Fijar `entryPrice` al último tick fresco y enviar el tick en el mismo ciclo (§4·H4).
5. Persistir la decisión **antes** de enviar la orden y cerrar su resultado después: así el timeout
   deja rastro y el dedupe puede reconciliar (§4·H6, §5).
6. Calibrar `MAX_NOTIONAL_PCT`/`MAX_EXPOSURE_PCT` en F4 con una tabla de escenarios, no dejarlos en
   los defaults del prompt (§4·H12).

---

## Apéndice A · Evidencia cruda

```
$ node tools/api-check.mjs --base http://127.0.0.1:5399
PASS      8ms  GET /api/risk/config                          4 field(s)
PASS      3ms  GET /api/account/metrics                      10 field(s)
PASS      3ms  GET /api/trading/state                        6 field(s)
PASS      9ms  POST /api/risk/calculate-position             8 field(s)
PASS   3655ms  GET /api/indicators/atr (BTC-USD 1d)          8 field(s)
PASS     11ms  GET /api/chart (BTC-USD 1d)                   4 field(s)
PASS      2ms  GET /api/quotes (BTC-USD)                     1 item(s)
PASS    485ms  GET /api/search?q=apple                       7 item(s)
PASS      4ms  GET /api/providers                            3 field(s)
PASS      4ms  GET /api/screener/meta                        2 field(s)
PASS    207ms  GET /api/perf (BTC-USD)                       1 item(s)
PASS      2ms  GET /api/userdata                             2 field(s)
PASS      6ms  PUT /api/risk/config (round-trip)             1 field(s)
PASS      3ms  POST /api/risk/calculate-position rejects {}  HTTP 400
PASS      4ms  PUT /api/risk/config rejects unknown fields   HTTP 400
PASS      4ms  POST /api/trading/order rejects {}            HTTP 400
PASS      6ms  POST /api/trading/tick rejects {}             HTTP 400
17 passed · 0 failed · 17 checks
```

Ciclo real (buy BTC-USD 0,01 @ 60.000, SL 59.000, TP 63.000):

```
order.fillPrice = 60030            (slippage 0,05 % aplicado sobre refPrice)
commission      = 0.6003
oco            = [stop 59000 open, limit 63000 open]

tick {price: 63100, high: 63200, low: 62900}
→ fill TP a 63100 (no a 63000), realized = 29.4687, balanceAfter = 100029.4687
→ orders: limit filled · stop cancelled

metrics: maxDrawdownPercent 0 · winRate 100 · profitFactor null · trades.total 1
state.account.USD = { balance: 100029.4687, realized: 29.4687, startBalance: 100000 }
riskConfig.accountBalance.USD = 100029.4687   ← caja viva, no capital inicial
```

Short sin saldo (SOL-USD, sell 2 @ 150): aceptado, `qty: -2`, sin validación de margen.

---

## Apéndice B · Archivos entregados

| Archivo | Para qué |
|---|---|
| [`PLAN-PROGRAMACION.md`](./PLAN-PROGRAMACION.md) | Plan en 12 etapas con criterios y conflictos |
| [`ARQUITECTURA-DB.md`](./ARQUITECTURA-DB.md) | Diccionario de datos, invariantes, retención y v2 |
| [`TRAZABILIDAD-REQUISITOS.md`](./TRAZABILIDAD-REQUISITOS.md) | Requisito → tabla → etapa → test |
| [`ADENDA-PROMPT-A-B-C.md`](./ADENDA-PROMPT-A-B-C.md) | Criterios ampliados, `Signal` y capa de decisión |
| [`F7b-SIMULADOR-COPY-TRADING.md`](./F7b-SIMULADOR-COPY-TRADING.md) | Simulador, replay, paridad y copy trading |
| [`F10-MEMORIA-CONFIANZA.md`](./F10-MEMORIA-CONFIANZA.md) | Memoria, confianza y corrección |
| `../db/schema.sql` | Esquema v1 (fuente de verdad de la DB) |
| `../db/migrations/0002_f7b_f10.sql` | Migración v2 **propuesta** (validada, no aplicada) |
| `../db/db.mjs`, `../db/init.mjs` | Apertura, migración y semillas |
| `../scripts/db.mjs` | CLI de operación (`stats`, `check`, `backup`, `reset-kill`) |
| `../tests/db.test.mjs` | 6 tests del esquema, restricciones y vistas |
| `../data/bot_training.db` | Base local lista para usar (v1) |
