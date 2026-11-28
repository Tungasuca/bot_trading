# Bot de trading: (criterios ampliados, capa de decisión, memoria y confianza
S
Complemento del `PROMPT-AGENTE-BOT.md`. Parte A reemplaza la sección 7. Parte B se agrega como secciones 8 a 14 (o va como prompt aparte para la capa de decisión).

**Supuestos por defecto (cámbialos cuando elijas tu estrategia):** solo paper trading, solo largos al inicio, solo órdenes `market`, timeframe `1d` con revisión de señales una vez por barra cerrada, universo pequeño (por ejemplo BTC-USD, ETH-USD). La estrategia es un marcador de posición: sirve para probar el sistema, no es una recomendación de inversión.

---

## PARTE A. Sección 7 ampliada: criterios de aceptación

Cada criterio debe ser verificable con un test, un log o una métrica. Se agrupan por capa.

### 7.1 Integración con LinkCharts (los criterios originales)

- [ ] `node tools/api-check.mjs` da 17/17 contra el LinkCharts local.
- [ ] El bot obtiene config, estado y métricas sin errores.
- [ ] Calcula stop con ATR y tamaño por % de riesgo vía API, con valores coherentes.
- [ ] Coloca una orden market con SL/TP y recibe `order` y `oco` con IDs.
- [ ] Un tick que cruza TP/SL genera `filled` y aparece en `tradeHistory` y en `/api/account/metrics`.
- [ ] Cierra una posición con orden opuesta y las OCO quedan `cancelled`.
- [ ] Base URL y token vienen de entorno; cero secretos hardcodeados.
- [ ] Cada orden, fill y cambio de estado de la cuenta deja un log claro, sin secretos.

### 7.2 Compatibilidad del contrato (LinkCharts modificado)

- [ ] Al arrancar, el bot llama a cada endpoint que usa y valida la presencia y el tipo de los campos esperados (`order.id`, `oco[].id`, `state.positions`, `atr`, etc.).
- [ ] Si falta un endpoint o un campo, el bot no opera: termina con un mensaje que nombra qué cambió.
- [ ] El contrato esperado vive en un único archivo versionado (`contract.json` o un esquema) y el bot registra su versión al iniciar.
- [ ] Los porcentajes se tratan como porcentajes: existe un test que confirma que `0.1` significa 0.1 %.

### 7.3 Separación decisión / ejecución

- [ ] La estrategia solo produce una `Signal` (ver Parte B) y no importa el cliente HTTP.
- [ ] La ejecución solo consume `Signal`, nunca calcula señales.
- [ ] Se puede cambiar la estrategia sin tocar `client`, `execution` ni `ticker`.
- [ ] Cada decisión, incluida la de **no operar**, queda registrada con símbolo, motivo, valores de los indicadores usados y marca de tiempo.

### 7.4 Límites de riesgo propios del bot (kill switch)

- [ ] Máximo de posiciones abiertas simultáneas (parámetro, por defecto 3).
- [ ] Exposición total máxima como % del saldo (por defecto 30 %).
- [ ] Nocional máximo por posición como % del saldo (por defecto 10 %). El tamaño se recorta a ese tope aunque el 1 % de riesgo dé más.
- [ ] Pérdida diaria máxima (por defecto 3 % del saldo del día): al alcanzarla no se abren posiciones hasta el día siguiente.
- [ ] Drawdown máximo (por defecto 10 %, medido con `/api/account/metrics`): al alcanzarlo, el bot cierra todo con órdenes opuestas, se apaga y exige reinicio manual.
- [ ] No se abre un `sell` sin posición salvo que `ALLOW_SHORT=true`. Nunca hay long y short simultáneos en el mismo símbolo.
- [ ] Existe un test que fuerza cada límite y comprueba que la orden no se envía.

### 7.5 Dependencia del tick y resiliencia

