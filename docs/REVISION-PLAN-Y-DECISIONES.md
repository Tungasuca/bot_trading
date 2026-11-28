# Respuesta a la revisión del plan y recomendaciones de decisión

**Documento:** respuesta al adjunto *"Revisión del plan actualizado y recomendaciones de decisión"*.
**Fecha:** 26/11/2026 · **Proyecto:** `/run/media/tunga/Contenidos/bot_trading`
> **Nota de referencia:** la revisión menciona el archivo `PLAN-PROGRAMACION_1.md`. En el proyecto
> el archivo es [`PLAN-PROGRAMACION.md`](./PLAN-PROGRAMACION.md) (mismo contenido, 12 etapas); se
> trekking las referencias por nombre de archivo, no por versión.

**Veredicto:** la revisión **aporta**, y aporta en serio. Detectó un defecto real de orden en el
plan, acertó en el diagnóstico estadístico del kill switch y dejó abierta la variable que
decidía si el proyecto podía validarse. Todo lo que propose se aplicó, con **dos correcciones
numéricas** y **una precisión de alcance**.

---

## 1. Resumen de qué se aceptó y qué se corrigió

| Punto de la revisión | Veredicto | Qué se hizo |
|---|---|---|
| Ecuación de sizing (C8) correcta | **Confirmado** | Se mantiene `D = abs(e−s)·(1+c·sl) + (c+sl)·(e+s)`. La paridad contra el servidor sigue siendo la prueba que la confirma (F7b · S4) |
| Dos gates (C11) | **Confirmado** | `PAPER_OK` (14 d / 30 trades) y `RESPALDADO` (100 trades con evidencia), reportados por separado |
| C15: la Parte A es complementaria | **Confirmado** | Sin cambios: era la lectura correcta |
| C21: las horas de las adendas están subestimadas | **Confirmado, con corrección numérica** | Se adopta el detalle, pero el total es **147–152 h (nominal 150)**, no 153: el máximo del detalle es 152. Ver §3 |
| **M2 a F5/F6** | **Aceptado, con una precisión** | La captura de `r_multiple`, `regime_json`, `strategy_config_id` (F5b) y `mae`/`mfe` (F6b) se implementa **antes del paper**. Ver §2 |
| **C4: 5 % alerta / 10 % kill switch** | **Aceptado** | Se adopta el esquema de dos niveles. Ver §4 |
| **C9: el nocional depende del timeframe** | **Aceptado y cuantificado** | Medido con velas reales; el riesgo efectivo va de 0,90 % (diario) a 0,23 % (60m). Ver §4 |
| **D1: aprobar el rebuild ya** | **Aceptado, con evidencia** | La base está vacía (0 decisiones, 0 órdenes, 0 fills, 0 trades): el rebuild no puede perder nada. Ver §5 |
| D3–D6: gates, DB por campaña, copy solo paper, contrato versionado | **Aceptados** | Quedan como recomendaciones cerradas, a la espera de tu confirmación formal |
| **Pendiente: timeframe** | **Resuelto con medición** | Se midió la cadencia real en 4 configuraciones; el timeframe no es un detalle: decide si los gates son alcanzables. Ver §6 |

---

## 2. El defecto de orden que encontró la revisión (M2 → F5/F6)

**Lo que la revisión dice, y es correcto:** el paper arranca al cerrar F6, pero la captura de
`r_multiple`, MAE, MFE, `regime_json` y `strategy_config_id` estaba en M2, dentro de F10. Los
trades de los primeros días de paper se registrarían incompletos, y son justo los datos que F10
después quiere analizar.

**La precisión que agrega esta respuesta:** el problema no era solo *cuándo* se implementaba M2,
sino que la **`closeTrade()` del F1 escribiera las columnas sin llenarlas**. Si la función existía
desde F1 pero los campos quedaban en `NULL` hasta F10, el hueco era el mismo. Por eso la corrección
es doble:

| Dónde | Qué | Horas |
|---|---|---|
| **F1** | `closeTrade()` escribe desde el primer trade `r_multiple`, `risk_amount`, `strategy_config_id` y `regime_json` (ATR%, tendencia, volatilidad relativa a la entrada) — no dependen del feed de ticks | — |
| **F5b** | La ruta de salida del executor llama a `closeTrade()` con el fill real: `r_multiple = pnl_real / riesgo_planificado` | 2 h |
| **F6b** | El ticker acumula `high`/`low` de cada tick mientras hay posición y los entrega como `mae`/`mfe` | 1 h |
| **F10** | M2 deja de ser implementación: F10 **consume** los datos. Se queda con el backfill opcional desde `ticks` (append-only, 90 días) para el caso de un paper ya arrancado antes de este cambio, que marca `reconstructed = 1`; si los ticks ya no están, el trade cuenta para PnL pero **no** entra en las métricas de calidad | 0 h |

**Impacto en las horas:** F5 pasa de 12 a 14 h, F6 de 12 a 13 h y F10 baja de 18–19 a **15–16 h**.
El total no crece: la tarea se movió, no se duplicó.

