// src/collect-candles.mjs — entry point para `npm run collect`.
// Descarga velas de /api/chart para cada símbolo de UNIVERSE y cada
// intervalo configurado, y las guarda en candles_cache con source='linkcharts:<proveedor>'.
//
// Uso:
//   npm run collect
//
// Requisitos:
//   - UNIVERSE definida en .env (lista de símbolos separados por coma)
//   - LinkCharts corriendo en LINKCHARTS_URL

import { createClient } from "./linkcharts/client.mjs";
import { collectCandles } from "./linkcharts/candle-collector.mjs";
import { initDb } from "../db/db.mjs";
import { upsertCandles } from "./storage/repo.mjs";
import { UNIVERSE } from "./linkcharts/config.mjs";

const INTERVALS = ["60m", "1d"];

async function main() {
  // UNIVERSE ya validado al importar config.mjs
  const symbols = UNIVERSE;

  const db = initDb().db;
  const client = createClient();

  let totalGuardadas = 0;
  let totalDescartadas = 0;
  let totalFallidos = 0;
  const fallidosPorSimbolo = [];

  try {
    for (const symbol of symbols) {
      for (const interval of INTERVALS) {
        const result = await collectCandles(db, client, upsertCandles, {
          symbols: [symbol],
          interval,
        });
        totalGuardadas += result.guardadas;
        totalDescartadas += result.descartadas;
        totalFallidos += result.fallidos.length;
        result.fallidos.forEach((f) => fallidosPorSimbolo.push({ symbol, interval, ...f }));
        console.log(`${symbol} ${interval}: guardadas=${result.guardadas}, descartadas=${result.descartadas}, fallidos=${result.fallidos.length}`);
      }
    }
    console.log(`\nTotal: guardadas=${totalGuardadas}, descartadas=${totalDescartadas}, fallidos=${totalFallidos}`);
    if (fallidosPorSimbolo.length > 0) {
      console.log("\nFallidos:");
      for (const f of fallidosPorSimbolo) {
        console.log(`  ${f.symbol} ${f.interval}: ${f.error}`);
      }
    }
  } finally {
    db.close();
  }

  // Salir con código distinto de 0 solo si TODOS fallaron (ninguna vela guardada y hay fallos)
  if (totalGuardadas === 0 && totalFallidos > 0) {
    process.exit(1);
  }
}

// Solo ejecutar main() si este archivo es el entry point (no cuando se importa)
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("ERROR:", err.message);
    process.exit(1);
  });
}

export { main };