- [ ] Heartbeat: el bot registra el momento del último tick exitoso por símbolo.
- [ ] Si el último tick tiene más de N segundos (por defecto 3 veces `TICK_MS`), no se abren órdenes nuevas y se emite una alerta en el log.
- [ ] Los ticks envían `high` y `low` del intervalo transcurrido desde el tick anterior, no solo el último precio.
- [ ] Al reiniciar, el bot lee `/api/trading/state` y reconcilia posiciones y OCO abiertas **antes** de evaluar señales. Una posición sin OCO abierta genera alerta.
- [ ] Un test simula caída del feed de precios y comprueba que no se envían órdenes nuevas.

### 7.6 Idempotencia y errores

- [ ] Un 400 se registra y no se reintenta. Un 404/422 salta el símbolo.
- [ ] Test de timeout: el mock de LinkCharts procesa la orden pero no responde. El bot relee el estado, detecta el fill y **no reenvía**. El test comprueba que existe un solo fill.
- [ ] La verificación posterior a un timeout se hace antes de 200 fills nuevos, porque `fills` guarda solo los últimos 200. Como respaldo se compara también `positions` y `orders`.
- [ ] Existe un bloqueo por símbolo: no se procesan dos señales del mismo símbolo en paralelo.

### 7.7 Dimensionamiento realista

- [ ] El bot solo envía órdenes `market` (un test comprueba que `limit` es rechazado en la capa de ejecución).
- [ ] El tamaño se calcula contra el stop **ajustado por slippage y comisión**: `riesgo real ≈ distancia + slippage + comisión de entrada y salida`. El bot documenta si compensa o acepta la diferencia.
- [ ] La cantidad se redondea a la precisión definida por símbolo (decimales en cripto, lotes en acciones) y nunca queda en 0.
- [ ] Si `cantidad × precio` supera el saldo disponible, el bot recorta la cantidad antes de enviar y no espera el 400.
- [ ] Para acciones, se verifica `marketOpen` antes de operar. Se maneja la moneda (USD/INR) por símbolo.

### 7.8 Pruebas

- [ ] Tests unitarios de sizing, stop por ATR (long y short), redondeo, topes de nocional y cada límite del kill switch.
- [ ] Tests con un **mock** de LinkCharts para errores de red, 400, 502 y timeouts.
- [ ] Test de integración contra un LinkCharts de prueba con estado descartable (no existe endpoint de reset: arrancar una instancia nueva por corrida, o respaldar y restaurar el archivo de estado si LinkCharts lo persiste).
- [ ] Un modo `--dry-run` genera señales y decisiones pero no envía órdenes.
- [ ] Un backtest o replay simple sobre `/api/chart` corre la misma estrategia antes de pasar a paper en vivo.

### 7.9 Validación antes de confiar en el bot

- [ ] Mínimo de **30 días** (o 50 trades, lo que ocurra último) en paper con el bot sin intervención.
- [ ] Umbrales a revisar con `/api/account/metrics`: drawdown máximo ≤ 10 %, profit factor ≥ 1.3, ningún día fuera del límite de pérdida diaria, cero órdenes duplicadas, cero posiciones sin OCO.
- [ ] Informe semanal generado automáticamente: trades, win rate, profit factor, drawdown y decisiones de no operar con su motivo.
- [ ] Un resultado positivo en paper no garantiza resultado real: el paper trading no modela liquidez, rechazos ni latencia. Pasar a dinero real queda fuera del alcance de este documento.

---

## PARTE B. Prompt de la capa de decisión y gestión de riesgo del bot

Pega esta parte en el prompt del agente como secciones 8 a 14.

## 8. Objetivo de la capa de decisión

Implementa en el bot una capa que decide **si** operar, **qué** operar y **con qué parámetros**, y la deja separada de la ejecución del capítulo anterior. La capa de decisión no llama a LinkCharts directamente: recibe datos de mercado y de cuenta, y devuelve una señal.

