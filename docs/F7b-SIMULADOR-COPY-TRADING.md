# F7b · Simulador, replay y copy trading

Etapa nueva para `PLAN-PROGRAMACION.md`. Va después de F5 (executor) y F6 (ticker) y antes de F10 (memoria y confianza). **Estimación: 22 a 28 h** (simulador y replay 14 a 18 h, copy trading 8 a 10 h).

> Material de ingeniería y estudio. Un resultado simulado no demuestra rentabilidad: no modela liquidez, rechazos ni latencia reales, y con muchas variantes probadas alguna funcionará por azar.

---

## 1. Objetivo

1. Poder probar la estrategia sobre historial de velas **sin esperar semanas de paper**, usando el **mismo código** del bot (no un segundo bot de backtest).
2. Aceptar señales de fuentes externas (copy trading) como una fuente más de `Signal`, sometidas al mismo `risk_gate`, dimensionamiento y simulador.
3. Producir evidencia comparable (por versión de estrategia y por fuente) que luego alimente las métricas de confianza de F10.

## 2. Principios

- **Mismo código, otro broker.** El bot habla con una interfaz (`order`, `tick`, `state`, `metrics`). Hay dos implementaciones: el cliente HTTP de LinkCharts y `SimBroker`. El resto del bot no sabe cuál usa.
- **Reloj y feed inyectados.** En simulación el tiempo lo controla el replay, nunca el sistema operativo.
- **Aislamiento.** Cada corrida escribe en su **propia DB** con `source = 'backtest'`. Nunca en la DB de paper.
- **Determinismo.** Mismos datos y misma configuración producen exactamente los mismos trades (se comprueba con un hash).
- **Pesimismo ante la duda.** Donde las velas no permiten saber qué pasó, se asume el peor caso y se documenta.
- **Los costos son los de LinkCharts**, no los de la fuente copiada.

## 3. Arquitectura

```
candles_cache (DB) → ReplayFeed → SimClock
                         ↓
  estrategia / copy_source → Signal → risk_gate → executor → SimBroker
                                                         ↓
                                          DB de la corrida (source='backtest')
```

```
src/sim/
  broker.mjs        # SimBroker: misma interfaz que el cliente HTTP
  feed.mjs          # ReplayFeed: velas → ticks (price, high, low)
  clock.mjs         # SimClock inyectable
  runner.mjs        # corre una simulación completa, DB propia
  splits.mjs        # walk-forward: tramo de ajuste y tramo de validación
  report.mjs        # métricas y comparación con línea base
src/copy/
  source.mjs        # adaptador: operaciones externas → Signal
  import.mjs        # importador CSV con validación
  model.mjs         # retraso, modos de dimensionamiento
  report.mjs        # reportado vs. copiado
```

## 4. Parte 1 · Simulador y replay (14 a 18 h)

### S1 · Caché de velas (2 h)

- Tabla `candles_cache` (`symbol`, `interval`, `time`, `open`, `high`, `low`, `close`, `volume`, `source`, `fetched_at`), clave única por `symbol, interval, time`.
- Carga idempotente desde `/api/chart`. Una corrida usa solo la caché, así es repetible.
- Registrar la profundidad real obtenida; la API limita cuánto historial entrega y eso acota el número de trades.

### S2 · `SimBroker` (5 a 6 h)

Reproduce el comportamiento ya verificado de LinkCharts:

- `market` llena a `entryPrice ± slippage` en contra, también en la entrada.
- Comisión en cada fill: `fillPrice × qty × commission/100`.
- SL se ejecuta con slippage en contra; TP al **precio del tick** si el mercado lo superó (no al del límite).
- OCO: al llenarse una pata, la hermana queda `cancelled`; al quedar la posición en 0 se cancelan las pendientes.
- Posición neta por símbolo, `avg` (con fees) y `avgRaw`; `realized` ya neto de comisión.
- `buy` sin saldo suficiente → error equivalente al 400. `sell` sin posición se acepta (short), igual que el servidor.
- `state` y `metrics` con la misma forma que la API (incluido `tradeHistory` con `reason`).

