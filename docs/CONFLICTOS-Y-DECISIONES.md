# Conflictos y decisiones pendientes

Hoja de trabajo para cerrar lo que quedó abierto entre el prompt original, las tres adendas
(A/B/C, F7b, F10) y el esquema v1 de la base. **Cada conflicto tiene una propuesta; ninguno se
resolvió en silencio.** El detalle completo (fuentes en conflicto) está en
[`PLAN-PROGRAMACION.md` §4](./PLAN-PROGRAMACION.md#4-conflictos-y-decisiones-pendientes).

**Estado global:** 28 conflictos (C1–C28) + 8 decisiones.
**Las 8 decisiones están confirmadas por el responsable del proyecto.**

---

## 1. Decisiones D1–D8 (respuestas del agente)

| # | Decisión | Respuesta del agente | Qué verifiqué | Tu respuesta |
|---|---|---|---|---|
| **D1** | Rebuild de `decisions` (C2) | **Aprobada.** Aplicar la migración de rebuild en F1, con backup y test de migración | La base está **vacía**: 0 decisiones, 0 órdenes, 0 fills, 0 trades. La migración v2 se validó **18/18** sobre una copia con datos | ☑ confirmada |
| **D2** | Drawdown (C4) | **Aprobada: 5 % alerta, 10 % kill switch** | Con 1 % de riesgo por trade, 5 % son ~5 pérdidas seguidas: normal por azar. Con riesgo efectivo cercano a 0,23 % (perfil 60m), el kill switch al 10 % es casi decorativo — recalibrar antes de cualquier cuenta real | ☑ confirmada |
| **D3** | Timeframe y universo (C22, C9) | **Reformulada:** no fijar el timeframe todavía; decidirlo con un backtest comparativo de 60m y 1d (costo real, walk-forward). El banco de pruebas de ingeniería (F1–F8) corre en 60m, 15 símbolos, tope 10 % y esos trades se marcan `status='engineering'` (no cuentan para `RESPALDADO`) | Medido: con 60m+15 símbolos, 30 trades en ~7 días y 100 en ~22. Con diario, 30 trades piden ~107 días. Con Binance Vision el 60m también tendrá años de historia, así que desaparece la ventaja de historia del diario | ☑ confirmada |
| **D4** | Gates (C11) | **Reformulada:** `PAPER_OK` (14 d / 30 trades, ingeniería) sin cambios. `RESPALDADO` exige **todas**: (1) backtest con walk-forward cuyo límite inferior de expectativa en R tras costos > 0; (2) ≥ 60 días calendario en paper hacia adelante (`RESPALDADO_MIN_DAYS`); (3) ≥ 100 trades con bootstrap por bloques diarios (trades del mismo día = 1 observación); (4) consistencia hacia adelante (expectativa del paper dentro del rango predicho por el backtest). Umbrales configurables, no constantes | Los umbrales son configurables; `RESPALDADO` no se alcanza solo acumulando trades en pocos días | ☑ confirmada |
| **D5** | Aislamiento de simulaciones (C12) | **Aprobada:** DB por campaña de simulación | Además lo exige C23: la ventana de velas se desliza, así que el dataset cacheado es la única base reproducible | ☑ confirmada |
| **D6** | Copy trading (C13) | **Aprobada:** solo paper o simulación, nunca real | La API de LinkCharts no expone otro modo | ☑ confirmada |
| **D7** | Contrato versionado (C14) | **Aprobada:** `contract/v1.json` desde F2 | Sin impacto en la DB ni en el runtime | ☑ confirmada |
| **D8** | Resto de propuestas (C1, C3, C5, C6, C7, C10, C13–C20) | **Aceptada**, con revisión de C16 y C17 (corregir erratas de formato y ortografía en los documentos generados) | — | ☑ aceptada |

---

## 2. Conflictos con propuesta ya aceptable

| # | Tema | Conflicto | Propuesta |
|---|---|---|---|
| C1 | Forma de la señal | `Decision{symbol, side, buy/sell}` (prompt §2) vs `Signal{action, open_long/…, close, hold}` (adenda §9) | `Signal` como contrato interno; `Decision` = `Signal` validada + sizing |
| C3 | Nombre de la versión | `strategy_configs` (v1) vs `strategy_versions` (adenda §16) | Mantener la tabla y agregar `name`, `code_hash`, `status`; documentar la equivalencia |
| C5 | `ALLOW_SHORT` | `true` (prompt) vs `false` (adenda §13) | `false` por defecto, parametrizable |
| C6 | Distancia mínima al stop | 0,5 % del precio (prompt §3) vs 0,5 ATR (adenda §11.7) | Aplicar **ambas**: se rechaza si falla cualquiera |
| C7 | Frescura del tick | 2× intervalo (prompt §4) vs 3× (adenda §7.5) | `TICKS_FRESH_MULT=3`; alerta temprana a 2× |
| C8 | Ecuación de sizing | fórmula naive (prompt §6) vs ecuación exacta (H1) vs "distancia+slippage+comisión" (adenda §7.7) | `D = abs(e−s)·(1+c·sl) + (c+sl)·(e+s)`; la API de sizing queda como cross-check. **Confirmado contra el servidor por la paridad de F7b** |
| C10 | Kill switch: reset y cierre | prompt §3 (reset manual, cierre opcional) vs adenda §7.4 (cierra todo, reinicio manual) | Pérdida diaria: bloquea hasta el próximo día UTC. Drawdown: flatten + halt + reset manual |
| C11 | Gate de validación | 14 d/30 trades y DD ≤ 5 (prompt §9) vs 30 d/50 trades y DD ≤ 10 (adenda §7.9) | **Dos gates** (ver D4 reformulada) |
| C12 | Aislamiento de simulaciones | "cada corrida en su propia DB" (F7b §2) vs DB única con `runs`/`source` | **DB por campaña** (ver D5) |
| C13 | Alcance del copy trading | "fuente más de `Signal`" (F7b) vs ejecución real | Solo paper/simulación |
| C14 | Contrato versionado | `assertContract()` en código vs `contract.json` (adenda §7.2) | `contract/v1.json` + `assertContract()` |
| C15 | "Parte A reemplaza la sección 7" | adenda §3 vs prompt: §7 es "solo market" | Tratar la Parte A como criterios **complementarios** (errata de la adenda) |
| C16 | Título de la adenda | `# Bot de trading: (criterios ampliados, …` + línea "S" suelta | Errata de formato; las adendas se copiaron verbatim. Decidir si se corrigen (ver D8) |
| C17 | Alerta de drawdown 1,5× | F10 M5 usa el máximo de `sim_runs`; sin simulación no hay base | Sin `sim_run` la alerta no se evalúa y el estado queda `EN_OBSERVACION` (ver D8) |
| C18 | `DRY_RUN` | adenda §13 (`true` por defecto) vs operación paper | `DRY_RUN=true` por defecto; el paper exige `DRY_RUN=false` explícito |
| C19 | Cierre anticipado | `close` como señal (adenda) vs cierre de ejecución (prompt §A.10) | `close` es señal de estrategia; el gate **nunca** la bloquea |
| C20 | Día de reset | "hasta el día siguiente" sin zona | Día UTC (igual que `daily_anchors` y los reportes) |
| C21 | Horas de las adendas | F7b declara 22–28 h (el detalle suma 25–29); F10 declara 14–18 h (el detalle suma 18–19) | Se usa el **detalle**: total **154–161 h, nominal 158** (ver plan §1 y §4) |

---

## 3. Conflictos que aparecieron con las mediciones

| # | Tema | Qué se midió | Consecuencia |
|---|---|---|---|
| **C22** | Timeframe y tamaño del universo | Con la estrategia marcador sobre velas reales de 15 símbolos: 60m → 4,54 trades/día; 1d → 0,28 trades/día | Decide si el proyecto puede validarse. Con 1d + 2 símbolos, los gates son inalcanzables (~2 años para 30 trades). **Pero D3 ahora se decide por backtest comparativo, no solo por la cadencia del paper** (ver plan §4.1 y D3 reformulada) |
| **C23** | Profundidad de historia | `/api/chart` no acepta `from`/`to`/`range`; Binance corta en 1000 velas ⇒ 41 días (60m), 2,7 años (1d) | La ventana **se desliza**: la caché pasa a ser la definición del dataset. Una simulación nunca vuelve a bajar velas; el `result_hash` cubre dataset + configuración |

---

## 4. Conflictos nuevos (C24 en adelante)

| # | Tema | Contradicción detectada | Propuesta |
|---|---|---|---|
| **C24** | Backtest como fuente de evidencia | El plan original trata al paper en vivo como **única** fuente de evidencia; la instrucción establece **tres fuentes** (backtest, paper, confianza) sin mezclar muestras | Documentar las tres fuentes con su papel y limitación; `source` separa `backtest` de `own_paper` en `trades` y `strategy_confidence` |
| **C25** | D3 y el timeframe | C22 medía la cadencia del **paper** para decidir el timeframe; D3 reformulada dice que el timeframe se decide con un **backtest comparativo** (60m vs 1d, costo real, walk-forward) | El backtest reemplaza la medición de paper para D3. El banco de pruebas de ingeniería sigue en 60m/15 símbolos/10 % pero sus trades se marcan `status='engineering'` y **no cuentan para `RESPALDADO`** |
| **C26** | `strategy_configs.status` | La migración 0002 define `status CHECK ('active','shadow','retired')`; D3/D4 exigen `status='engineering'` para las pruebas de ingeniería | Agregar `'engineering'` al CHECK de `strategy_configs.status` en 0002 (no aplicada aún) |
| **C27** | Equivalencia de símbolos | Binance cotiza en USDT (`BTCUSDT`), LinkCharts usa `BTC-USD`. Casi equivalentes pero no idénticos; `MATIC` migró a `POL` | Tabla de equivalencias de símbolos + registro de la fuente en `candles_cache.source`; verificar los 15 símbolos del universo |
| **C28** | Tamaño de bloque del bootstrap | F10 M4 exige bootstrap por bloques diarios (trades del mismo día = 1 observación) pero no especifica el tamaño de bloque | Valor inicial configurable en `kv_state` (no constante); revisar en F10 |
| **C29** | DAO de F7b/F10 implementado en F1 | `upsertCandles()`, `createSimRun()`, `finishSimRun()`, `upsertExternalSource()`, `importExternalSignal()`, `saveConfidence()` están en `src/storage/repo.mjs` (etapa F1) aunque pertenecen conceptualmente a F7b/F10 | Se dejan en F1 para no duplicar código de acceso a DB; se usan desde F7b/F10 cuando se implementen esos módulos |
| **C30** | Recolector de velas fuera del DAO con responsabilidades adicionales | `collectCandles()` se movió de `src/storage/repo.mjs` a `src/linkcharts/candle-collector.mjs` (F2) y agregó responsabilidades no previstas: validar intervalos contra contrato v1, filtrar velas en curso con margen de gracia configurable (`CANDLE_CLOSE_GRACE_MS`), descartar velas con valores no finitos o `high < low`, capturar errores por símbolo sin abortar toda la corrida, retornar `{guardadas, descartadas, fallidos}` y `source='linkcharts:<proveedor>'` | El recolector importa el cliente HTTP y `upsertCandles()` como parámetros; el DAO no importa el cliente HTTP. El entry point `src/collect-candles.mjs` expone el comando `npm run collect`. |

Detalle de la medición y método: [`PLAN-PROGRAMACION.md` §4.1](./PLAN-PROGRAMACION.md#41-medición-del-timeframe-y-del-universo-resuelve-c9-y-c22)
y [`INFORME-FACTIBILIDAD.md` H14/H15](./INFORME-FACTIBILIDAD.md).

---

## 5. Lo que ya está cerrado y no necesita tu decisión

- **Plataforma:** Node.js 24 + ESM + JSDoc + `node:sqlite`, cero dependencias, sin build.
- **Base local:** SQLite con WAL, `STRICT`, FK, `PRAGMA user_version`, triggers append-only.
  22 tablas y 8 vistas aplicadas; v2 propuesta y validada 18/18.
- **Ecuación de sizing:** corregida con el slippage de entrada (H1). El ajuste era de **+4 %** de
  sobre-tamaño; la paridad contra el servidor la confirma (F7b · S4).
- **Veredictos separados:** `PAPER_OK` (ingeniería) y `RESPALDADO` (evidencia). Confundirlos sería
  el error más caro del sistema.
- **Sin código de `src/` todavía** y **sin migraciones aplicadas**: el plan se puede cambiar sin
  costo. *(Nota: F1 agregó `src/storage/repo.mjs` y `src/storage/ids.mjs`, pero no hay lógica de
  negocio del bot todavía — solo persistencia.)*
- **Tres fuentes de evidencia:** backtest, paper y confianza, cada una con su papel, sin mezclar.

---

## 6. Cómo se cierra

Todas las decisiones D1–D8 están confirmadas. Lo que ya está hecho:

- `.env.example`: agregados `RESPALDADO_MIN_DAYS=60`, `RESPALDADO_MIN_TRADES=100`,
  `CANDLE_COLLECTOR=true`, `BOOTSTRAP_BLOCK_SIZE=1` (días), e `INTERVAL=60m` marcado como
  banco de pruebas de ingeniería (no decisión de D3).
- `db/migrations/0002_f7b_f10.sql`: `'engineering'` ya incluido en el CHECK de
  `strategy_configs.status` (C26 resuelto). La migración sigue **propuesta y no aplicada**.

Queda pendiente antes de F1:

1. Aplicar la migración 0002 en F1, con backup y test de migración (D1 confirmada).
2. Ejecutar el backtest comparativo de 60m vs 1d con costos reales y walk-forward (D3).
3. Los gates `PAPER_OK` y `RESPALDADO` se evalúan durante F8/F10, no antes de F1.