## 9. Interfaz de señal (contrato interno)

```ts
type Signal = {
  symbol: string;
  action: "open_long" | "open_short" | "close" | "hold";
  slAtrMultiplier: number;   // p. ej. 2.0
  tpRiskReward: number;      // p. ej. 2.0 => TP a 2R
  riskPercent: number;       // p. ej. 1
  reason: string;            // texto legible
  inputs: Record<string, number | string>; // valores que justifican la decisión
  timestamp: number;
};
```

- `hold` es una decisión válida y también se registra.
- Una estrategia es una función pura `evaluate(marketData, accountState, positions) => Signal[]`, sin efectos secundarios ni acceso a red.
- La validación de la señal (campos, rangos, límites de riesgo) la hace una capa intermedia (`risk_gate`), no la estrategia.

## 10. Estrategia por defecto (marcador de posición para estudio)

Implementa **una** estrategia simple, parametrizable, solo para probar el sistema de punta a punta:

- Datos: velas `1d` desde `/api/chart` (solo barras **cerradas**; descarta la barra en curso).
- Tendencia: cierre > media móvil simple de 50 períodos.
- Disparador: cierre supera el máximo de los últimos 20 días (ruptura).
- Entrada: `open_long` con `market`.
- Stop: `entry - ATR(14) * 2`.
- Take profit: `entry + (entry - stop) * 2` (relación 2:1 antes de costos).
- Salida anticipada: cierre por debajo de la media de 50 con posición abierta => `close`.
- Evaluación: una vez por barra cerrada, no en cada tick.
- Todos los números anteriores son parámetros de configuración, no constantes en el código.

Deja el módulo de estrategia con una interfaz tal que se pueda sustituir por otra (cruce de medias, reversión a la media, etc.) sin tocar el resto.

## 11. Risk gate (validación previa a la ejecución)

Toda señal pasa por `risk_gate` antes de ejecutarse. Rechaza (y registra el motivo) si:

1. el símbolo no está en el universo permitido;
2. hay una posición abierta o una orden en curso en ese símbolo;
3. se supera el máximo de posiciones, la exposición total o el nocional máximo por posición;
4. se alcanzó la pérdida diaria o el drawdown máximo (kill switch activo);
5. no hay ticks frescos para el símbolo;
6. `action` es corto y `ALLOW_SHORT` no está habilitado;
7. el SL no queda del lado correcto del precio de entrada, o la distancia al SL es menor que un mínimo (por ejemplo 0.5 ATR), para evitar tamaños enormes;
8. el mercado está cerrado (acciones).

Si pasa, calcula el tamaño con `POST /api/risk/calculate-position`, recorta por nocional y saldo, redondea y entrega la orden a `execution`.

## 12. Orquestación y ciclo de vida

1. **Arranque:** verificar contrato (7.2), leer config y estado, reconciliar posiciones y OCO, iniciar el heartbeat.
2. **Ciclo de tick** (cada `TICK_MS`): alimentar ticks con `high`/`low` del intervalo. Es independiente de la estrategia y no debe detenerse mientras haya posiciones u órdenes abiertas.
3. **Ciclo de decisión** (una vez por barra cerrada): evaluar la estrategia, pasar por `risk_gate`, ejecutar.
4. **Kill switch:** al activarse, cerrar posiciones con órdenes opuestas, seguir alimentando ticks hasta que todo quede en cero, y luego apagar.
5. **Apagado ordenado:** con `SIGINT`, no abrir posiciones nuevas, mantener el ciclo de tick hasta que las posiciones tengan OCO confirmadas, y dejar un resumen en el log.

## 13. Configuración (todo por entorno o archivo, nada hardcodeado)

