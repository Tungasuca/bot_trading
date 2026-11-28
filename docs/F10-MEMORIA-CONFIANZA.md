# F10 · Memoria, confianza y corrección

Etapa nueva para `PLAN-PROGRAMACION.md`. Va después de F7b (simulador y copy trading) y F8 (régimen paper y gate). **Estimación: 14 a 18 h.** La antigua F9 (hardening y cierre) pasa a ser la última.

> Material de ingeniería y estudio. Una medida de confianza estadística reduce el riesgo de autoengaño, pero no garantiza resultados futuros.

---

## 1. Objetivo

Que el bot **acumule evidencia de su propia operación** (paper, simulación y fuentes externas), calcule **qué tan fiable es cada método** con intervalos y n, y use esa fiabilidad para **reducir riesgo automáticamente** cuando el método se deteriora. Cambiar un método es siempre una decisión humana.

## 2. Principios

- **Aprender es medir, no reescribirse solo.** El bot no modifica parámetros ni lógica por su cuenta.
- **Solo hacia menos riesgo.** La única acción automática es bajar el multiplicador de riesgo; nunca subirlo por encima de `RISK_PERCENT`.
- **Nada se mezcla.** Las estadísticas se calculan por `strategy_config_id` y por `source`. Paper, backtest y fuentes externas nunca comparten muestra.
- **El PnL es el del fill real** (`fills.realized`), y el R múltiplo se calcula contra el fill real, no contra el `entryPrice` de la señal (hallazgo H2).
- **Siempre se reporta n.** Un porcentaje de "confianza" sin intervalo ni n queda prohibido.
- **Reproducible.** El bootstrap usa semilla fija: los mismos datos dan el mismo informe.

## 3. Dependencias

- F7b: `trades.source`, `sim_runs`, `external_sources`, `candles_cache`, `SimBroker`.
- F5/F6: `fills`, `ticks` con `high` y `low` (para MAE y MFE).
- F8: `daily_stats` y `paper_gate`.
- Coordinar la numeración de migraciones con F7b (`trades.source` solo se agrega una vez).

## 4. Tareas

### M1 · Migración aditiva (2 h)

Nueva migración en `db/migrations/`, con `PRAGMA user_version` actualizado y su test.

- `trades`: `strategy_config_id`, `mae`, `mfe`, `regime_json` (y `source` si F7b no lo agregó).
- Tabla `strategy_confidence`: una fila por versión, fuente y fecha de cálculo, con `n`, `expectancy_r`, `exp_lo`, `exp_hi`, `win_rate`, `wr_lo`, `wr_hi`, `profit_factor`, `pf_lo`, `pf_hi`, `max_drawdown_pct`, `vs_baseline_p`, `state`, `risk_multiplier`, `reasons_json`.
- `decisions`: aceptar `status = 'shadow'` para el modo sombra y filas `hold` con sus entradas.
- Nada se renombra ni se borra: los errores se corrigen con filas nuevas.

### M2 · Captura al cerrar un trade (3 h)

Todo dentro de la única función `closeTrade()`:

- `r_multiple` = PnL neto del fill / riesgo inicial (`risk_amount`).
- `mae` y `mfe`: peor y mejor excursión del precio entre la entrada y la salida, calculadas con los `high` y `low` de los ticks guardados.
- `regime_json`: percentil de ATR y condición de tendencia al momento de la entrada.
- `strategy_config_id` copiado desde la decisión de entrada.

### M3 · Conciliación con `tradeHistory` (2 h)

- Importación periódica de `tradeHistory` de LinkCharts, conciliada por fecha, símbolo y precio, para detectar trades no registrados localmente.
- Idempotente: importar dos veces no duplica. Como `fills` guarda solo 200, la tarea corre con frecuencia suficiente.
- Las diferencias se registran en `reconciliations` y en `risk_events`.

### M4 · Módulo de confianza (4 h)

`src/monitoring/confidence.mjs`, funciones puras sobre una lista de trades:

- Expectativa en R con intervalo del 95 % por bootstrap (semilla fija, 5.000 remuestreos por defecto).
- Win rate con intervalo de Wilson.
- Profit factor con intervalo por bootstrap y drawdown máximo.
- Comparación con línea base (buy and hold, o entradas aleatorias con los mismos stops y costos) mediante prueba de permutación.
- Estados, con umbrales configurables:

| Estado | Condición |
| --- | --- |
| `INSUFICIENTE` | menos de 30 trades |
| `EN_OBSERVACION` | 30 a 99 trades, o límite inferior de la expectativa ≤ 0 |
| `RESPALDADO` | 100 o más trades, límite inferior de la expectativa > 0 y mejor que la línea base |
| `DETERIORO` | se activa alguna alerta de M5 |

- Salvedad que el reporte debe mostrar: los trades consecutivos no son independientes del todo, así que los intervalos son optimistas. Con 30 trades los intervalos serán muy anchos y "datos insuficientes" es un resultado correcto.

