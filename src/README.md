# `src/` — estructura a implementar por etapas

La base local ya está operativa (`db/`). El código del bot se agrega en este árbol, siguiendo
la estructura del prompt y de las adendas:

```
src/
  linkcharts/
    config.mjs        # baseUrl, token, timeouts, CONTRACT_VERSION = 1
    client.mjs        # HTTP + errores tipados + backoff + assertContract()
    errors.mjs        # clasificación y retryableRead/Write
  contract/
    v1.json           # descriptor versionado del contrato (adenda §7.2)
  strategy/
    types.mjs         # Signal, MarketData (action: open_long|open_short|close|hold)
    config.mjs        # universo, timeframe, reglas, slAtrMultiplier, tpRiskReward
    default.mjs       # estrategia marcador: SMA50 + ruptura 20 + ATR 2 + RR 2
    indicators.mjs    # SMA, máximo móvil (ATR llega de la API)
    signals.mjs       # evaluate(market, account, positions) -> Signal[] (pura)
  risk/
    sizing.mjs        # ATR -> stop, costo real, tope de nocional, redondeo al step
    guard.mjs         # risk_gate: límites, kill switch, no-flip, exposición
    exposure.mjs      # nocionales y equity por moneda
    confidence-multiplier.mjs  # F10: multiplicador <= 1 por estado
  execution/
    executor.mjs      # valida Signal, solo market, dedupe/idempotencia
    reconcile.mjs     # estado remoto vs DB, OCO, posiciones sin OCO
    ticker.mjs        # feed, watchdog, heartbeat
  sim/
    broker.mjs        # SimBroker: misma interfaz que el cliente HTTP
    feed.mjs          # ReplayFeed: velas -> ticks (price, high, low)
    clock.mjs         # SimClock inyectable
    runner.mjs        # corre una simulación, DB de campaña, hash determinista
    splits.mjs        # walk-forward: ajuste / validación
    report.mjs        # métricas, línea base y n
  copy/
    source.mjs        # operación externa -> Signal
    import.mjs        # CSV con validación y row_hash
    model.mjs         # latencia, modos follow_stop / own_atr
    report.mjs        # reportado vs. copiado
  monitoring/
    decisions.mjs     # persistencia de decisiones (SQLite + espejo JSONL)
    metrics.mjs       # snapshots, rollup diario, gate PAPER_OK
    confidence.mjs    # bootstrap/Wilson, estados y alertas (F10)
    report.mjs        # reportes diario y semanal
    alerts.mjs        # log + webhook
  storage/
    repo.mjs          # DAO sobre db/db.mjs (una sola conexión escritora)
    ids.mjs           # UUID, hashes, clave de dedupe
  orchestrator.mjs    # arranque, ciclos de tick y decisión, kill switch, SIGINT
  app.mjs             # entrypoint CLI
tests/
  unit/
  integration/
  sim/
  copy/
```

Regla de dependencias: `strategy → (nada)`; `execution → risk → strategy`; `linkcharts` no
importa nada del dominio; `storage` no importa `linkcharts`; `sim` y `copy` implementan las mismas
interfaces que `linkcharts`/`strategy` y no agregan caminos especiales.

Las etapas y sus entregables están en [`../docs/PLAN-PROGRAMACION.md`](../docs/PLAN-PROGRAMACION.md).