```
LINKCHARTS_URL, LINKCHARTS_TOKEN
TICK_MS=3000
UNIVERSE=BTC-USD,ETH-USD
INTERVAL=1d
RISK_PERCENT=1
MAX_POSITIONS=3
MAX_EXPOSURE_PCT=30
MAX_NOTIONAL_PCT=10
DAILY_LOSS_LIMIT_PCT=3
MAX_DRAWDOWN_PCT=10
ALLOW_SHORT=false
DRY_RUN=true
SL_ATR_MULT=2
TP_RR=2
```

`DRY_RUN=true` por defecto: el bot solo opera tras activarlo explícitamente.

## 14. Estructura adicional sugerida

```
src/
  strategy/
    types.(js|py)         # Signal, MarketData
    default.(js|py)       # estrategia por defecto
    indicators.(js|py)    # SMA, máximo móvil (ATR viene de la API)
  risk_gate.(js|py)       # validación y recorte de tamaño
  orchestrator.(js|py)    # ciclos de tick y decisión, kill switch
  contract.(js|py)        # verificación de contrato al arrancar
  journal.(js|py)         # registro de decisiones y reporte semanal
tests/
  strategy.test.*
  risk_gate.test.*
  idempotency.test.*       # timeout sin duplicar órdenes
  killswitch.test.*
```

**Orden de implementación recomendado:** cliente y verificación de contrato → tick y reconciliación → ejecución y cierre → risk gate con tests → estrategia con `DRY_RUN` → replay sobre históricos → paper en vivo con el periodo de validación.

---

## PARTE C. Memoria, aprendizaje y confianza en el método

Se agrega como secciones 15 a 21 del prompt del agente.

## 15. Principio: aprender es medir, no reescribirse solo

El bot **no modifica por sí mismo** sus parámetros ni su estrategia. Acumula evidencia, calcula qué tan fiable es cada método y **propone** cambios; una persona los aprueba. Lo único que el bot ajusta solo es **reducir** riesgo cuando la evidencia se deteriora (sección 19).

## 16. Journal de operaciones (memoria propia)

Base local append-only (SQLite). Nada se borra ni se corrige: los errores se anotan en una fila nueva.

- `strategy_versions`: id, nombre, hash del código, parámetros (JSON), fecha de inicio. Todo trade y toda señal apuntan a una versión.
- `signals`: **todas**, incluidas `hold` y las rechazadas por `risk_gate` (con el motivo), más los valores de entrada (indicadores, ATR, régimen).
- `trades`: `source`, `strategy_version`, símbolo, lado, entrada, salida, cantidad, SL, TP, comisión, slippage real, P&L neto, `r_multiple` (P&L neto dividido entre el riesgo inicial), duración, MAE y MFE (peor y mejor excursión, calculadas con los `high`/`low` de los ticks), motivo de salida (`TP`, `SL`, `manual`, `kill_switch`) y etiquetas de régimen (percentil de ATR, tendencia sí/no).
- `equity_snapshots`: saldo y drawdown periódicos.
- Los trades propios se importan desde `tradeHistory` de LinkCharts y se concilian por fecha, símbolo y precio, sin duplicar. `fills` guarda solo 200, así que la importación corre con frecuencia.

## 17. Datos de otros bots

Se aceptan, pero **nunca se mezclan** con las estadísticas propias.

- Cada trade externo lleva `source = external:<nombre>`. Las métricas de confianza se calculan por fuente.
- Formato mínimo de importación (CSV): fecha y hora de entrada y salida, símbolo, lado, precio de entrada y salida, cantidad, comisión. Si falta algo de eso, se descarta el registro.
- Usos legítimos: generar hipótesis, comparar contra tu propio desempeño y alimentar un backtest. No sirven para demostrar que tu método funciona.
- Límites que el bot debe registrar: costos y slippage distintos a los tuyos, sesgo de supervivencia (solo se publican los bots que funcionaron), posible sobreajuste del bot original, y que no se sabe si esas operaciones fueron realmente ejecutables.

## 18. Confianza en el método (una medida estadística, no un sentimiento)