### S3 · Replay y reloj (3 h)

- Una vela produce un tick con `price = close`, `high`, `low` de esa vela.
- **Regla intra-vela pesimista:** si en una misma vela se tocan SL y TP, se asume que el SL se activó primero.
- **Gaps:** si la apertura de la vela ya supera el stop, el fill es a la apertura más slippage, no al precio del stop.
- La estrategia se evalúa solo con velas **cerradas** hasta el instante simulado.

### S4 · Prueba de paridad con LinkCharts real (3 h)

El simulador solo es confiable si coincide con el servidor.

- Escenarios ejecutados en una instancia descartable de LinkCharts y en `SimBroker`, comparando `fillPrice`, `commission`, `realized`, `balanceAfter` y estados de las órdenes: compra con TP tocado, compra con SL tocado, gap bajista, cierre manual con OCO pendientes, short, saldo insuficiente.
- Tolerancia: diferencia absoluta menor a 1e-6 en importes.
- Un fallo de paridad bloquea la etapa: no se usa el simulador hasta corregirlo.
- Revisar de paso la ecuación de sizing (H1): el denominador debe incluir el slippage de entrada. El test de paridad lo detecta: calcular `qty`, simular el SL y comparar la pérdida real con `R`.

### S5 · Runner y anti-sesgos (2 a 3 h)

- `runner.mjs` arma la corrida: DB nueva, `strategy_config_id`, rango de fechas, semilla, y guarda un hash del resultado.
- **Test de no look-ahead:** se alteran las velas posteriores al instante `t` y las señales hasta `t` no deben cambiar.
- **Test de determinismo:** dos corridas idénticas dan el mismo hash.
- `splits.mjs`: walk-forward simple (ajustar en un tramo, validar en el siguiente sin tocar parámetros).
- Cada variante probada se registra en `experiments`, para saber cuántas se han intentado.

### S6 · Reporte de simulación (1 a 2 h)

- Trades, R múltiplo, expectativa, win rate, profit factor, drawdown, días sin operar y rechazos por `reject_code`.
- Comparación con una línea base (buy and hold, o entradas aleatorias con los mismos stops y costos).
- Siempre muestra **n** de trades. Con menos de 30, el estado es "datos insuficientes".

## 5. Parte 2 · Copy trading (8 a 10 h)

Una fuente externa es un generador de `Signal` más. No tiene camino especial: pasa por `risk_gate`, dimensionamiento y `SimBroker`.

### C1 · Formato de importación y validación (2 h)

CSV mínimo por operación: `source`, `published_at`, `executed_at`, `symbol`, `side`, `entry_price`, `exit_price`, `qty`, `sl` (opcional), `tp` (opcional), `commission` (opcional).

- `published_at` es el momento en que la señal fue **pública**. Si solo existe la hora de ejecución, el registro se marca `timing = executed_only`: sirve para explorar pero **no** para validar, porque está sesgado por conocer el futuro.
- Se descarta lo que no traiga fechas de entrada y salida, precios y tamaño. Cada fuente guarda su procedencia y una nota de cómo se obtuvo.
- Importar dos veces el mismo archivo no duplica registros (clave natural + hash de fila).

### C2 · Modelo de copia (3 h)

- **Retraso:** el precio de entrada es la apertura de la primera vela posterior a `published_at + latencia`. La latencia es un parámetro (por defecto, una vela).
- **Costos:** comisión y slippage de LinkCharts, nunca los de la fuente.
- **Dos modos de tamaño:** `follow_stop` (usa el SL de la fuente y calcula `qty` por riesgo) y `own_atr` (usa solo la entrada de la fuente y tu stop por ATR). El segundo ya no es "copiar": mide la calidad de las entradas, y el reporte debe decirlo.
- Se aplica el universo permitido: un símbolo fuera del universo se rechaza con motivo.