### M5 · Alertas de deterioro (2 h)

Cada alerta guarda sus cifras en `reasons_json` y en `alerts`:

- La expectativa de los últimos 30 trades cae por debajo del límite inferior del intervalo histórico.
- Racha de pérdidas cuya probabilidad, con el win rate histórico, es menor al 1 %.
- Drawdown actual mayor a 1,5 veces el máximo observado en simulación (`sim_runs`).
- Slippage o comisión reales mayores a los supuestos en la configuración.
- Cambio de régimen: percentil de ATR o condición de tendencia fuera del rango en que se obtuvo el historial.

### M6 · Multiplicador de riesgo en `RiskGuard` (2 h)

- Multiplicador por estado, aplicado sobre `RISK_PERCENT` y con tope duro en 1,0. Valores por defecto (configurables): `INSUFICIENTE` 0,5; `EN_OBSERVACION` 0,5; `RESPALDADO` 1,0; `DETERIORO` 0,25 o pausa.
- Se lee el último estado de `strategy_confidence`; si no hay dato, se usa el valor de `INSUFICIENTE`.
- Cada cambio de multiplicador queda en `risk_events` con el motivo.

### M7 · Modo sombra y cambio de versión (2 a 3 h)

- Una versión nueva es una fila nueva en `strategy_configs` (hash único). Corre en **sombra**: genera decisiones con `status = 'shadow'` que no se ejecutan, y se mide con las mismas métricas.
- Las filas sombra nunca entran en las estadísticas de la versión activa.
- Reemplazar la versión activa exige aprobación manual por CLI (`node scripts/db.mjs approve-config --id ... --by ...`), auditada en `kv_state` y `risk_events`.
- No existe código que cambie parámetros de la estrategia en ejecución.
- Cada variante probada se registra en `experiments`, para conocer cuántas se han intentado.

### M8 · Reporte semanal (1 h)

Por versión y por fuente: n, expectativa en R con intervalo, win rate con intervalo, profit factor, drawdown, estado, multiplicador y alertas activas. Debe aclarar la diferencia entre `PAPER_OK` (la ingeniería funciona) y `RESPALDADO` (la evidencia estadística respalda el método): una versión puede tener lo primero sin lo segundo.

## 5. Criterios de aceptación

- [ ] `closeTrade()` guarda `r_multiple`, `mae`, `mfe`, `regime_json` y `strategy_config_id`, con tests numéricos.
- [ ] Importar dos veces el mismo `tradeHistory` no duplica registros.
- [ ] Un trade externo o de backtest no altera las métricas de la estrategia propia (test).
- [ ] Con menos de 30 trades el estado es `INSUFICIENTE` y el multiplicador es 0,5 (test).
- [ ] Con datos sintéticos de expectativa claramente positiva y 100 o más trades, el estado llega a `RESPALDADO`; con expectativa nula, nunca (test).
- [ ] Cada alerta de deterioro tiene un test con datos sintéticos que la dispara.
- [ ] El multiplicador de riesgo nunca supera 1,0 y los cambios quedan en `risk_events` (test).
- [ ] El bootstrap es reproducible: misma entrada y semilla dan el mismo intervalo.
- [ ] Las filas con `status = 'shadow'` no entran en ninguna métrica de la versión activa (test).
- [ ] Reemplazar la versión activa solo es posible con aprobación manual auditada.
- [ ] El reporte semanal muestra siempre n y distingue `PAPER_OK` de `RESPALDADO`.

## 6. Riesgos y límites

| Riesgo | Mitigación |
| --- | --- |
| Muestras pequeñas dan intervalos anchos | Estados por n mínimo; reportar "datos insuficientes" |
| Sobreajuste al reajustar con datos recientes | Prohibido el auto-cambio; walk-forward de F7b; contar variantes en `experiments` |
| Bootstrap optimista por autocorrelación de trades | Documentarlo en el reporte; considerar bootstrap por bloques si hay racha de trades correlacionados |
| Bajar el riesgo por una racha normal | Alerta de racha basada en probabilidad, no en número fijo |
| Confundir `PAPER_OK` con edge | Aclaración obligatoria en el reporte |

## 7. Orden de implementación

M1 migración → M2 captura en `closeTrade()` → M3 conciliación → M4 confianza → M5 alertas → M6 multiplicador en `RiskGuard` → M7 modo sombra y aprobación → M8 reporte.

## 8. Cronograma resultante

| Etapa | Entregable | Horas |
| --- | --- | --: |
| F7b | Simulador, replay y copy trading | 22 a 28 |
| F8 | Régimen paper y gate `PAPER_OK` | 10 |
| F10 | Memoria, confianza y corrección | 14 a 18 |
| F9 | Hardening y cierre | 8 |

F10 puede desarrollarse mientras corre la ventana de 14 días de paper, porque trabaja sobre datos ya registrados.