**Nota sobre el alcance:** la revisión dice "las columnas ya existen desde F1 con la migración 0002".
Correcto, pero la migración 0002 **no se ha aplicado** (sigue propuesta): las columnas existen en el
esquema propuesto, no en la base real. Por eso D1 —aplicar el rebuild antes del primer dato— es la
decisión que hace que este orden sea ejecutable.

---

## 3. Corrección numérica a la revisión: las horas

La revisión propone pasar de ~146 h a **~153 h nominales**. Con las tareas nuevas de la
instrucción (S1b, recolector, bootstrap por bloques) el total recalculado es **154–161 h (nominal
158)**:

| | F7b | F10 | F1 | Total |
|---|---|---|---|---|
| Cabeceras de las adendas | 22–28 | 14–18 | 12 | 140–150 (nominal 146) |
| Detalle de las adendas + M2 movida | **25–29** | **15–16** | 12 | 147–152 (nominal 150) |
| **+ S1b (importador Binance Vision)** | **+3–4** | — | — | — |
| **+ Recolector de velas** | — | — | **+2** | — |
| **+ Bootstrap por bloques diarios** | — | **+2–3** | — | — |
| **Total recalculado** | **28–33** | **17–19** | **14** | **154–161 (nominal 158)** |

**El 153 h es el techo del rango, no el nominal.** Con el detalle y M2 movida, el nominal queda en
**~150 h** y el rango en **147–152 h**. El plan, el informe y el README usan estos valores. La
diferencia es de 3 h sobre 150: no cambia el cronograma, pero evita pasar un número de techo como
si fuera el central.

Lo que **sí** acepto de la revisión es el criterio: **planificar con el detalle, no con la
cabecera**. Antes usaba las cabeceras; ahora el total se calcula sumando tareas.

---

## 4. C4 y C9: el razonamiento estadístico y su cuantificación

La revisión propone separar el drawdown en **5 % alerta + 10 % kill switch**, con este argumento:
con 1 % de riesgo por trade, 5 % son solo cinco pérdidas seguidas, algo normal por azar; con kill
switch en 5 % y reset manual, el bot se detendría seguido y cortaría la muestra.

**Es un argumento correcto y lo incorporé.** El prompt dice 5 % y la adenda dice 10 %: el esquema
de dos niveles no elige entre ellos, **les da a cada uno su función** — 5 % es el umbral del prompt
(avisa y frena el riesgo) y 10 % el de la adenda (detiene el bot). Y evita el modo de falla más caro
del proyecto: un kill switch que se dispara por azar y deja la muestra con 12 trades, imposibilitando
`RESPALDADO`.

Sobre C9, la revisión dice que el tope de nocional depende del timeframe y que con velas diarias
el tope de 10 % "apenas recorta". **Confirmado con medición** (detalle en §6): con diario, el stop
de 2 ATR es del 13,2 % del precio, así que el tamaño natural es ~7,6 % del equity y el tope de 10 %
casi no toca; con 60m el stop es de 1,69 % y el tope de 10 % recorta fuerte.

El dato que faltaba en la revisión, y que cambia la recomendación:

| Timeframe | Riesgo efectivo con tope 10 % | Con tope 50 % |
|---|---:|---:|
| 1d (stop 13,17 %) | 0,90 % | 1,03 % |
| 60m (stop 1,69 %) | 0,23 % | 0,89 % |

El tope de 50 % en 60m **no es una opción**: el nocional medio sube a 41 % por operación y con 3
posiciones simultáneas la exposición llega a 123 % del equity, incompatible con
`MAX_EXPOSURE_PCT=30`. Por eso la recomendación es **60m + tope 10 % + exposición 30 %**: riesgo
real 0,23 % por trade y ~0,7 % por evento de portfolio, coherente con un kill switch en 10 % que
 Tardaría ~43 pérdidas seguidas en tocar.

---

## 5. D1: aprobar el rebuild de `decisions` antes del primer dato

La revisión recomienda aprobarlo y hacerlo ya, porque "la tabla casi seguro está vacía". **Lo
verifiqué en la base real** en vez de suponerlo:

```
decisions: 0    trades: 0    orders: 0    fills: 0    runs: 0    ticks: 0
```