### C3 · Paso por el risk gate (1 h)

- Toda señal copiada se valida igual que una propia. Los rechazos quedan en `decisions` con `reject_code` y la fuente en `inputs_json`.
- Copiar nunca puede saltarse kill switch, topes de nocional, límite de posiciones ni la prohibición de shorts.

### C4 · Reporte "reportado vs. copiado" (2 h)

Por fuente: P&L y R que la fuente declara contra lo que se habría obtenido copiando, con la diferencia descompuesta en retraso, costos y rechazos del gate. Incluye n, expectativa en R y estado de confianza.

### C5 · Validación hacia adelante (1 a 2 h)

- Registrar cuántas fuentes se evaluaron: cuantas más se prueban, más probable es que una destaque por azar.
- Una fuente que brilló en historial entra en **modo sombra** sobre señales nuevas, que no vio la selección, y solo después se le asigna confianza.
- Con historial cerrado y sin señales en tiempo real no hay validación hacia adelante posible: esa fuente queda como "solo exploración".

## 6. Cambios en la base (migración aditiva)

Coordinar la numeración con la migración de F10 (pueden ir juntas o en dos pasos).

| Objeto | Propósito |
| --- | --- |
| `candles_cache` | Velas históricas para replays repetibles |
| `sim_runs` | Una fila por simulación: configuración, rango, semilla, latencia, hash del resultado |
| `external_sources` | Nombre, procedencia, tipo de acceso (`realtime`, `closed_history`), fecha de alta |
| `external_signals` | Operaciones importadas: `published_at`, `executed_at`, `timing`, campos del CSV, hash de fila |
| `trades.source` | Valores `own_paper`, `backtest`, `external:<nombre>`, para no mezclar estadísticas |

## 7. Criterios de aceptación

- [ ] `SimBroker` y el cliente HTTP cumplen la misma interfaz; el bot corre sin cambios contra ambos.
- [ ] La prueba de paridad pasa en los seis escenarios con tolerancia menor a 1e-6.
- [ ] Test de no look-ahead: alterar velas futuras no cambia las señales previas.
- [ ] Test de determinismo: dos corridas idénticas dan el mismo hash.
- [ ] Regla pesimista intra-vela y manejo de gaps con tests numéricos.
- [ ] Cada simulación usa una DB propia; ningún test escribe en la DB de paper.
- [ ] Walk-forward ejecutable y cada variante probada queda en `experiments`.
- [ ] El reporte muestra siempre n y marca "datos insuficientes" con menos de 30 trades.
- [ ] Importar dos veces el mismo CSV no duplica registros.
- [ ] Un registro con `timing = executed_only` se excluye de la validación.
- [ ] Una señal copiada pasa por `risk_gate`; un test fuerza cada límite y comprueba el rechazo.
- [ ] Los costos aplicados son los de LinkCharts, no los de la fuente (test).
- [ ] El reporte "reportado vs. copiado" descompone la diferencia en retraso, costos y rechazos.

## 8. Limitaciones que se asumen

- Las velas no permiten conocer el orden de los hechos dentro de una vela; la regla pesimista es una aproximación.
- No hay modelo de liquidez, rechazos ni latencia reales, igual que en paper.
- La profundidad del historial de la API limita el número de trades simulables.
- Los historiales ajenos pueden estar recortados, maquillados o no ser ejecutables; la mayoría de las fuentes publicadas sufre sesgo de supervivencia.
- Copiar con dinero real es un problema distinto y queda fuera del alcance: la API solo expone paper trading.

## 9. Orden de implementación

S1 caché de velas → S2 `SimBroker` → S4 prueba de paridad (bloquea el avance) → S3 replay y reloj → S5 runner y tests de sesgo → S6 reporte → C1 importador → C2 modelo de copia → C3 risk gate → C4 reporte → C5 validación hacia adelante.