Se calcula **por `strategy_version`** a partir de sus trades propios (paper o backtest, por separado):

- Expectativa en R (media de `r_multiple`) con intervalo de confianza del 95 % por bootstrap.
- Win rate con intervalo de Wilson. Profit factor con su intervalo por bootstrap. Drawdown máximo.
- Comparación con una línea base: mismas entradas aleatorias o buy and hold, con los mismos costos y stops, mediante una prueba de permutación.
- Siempre se reporta **n** (número de trades). Un porcentaje de "confianza" sin intervalo ni n queda prohibido.

Estados de la estrategia:

| Estado | Condición |
| --- | --- |
| INSUFICIENTE | menos de 30 trades |
| EN OBSERVACIÓN | 30 a 99 trades, o límite inferior del intervalo de la expectativa ≤ 0 |
| RESPALDADO | 100 o más trades y límite inferior de la expectativa > 0 y mejor que la línea base |
| DETERIORO | se activa alguna alerta de la sección 19 |

Nota de honestidad: con 30 trades los intervalos serán muy anchos. Que el bot indique "datos insuficientes" es un resultado correcto.

## 19. Detección de deterioro y corrección

Alertas que pasan la estrategia a DETERIORO (todas se registran con sus cifras):

- La expectativa de los últimos 30 trades cae por debajo del límite inferior del intervalo histórico.
- Racha de pérdidas cuya probabilidad, con el win rate histórico, es menor al 1 %.
- Drawdown actual mayor a 1,5 veces el máximo observado en backtest.
- Slippage o comisión reales mayores a los supuestos.
- Cambio de régimen: el percentil de ATR o la condición de tendencia quedan fuera del rango en que se obtuvo el historial.

Acciones, **solo hacia menos riesgo**:

- Multiplicador de riesgo por estado (aplicado sobre `RISK_PERCENT`, con tope 1.0): INSUFICIENTE 0.5, EN OBSERVACIÓN 0.5, RESPALDADO 1.0, DETERIORO 0.25 o pausa. Los valores son parámetros.
- El bot nunca sube el riesgo por encima del configurado.
- Un cambio de parámetros o de lógica crea una **nueva `strategy_version`**. Corre primero en modo sombra (genera señales sin ejecutar) junto a la versión actual y se reemplaza solo con aprobación manual.

## 20. Cuidados contra el autoengaño

- Separar datos de ajuste y de validación (walk-forward). Prohibido optimizar con los mismos datos con que se evalúa.
- Congelar los parámetros durante cada periodo de evaluación.
- Registrar cuántas variantes se probaron: cuantas más pruebas, más probable que una funcione por azar.
- No borrar trades perdedores ni señales no ejecutadas.
- Un resultado en paper trading no incluye rechazos, liquidez ni latencia reales.

## 21. Criterios de aceptación de la Parte C

- [ ] El journal registra señales (incluidas `hold` y rechazos), trades y snapshots, vinculados a una `strategy_version`.
- [ ] Importar dos veces el mismo `tradeHistory` no duplica registros (test).
- [ ] Un CSV externo se importa con `source` propio y no altera las métricas de la estrategia propia (test).
- [ ] El reporte semanal muestra, por versión: n, expectativa en R con intervalo, win rate con intervalo, profit factor, drawdown y estado.
- [ ] Con menos de 30 trades el estado es INSUFICIENTE y el multiplicador es 0.5 (test).
- [ ] Cada alerta de deterioro tiene un test con datos sintéticos que la dispara.
- [ ] El multiplicador de riesgo nunca supera 1.0 (test).
- [ ] No existe código que cambie parámetros de la estrategia en ejecución sin crear una nueva versión.

**Orden de implementación:** esquema del journal e importación de `tradeHistory` → cálculo de R, MAE y MFE → métricas con intervalos → estados y multiplicador de riesgo → alertas de deterioro → importador de datos externos → modo sombra.
