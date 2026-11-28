# bot_training

Proyecto en `/run/media/tunga/Contenidos/bot_trading` · el bot y su base se llaman `bot_training`.

Bot de **paper trading** sobre la API local de **LinkCharts** (contrato v1): cliente HTTP, capa de
señales, `RiskGuard` propio, ejecución idempotente y una **base SQLite local** de auditoría,
seguimiento y evaluación. Incluye simulador/replay, copy trading como fuente de señales y memoria
estadística con intervalos (adendas F7b y F10).

> ⚠️ Material de ingeniería y educación. No es asesoría financiera. La API de LinkCharts **solo
> expone paper trading**: no hay órdenes reales. Operar conlleva riesgo de pérdida total.

---

## Estado

| Ítem | Estado |
|---|---|
| Contrato LinkCharts v1 | ✅ verificado (17/17 en `api-check`, instancia descartable) |
| Base local SQLite | ✅ habilitada (22 tablas, 8 vistas, WAL, esquema **v1**) |
| Migración v2 (F7b + F10) | 📝 propuesta y validada en copia (18/18), **no aplicada** |
| Tests de la base | ✅ 6/6 (`node --test`) |
| Código del bot (`src/`) | ⏳ planificado en **12 etapas**, ~158 h (154–161) |

El plan completo, los hallazgos, las adendas y la arquitectura están en [`docs/`](docs/):

- [`INFORME-FACTIBILIDAD.md`](docs/INFORME-FACTIBILIDAD.md) — veredicto, evidencia, 16 hallazgos.
- [`PLAN-PROGRAMACION.md`](docs/PLAN-PROGRAMACION.md) — 12 etapas, 154–161 h, conflictos y decisiones.
- [`CONFLICTOS-Y-DECISIONES.md`](docs/CONFLICTOS-Y-DECISIONES.md) — hoja de trabajo: 23 conflictos, 8 decisiones por confirmar.
- [`REVISION-PLAN-Y-DECISIONES.md`](docs/REVISION-PLAN-Y-DECISIONES.md) — respuesta a la revisión del plan y qué se cambió.
- [`FUENTES-DATOS-BACKTEST.md`](docs/FUENTES-DATOS-BACKTEST.md) — Binance Vision y otras fuentes de datos para backtest.
- [`ARQUITECTURA-DB.md`](docs/ARQUITECTURA-DB.md) — diccionario, invariantes, retención y v2.
- [`TRAZABILIDAD-REQUISITOS.md`](docs/TRAZABILIDAD-REQUISITOS.md) — requisito → tabla → etapa.
- [`ADENDA-PROMPT-A-B-C.md`](docs/ADENDA-PROMPT-A-B-C.md) — criterios ampliados, `Signal`, memoria.
- [`F7b-SIMULADOR-COPY-TRADING.md`](docs/F7b-SIMULADOR-COPY-TRADING.md) — simulador, replay, copy.
- [`F10-MEMORIA-CONFIANZA.md`](docs/F10-MEMORIA-CONFIANZA.md) — confianza, deterioro y sombra.

### Orden de lectura sugerido

1. Informe §1 (veredicto) y §4 (los 13 hallazgos que cambian el diseño).
2. Plan §1 (mapa de etapas) y §4 (conflictos y decisiones pendientes).
3. Arquitectura de la DB §4 (diccionario) y §7 (flujo de escritura).
4. Adendas F7b y F10, que definen el alcance nuevo.
5. [`CONFLICTOS-Y-DECISIONES.md`](docs/CONFLICTOS-Y-DECISIONES.md), para responder lo que bloquea F1.
6. Trazabilidad, para verificar que ningún requisito quedó sin artefacto.

---

## Arranque rápido

Requiere **Node ≥ 22.5** (probado con 24.22.3). Sin `npm install`: no hay dependencias.

```bash
cd /run/media/tunga/Contenidos/bot_trading
npm run db:init      # crea/migra/siembra data/bot_training.db
npm run db:stats     # estado operativo
npm run db:check     # integrity_check + foreign_key_check
npm test             # 6 tests del esquema y las vistas
```

CLI útil:

```bash
npm run db:sql "SELECT * FROM v_decision_funnel"
npm run db:backup                                  # VACUUM INTO data/backup-*.db
npm run export:decisions                           # data/decisions.jsonl (derivado)
node scripts/db.mjs reset-kill --by "quien autoriza" --note "revisado"
```

Configuración: copiar `.env.example` a `.env` y ajustar. La base se muda con `BOT_DB_PATH`.

---

## Estructura

```
bot_trading/
├── db/
│   ├── schema.sql              # esquema v1: tablas, vistas, triggers
│   ├── migrations/
│   │   └── 0002_f7b_f10.sql    # v2 propuesta (F7b + F10), no aplicada
│   ├── db.mjs                  # apertura, migración, semillas
│   └── init.mjs                # npm run db:init
├── scripts/db.mjs              # CLI: stats, check, sql, backup, reset-kill, export
├── tests/db.test.mjs           # 6 tests: schema, FK/CHECK, append-only, vistas, gate
├── data/bot_training.db        # base local (no se versiona)
├── docs/                       # informe, plan, arquitectura, trazabilidad y 3 adendas
└── src/                        # código del bot (ver src/README.md y el plan)
```

La migración v2 está **propuesta**: `db.mjs` todavía conoce solo la v1. Aplicarla es la primera
tarea de F1, con backup previo y el test de migración. Ver `docs/PLAN-PROGRAMACION.md` §4.

---

## Decisiones de plataforma

- **Node.js 24, ESM, JavaScript con JSDoc.** El contrato y el cliente de referencia ya son JS;
  `node:sqlite`, `node:test`, `fetch` y `AbortController` vienen en el binario. Cero build, cero
  dependencias de runtime.
- **SQLite** en lugar de JSONL o Postgres: transaccional, consultable, portable, de un solo archivo.
  El JSONL del prompt se conserva como export derivado.
- **Sin framework HTTP**: el bot es un proceso CLI, no un servidor.
- **LinkCharts no se modifica**: es una dependencia externa con contrato congelado en v1.

---

## Reglas que el código debe respetar

1. La estrategia no hace HTTP; la ejecución valida y envía.
2. Solo órdenes `market` (la restricción ya está en la DB).
3. `entryPrice` = último tick fresco; el tick se envía en el mismo ciclo.
4. Nunca `PUT /api/risk/config` con `accountBalance`: es la caja viva.
5. PnL real = `fills.realized`, no el cálculo teórico.
6. Ante timeout: releer estado y reconciliar; **nunca** reenviar a ciegas.
7. Sin tick fresco no se abre; sin feed, alerta y evaluación de flatten.
8. Todo rechazo se persiste con `reject_code` y motivo.

---

## Próximo paso

**F1 · Persistencia** (`src/storage/repo.mjs`) y **F2 · Cliente + contrato**
(`src/linkcharts/client.mjs`). El detalle de tareas y aceptación está en
[`docs/PLAN-PROGRAMACION.md`](docs/PLAN-PROGRAMACION.md).