Está vacía. El rebuild no puede perder datos, así que la objeción original ("requiere backup y
ventana sin bot") baja de riesgo a un trámite: **backup + test de migración**, sin ventana de
parada. La migración 0002 ya está validada **18/18** sobre una copia con datos.

Se mantiene, igual, el orden correcto: **aplicar 0002 en F1, no antes**, porque `db.mjs` todavía
solo conoce la v1 (`SCHEMA_VERSION = 1`) y el runner de migraciones es una de las tareas de F1.

---

## 6. La variable que quedó abierta: timeframe y universo (resuelta con backtest)

La revisión dejó un pendiente: *"Timeframe de operación (diario o intradía). Cierra los puntos C4 y
C9: fija el tope de nocional, el kill switch y cuánto tardará la muestra en llegar a 100 trades."*

La instrucción reformula D3: **no se fija el timeframe todavía**. Se decide con un backtest
comparativo de 60m y 1d (costo real, walk-forward, registro de variantes en `experiments`). Mientras
tanto, el banco de pruebas de ingeniería (F1 a F8) corre en 60m, 15 símbolos, tope 10 %, y esos
trades se marcan con `strategy_configs.status = 'engineering'` (no cuentan para `RESPALDADO`).

**Medí la cadencia real** sobre velas de LinkCharts (15 símbolos cripto, 1000 velas por intervalo,
estrategia marcador, ATR(14), stop 2 ATR, TP 2R, salida bajo SMA50, costos de LinkCharts):

| Configuración | trades/día | días para 30 | días para 100 | riesgo efectivo (tope 10 %) |
|---|---:|---:|---:|---:|
| **60m · 15 símbolos** | **4,54** | **7** | **22** | 0,23 % |
| 60m · 2 símbolos | 0,53 | 57 | 189 | 0,16–0,20 % |
| 1d · 15 símbolos | 0,28 | 107 | 356 | 0,90 % |
| 1d · 2 símbolos | 0,04 | ~790 | ~2.600 | 0,67–0,91 % |

**Conclusiones:**

1. Con el perfil por defecto (diario, 2 símbolos) los gates son inalcanzables: 30 trades piden ~2
   años. Con 15 símbolos y diario, 100 trades piden ~12 meses. **(Hallazgo H14 del informe)**
2. Con 60m y 15 símbolos, los gates son alcanzables: 30 trades en ~7 días, 100 en ~22.
3. Con Binance Vision (S1b), el 60m también tendrá años de historia, desapareciendo la ventaja de
   historia del diario. Sigue vigente el **costo relativo por trade**: ~0,18 R en 60m vs ~0,02 R en
   diario. La decisión de timeframe queda para el backtest comparativo (D3), no para la medición
   del paper.

También apareció **C23**: `/api/chart` no acepta `from`/`to`/`range`; la ventana se desliza.
`candles_cache` pasa a ser la definición del dataset, y cada simulación referencia su
`result_hash`.

**Lo que esto NO resuelve:** el timeframe es una decisión económica, no técnica. D3 queda abierta
para tu confirmación.

---

## 7. Estado final y qué falta

**Aplicado en el proyecto:**

| Archivo | Cambio |
|---|---|
| [`PLAN-PROGRAMACION.md`](./PLAN-PROGRAMACION.md) | Mapa y horas a **154–161 h (nominal 158)**; tareas **F5b** y **F6b**; **M2** sale de F10; **S1b** (importador Binance Vision), **recolector de velas**, **prueba de sensibilidad de costos**, **copy trading sin fuente real**; **C4** en dos niveles; **C9** con medición; **C22** y **C23** nuevos; **C24–C28** (backtest como fuente, D3 reformulada, status='engineering', equivalencias de símbolos, tamaño de bloque); §4.1 con tabla de cadencia; decisiones como tabla de estado; riesgos ampliados |
| [`INFORME-FACTIBILIDAD.md`](./INFORME-FACTIBILIDAD.md) | **H14** (gates inalcanzables), **H15** (historial deslizante) y **H16** (backtest como fuente, no prueba de ventaja) nuevos; horas y cronograma actualizados |
| [`ARQUITECTURA-DB.md`](./ARQUITECTURA-DB.md) | Nota de timing de captura (F5b/F6b); niveles de drawdown en `risk_events`/`kill_switch`; `strategy_configs.status` con `'engineering'`; bootstrap por bloques en `strategy_confidence`; invariante de engineering excluido de confianza |
| [`CONFLICTOS-Y-DECISIONES.md`](./CONFLICTOS-Y-DECISIONES.md) | D1–D8 marcadas con respuestas del agente; D3 y D4 reformuladas; conflictos C24–C28 nuevos; 23 conflictos en total |
| [`FUENTES-DATOS-BACKTEST.md`](./FUENTES-DATOS-BACKTEST.md) | **Nuevo**: anexo con Binance Vision como fuente principal de backtest, CryptoDataDownload para verificación cruzada, cuidados al importar, tarea S1b con criterios de aceptación |
| [`.env.example`](../.env.example) | `RESPALDADO_MIN_DAYS=60`, `RESPALDADO_MIN_TRADES=100`, `CANDLE_COLLECTOR=true`, `BOOTSTRAP_BLOCK_SIZE=1`, `INTERVAL=60m`, universo de 15 símbolos, `MAX_DRAWDOWN_ALERT_PCT=5` + `MAX_DRAWDOWN_PCT=10` |
| `db/migrations/0002_f7b_f10.sql` | **Sin cambios aplicados**; se agregó `'engineering'` al CHECK de `strategy_configs.status` (C26). Sigue **propuesta y no aplicada** |

**Sin tocar:** `src/` (cero código nuevo), LinkCharts (dependencia externa de solo lectura), la base
real (sigue en **v1, 22 tablas**, `integrity_check ok`, 6/6 tests en verde).

**Lo que falta de vos:** confirmar **D1–D8** de la hoja de decisiones. Con D1 (rebuild) y D3
(timeframe) confirmadas, F1 arranca sin ninguna decisión pendiente: el resto ya tiene propuesta
documentada.
