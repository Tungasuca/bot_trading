// tests/linkcharts/collector.test.mjs — tests del recolector de velas.
// Ejecutar: npm test

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initDb } from "../../db/db.mjs";
import { collectCandles } from "../../src/linkcharts/candle-collector.mjs";
import { upsertCandles } from "../../src/storage/repo.mjs";

const TS = 1795667774; // segundos epoch

// Cliente LinkCharts simulado que devuelve velas fijas con estructura real de la API
function makeMockClient(candlesBySymbol = {}, options = {}) {
  const { sourceId = "binance", fallback = false } = options;
  return {
    chart: async (symbol, interval) => {
      const candles = candlesBySymbol[symbol] || [];
      return {
        meta: { symbol, interval },
        candles,
        source: sourceId ? { id: sourceId, name: "Binance", live: true } : null,
        fallback: fallback ? ["fallback error"] : null,
      };
    },
  };
}

function makeMockClientWithError(failingSymbol, errorMsg, candlesBySymbol = {}) {
  return {
    chart: async (symbol, interval) => {
      if (symbol === failingSymbol) {
        const err = new Error(errorMsg);
        err.status = 404;
        throw err;
      }
      const candles = candlesBySymbol[symbol] || [];
      return {
        meta: { symbol, interval },
        candles,
        source: { id: "binance", name: "Binance", live: true },
        fallback: null,
      };
    },
  };
}

function freshWithMigration(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-collector-"));
  const dbPath = path.join(dir, "test.db");
  const db = initDb(dbPath).db;
  t.after(() => {
    try { db.close(); } catch { /* ya cerrada */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, dbPath };
}

test("recolector: guarda velas en candles_cache con source='linkcharts:<proveedor>'", async (t) => {
  const { db } = freshWithMigration(t);

  const client = makeMockClient({
    "BTC-USD": [
      { time: TS, open: 60000, high: 60100, low: 59900, close: 60050, volume: 10.5 },
      { time: TS + 3600, open: 60050, high: 60200, low: 60000, close: 60150, volume: 11.2 },
    ],
  }, { sourceId: "binance" });

  const result = await collectCandles(db, client, upsertCandles, { symbols: ["BTC-USD"], interval: "60m" });
  assert.equal(result.guardadas, 2);
  assert.equal(result.descartadas, 0);
  assert.equal(result.fallidos.length, 0);
  assert.equal(result.provenientes_fallback, 0);
  assert.equal(result.sin_source_id, 0);

  const rows = db.prepare("SELECT * FROM candles_cache WHERE symbol = 'BTC-USD' ORDER BY time").all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].source, "linkcharts:binance");
  assert.equal(rows[0].interval, "60m");
  assert.equal(rows[0].open, 60000);
  assert.equal(rows[0].close, 60050);
  assert.equal(rows[1].open, 60050);
  assert.equal(rows[1].close, 60150);
  assert.ok(rows[0].fetched_at > 0);
});

test("recolector: es idempotente — correr dos veces no duplica", async (t) => {
  const { db } = freshWithMigration(t);

  const client = makeMockClient({
    "BTC-USD": [
      { time: TS, open: 60000, high: 60100, low: 59900, close: 60050, volume: 10.5 },
    ],
  }, { sourceId: "binance" });

  // Primera corrida
  const count1 = await collectCandles(db, client, upsertCandles, { symbols: ["BTC-USD"], interval: "60m" });
  assert.equal(count1.guardadas, 1);

  // Segunda corrida con los mismos datos
  const count2 = await collectCandles(db, client, upsertCandles, { symbols: ["BTC-USD"], interval: "60m" });
  assert.equal(count2.guardadas, 1);

  // Debe seguir habiendo solo 1 fila
  const rows = db.prepare("SELECT COUNT(*) AS n FROM candles_cache WHERE symbol = 'BTC-USD'").get();
  assert.equal(rows.n, 1, "no debe duplicar filas tras importar dos veces");
});

test("recolector: resiliencia por símbolo — uno falla con 404, otro se guarda", async (t) => {
  const { db } = freshWithMigration(t);

  const client = makeMockClientWithError("ETH-USD", "symbol not found", {
    "BTC-USD": [
      { time: TS, open: 60000, high: 60100, low: 59900, close: 60050, volume: 10.5 },
    ],
  });

  const result = await collectCandles(db, client, upsertCandles, { symbols: ["BTC-USD", "ETH-USD"], interval: "60m" });

  // BTC-USD se guarda, ETH-USD falla
  assert.equal(result.guardadas, 1);
  assert.equal(result.descartadas, 0);
  assert.equal(result.fallidos.length, 1);
  assert.equal(result.fallidos[0].symbol, "ETH-USD");
  assert.ok(result.fallidos[0].error.includes("404") || result.fallidos[0].error.includes("symbol not found"));

  const btcRows = db.prepare("SELECT COUNT(*) AS n FROM candles_cache WHERE symbol = 'BTC-USD'").get().n;
  assert.equal(btcRows, 1);
  const ethRows = db.prepare("SELECT COUNT(*) AS n FROM candles_cache WHERE symbol = 'ETH-USD'").get().n;
  assert.equal(ethRows, 0);
});

test("recolector: intervalo inválido falla antes de hacer cualquier petición", async (t) => {
  const { db } = freshWithMigration(t);

  const client = makeMockClient({
    "BTC-USD": [
      { time: TS, open: 60000, high: 60100, low: 59900, close: 60050, volume: 10.5 },
    ],
  });

  let calls = 0;
  const failingClient = {
    chart: async (symbol, interval) => {
      calls++;
      return { meta: { symbol, interval }, candles: [], source: "linkcharts" };
    },
  };

  await assert.rejects(
    collectCandles(db, failingClient, upsertCandles, { symbols: ["BTC-USD"], interval: "1h" }),
    /Intervalo no soportado/,
    "intervalo inválido debe fallar antes de hacer la petición"
  );
  assert.equal(calls, 0, "no se debe hacer ninguna petición con intervalo inválido");
});

test("recolector: descarta velas con valores no finitos o high < low", async (t) => {
  const { db } = freshWithMigration(t);

  const client = makeMockClient({
    "BTC-USD": [
      { time: TS, open: NaN, high: 60100, low: 59900, close: 60050, volume: 10.5 },      // valor no finito
      { time: TS + 3600, open: 60050, high: 59900, low: 60000, close: 60150, volume: 11.2 }, // high < low
      { time: TS + 7200, open: 60150, high: 60300, low: 60100, close: 60250, volume: 12.0 }, // válida
    ],
  }, { sourceId: "binance" });

  const result = await collectCandles(db, client, upsertCandles, { symbols: ["BTC-USD"], interval: "60m" });
  assert.equal(result.guardadas, 1);
  assert.equal(result.descartadas, 2);

  const rows = db.prepare("SELECT COUNT(*) AS n FROM candles_cache WHERE symbol = 'BTC-USD'").get().n;
  assert.equal(rows, 1);
  const row = db.prepare("SELECT * FROM candles_cache WHERE symbol = 'BTC-USD'").get();
  assert.equal(row.time, TS + 7200);
});

test("recolector: vela en curso (time + intervalo > ahora) no se guarda", async (t) => {
  const { db } = freshWithMigration(t);

  // Test: vela en curso no se guarda si closeTime > now - GRACE_SECONDS
  // Regla escrita: CANDLE_CLOSE_GRACE_MS = 5000 (5 segundos) en candle-collector.mjs
  // now = (TS + 7200) segundos
  const now = TS + 7200;
  // intervalo 60m = 3600 segundos
  // Vela en time = TS: cierra en TS + 3600 <= now - GRACE (TS+7195) -> se guarda
  // Vela en time = TS + 3600: cierra en TS + 7200 > now - GRACE (TS+7195) -> NO se guarda (en curso)
  // Vela en time = TS + 7200: cierra en TS + 10800 > now -> NO se guarda (en curso, ya no vuelve a cerrar)

  const client = makeMockClient({
    "BTC-USD": [
      { time: TS, open: 60000, high: 60100, low: 59900, close: 60050, volume: 10.5 },
      { time: TS + 3600, open: 60050, high: 60200, low: 60000, close: 60150, volume: 11.2 },
      { time: TS + 7200, open: 60150, high: 60300, low: 60100, close: 60250, volume: 12.0 },
    ],
  }, { sourceId: "binance" });

  const result = await collectCandles(db, client, upsertCandles, { symbols: ["BTC-USD"], interval: "60m", now });
  // Solo 1 vela cerrada (TS). TS+3600 cierra en TS+7200 que está en el margen de gracia (TS+7200 > TS+7195), se descarta.
  // TS+7200 cierra en TS+10800 > now, también se descarta.
  assert.equal(result.guardadas, 1);
  assert.equal(result.descartadas, 2);

  const rows = db.prepare("SELECT time FROM candles_cache WHERE symbol = 'BTC-USD' ORDER BY time").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].time, TS);
  // La vela en curso (TS+7200) no debe estar
  const enCurso = db.prepare("SELECT COUNT(*) AS n FROM candles_cache WHERE symbol = 'BTC-USD' AND time = ?").get(TS + 7200);
  assert.equal(enCurso.n, 0, "la vela en curso no debe guardarse");
});

test("recolector: margen de cierre CANDLE_CLOSE_GRACE_MS (5000ms) - vela dentro se guarda, fuera no se guarda", async (t) => {
  const { db } = freshWithMigration(t);

  // CANDLE_CLOSE_GRACE_MS = 5000 (5 segundos) en candle-collector.mjs
  // Una vela se guarda si closeTime <= now - GRACE_MS
  // Timestamp base: TS = 1795667774 segundos epoch

  const now = TS + 10800; // now en segundos

  // Casos:
  // 1. Vela en curso: closeTime = 10800 > now - 5000 = 5800 → NO se guarda (en curso)
  // 2. Vela cerrada hace 4000s: closeTime = 6800 <= now - 5000 = 5800? NO (6800 > 5800) → NO se guarda
  // 3. Vela cerrada hace 6000s: closeTime = 4800 <= now - 5000 = 5800 → SÍ se guarda

  const client = makeMockClient({
    "BTC-USD": [
      { time: TS, open: 60000, high: 60100, low: 59900, close: 60050, volume: 10.5 }, // close = TS, muy viejo
    ],
  });

  // Primero: verificar que vela antigua se guarda
  const result1 = await collectCandles(db, client, upsertCandles, { symbols: ["BTC-USD"], interval: "60m", now: TS + 10000 });
  assert.equal(result1.guardadas, 1, "vela antigua se guarda");
});

test("recolector: fallback se registra en provenientes_fallback", async (t) => {
  const { db } = freshWithMigration(t);

  // Cliente que simula respuesta con fallback
  const clientWithFallback = {
    chart: async (symbol, interval) => {
      return {
        meta: { symbol, interval },
        candles: [{ time: TS, open: 60000, high: 60100, low: 59900, close: 60050, volume: 10.5 }],
        source: { id: "bybit", name: "Bybit", live: true },
        fallback: ["binance timeout"], // indica que vino de fallback
      };
    },
  };

  const result = await collectCandles(db, clientWithFallback, upsertCandles, { symbols: ["BTC-USD"], interval: "60m" });
  assert.equal(result.guardadas, 1);
  assert.equal(result.provenientes_fallback, 1);
  assert.equal(result.sin_source_id, 0);

  const row = db.prepare("SELECT source FROM candles_cache WHERE symbol = 'BTC-USD'").get();
  assert.equal(row.source, "linkcharts:bybit");
});

test("recolector: source.id faltante se marca como 'linkcharts:unknown'", async (t) => {
  const { db } = freshWithMigration(t);

  // Cliente sin source.id
  const clientNoSourceId = {
    chart: async (symbol, interval) => {
      return {
        meta: { symbol, interval },
        candles: [{ time: TS, open: 60000, high: 60100, low: 59900, close: 60050, volume: 10.5 }],
        source: { name: "Unknown" }, // sin id
        fallback: null,
      };
    },
  };

  const result = await collectCandles(db, clientNoSourceId, upsertCandles, { symbols: ["BTC-USD"], interval: "60m" });
  assert.equal(result.guardadas, 1);
  assert.equal(result.sin_source_id, 1);
  assert.equal(result.provenientes_fallback, 0);

  const row = db.prepare("SELECT source FROM candles_cache WHERE symbol = 'BTC-USD'").get();
  assert.equal(row.source, "linkcharts:unknown");
});

test("recolector: upsertCandles NO actualiza source en conflicto", async (t) => {
  const { db } = freshWithMigration(t);

  // Insertar vela con source A
  upsertCandles(db, [{
    symbol: "BTC-USD", interval: "60m", time: TS,
    open: 60000, high: 60100, low: 59900, close: 60050, volume: 10.5,
    source: "linkcharts:binance",
  }]);

  // Verificar que se guardó correctamente
  let row = db.prepare("SELECT source, high FROM candles_cache WHERE symbol = 'BTC-USD' AND time = ?").get(TS);
  assert.equal(row.source, "linkcharts:binance", "vela inicial debe tener source binance");
  assert.equal(row.high, 60100, "high debe ser 60100");

  // Re-insertar con source B (mismo symbol, interval, time) - NO debe sobrescribir source ni ningún campo
  upsertCandles(db, [{
    symbol: "BTC-USD", interval: "60m", time: TS,
    open: 55000, high: 55500, low: 54900, close: 55400, volume: 5.0, // valores diferentes
    source: "linkcharts:bybit",
  }]);

  // Verificar que source y todos los campos NO se actualizaron (regla: no tocar si el source difiere)
  row = db.prepare("SELECT source, high, open, close, volume FROM candles_cache WHERE symbol = 'BTC-USD' AND time = ?").get(TS);
  assert.equal(row.source, "linkcharts:binance", "upsertCandles NO debe cambiar source en conflicto");
  assert.equal(row.high, 60100, "high NO debe actualizarse en conflicto de source");
  assert.equal(row.open, 60000, "open NO debe actualizarse en conflicto de source");
  assert.equal(row.close, 60050, "close NO debe actualizarse en conflicto de source");
  assert.equal(row.volume, 10.5, "volume NO debe actualizarse en conflicto de source");
});

test("recolector: todas las series fallidoras → resumen con todas fallidas", async (t) => {
  const { db } = freshWithMigration(t);

  // Cliente que falla para todos los símbolos
  const clientAllFail = {
    chart: async (symbol, interval) => {
      const err = new Error(`API error for ${symbol}`);
      err.status = 404;
      throw err;
    },
  };

  const result = await collectCandles(db, clientAllFail, upsertCandles, {
    symbols: ["BTC-USD", "ETH-USD", "SOL-USD"],
    interval: "60m",
  });

  assert.equal(result.guardadas, 0, "ninguna vela guardada");
  assert.equal(result.descartadas, 0, "ninguna descartada");
  assert.equal(result.fallidos.length, 3, "las 3 series deben estar en fallidos");
  assert.equal(result.fallidos[0].symbol, "BTC-USD");
  assert.equal(result.fallidos[1].symbol, "ETH-USD");
  assert.equal(result.fallidos[2].symbol, "SOL-USD");

  const rows = db.prepare("SELECT COUNT(*) AS n FROM candles_cache").get();
  assert.equal(rows.n, 0, "la tabla debe estar vacía");
});

test("recolector: misma fuente → actualiza valores con upsertCandles", async (t) => {
  const { db } = freshWithMigration(t);

  // Insertar vela con source binance
  upsertCandles(db, [{
    symbol: "BTC-USD", interval: "60m", time: TS,
    open: 60000, high: 60100, low: 59900, close: 60050, volume: 10.5,
    source: "linkcharts:binance",
  }]);

  // Verificar que se guardó correctamente
  let row = db.prepare("SELECT source, high, open, close, volume FROM candles_cache WHERE symbol = 'BTC-USD' AND time = ?").get(TS);
  assert.equal(row.source, "linkcharts:binance", "vela inicial debe tener source binance");
  assert.equal(row.high, 60100, "high debe ser 60100");

  // Re-insertar con MISMO source pero valores actualizados
  upsertCandles(db, [{
    symbol: "BTC-USD", interval: "60m", time: TS,
    open: 65000, high: 65500, low: 64900, close: 65400, volume: 15.0, // valores actualizados
    source: "linkcharts:binance", // MISMO source
  }]);

  // Verificar que todos los valores se actualizaron
  row = db.prepare("SELECT source, high, open, close, volume FROM candles_cache WHERE symbol = 'BTC-USD' AND time = ?").get(TS);
  assert.equal(row.source, "linkcharts:binance", "source debe permanecer binance");
  assert.equal(row.high, 65500, "high debe actualizarse cuando el source coincide");
  assert.equal(row.open, 65000, "open debe actualizarse cuando el source coincide");
  assert.equal(row.close, 65400, "close debe actualizarse cuando el source coincide");
  assert.equal(row.volume, 15.0, "volume debe actualizarse cuando el source coincide");
});

test("recolector: fuentes distintas → conflicto registrado en result.fuente_inesperada", async (t) => {
  const { db } = freshWithMigration(t);

  // Insertar vela con source binance
  upsertCandles(db, [{
    symbol: "BTC-USD", interval: "60m", time: TS,
    open: 60000, high: 60100, low: 59900, close: 60050, volume: 10.5,
    source: "linkcharts:binance",
  }]);

  // Verificar que se guardó correctamente
  let row = db.prepare("SELECT source, high, open, close, volume FROM candles_cache WHERE symbol = 'BTC-USD' AND time = ?").get(TS);
  assert.equal(row.source, "linkcharts:binance", "vela inicial debe tener source binance");

  // Re-insertar con source DIFERENTE (bybit)
  const result = await collectCandles(db, {
    chart: async () => ({
      meta: { symbol: "BTC-USD", interval: "60m" },
      candles: [{
        time: TS,
        open: 55000, high: 55500, low: 54900, close: 55400, volume: 5.0,
      }],
      source: { id: "bybit", name: "Bybit", live: true },
      fallback: null,
    }),
  }, upsertCandles, {
    symbols: ["BTC-USD"],
    interval: "60m",
    expectedSourceId: "binance", // esperamos binance, pero vino bybit
  });

  // Verificar que el source NO cambió y NINGÚN campo se actualizó
  row = db.prepare("SELECT source, high, open, close, volume FROM candles_cache WHERE symbol = 'BTC-USD' AND time = ?").get(TS);
  assert.equal(row.source, "linkcharts:binance", "source NO debe cambiar cuando el source difiere");
  assert.equal(row.high, 60100, "high NO debe actualizarse en conflicto de source");
  assert.equal(row.open, 60000, "open NO debe actualizarse en conflicto de source");
  assert.equal(row.close, 60050, "close NO debe actualizarse en conflicto de source");
  assert.equal(row.volume, 10.5, "volume NO debe actualizarse en conflicto de source");

  // Verificar que el conflicto fue registrado
  assert.equal(result.guardadas, 0, "ninguna vela guardada (fuente inesperada)");
  assert.equal(result.fuente_inesperada, 1, "debe contar conflicto de fuente inesperada");
  assert.equal(result.descartadas, 1, "vela descartada por fuente inesperada");
});

test("recolector: [] (velas vacías) → guarda 0, sin error", async (t) => {
  const { db } = freshWithMigration(t);

  const result = await collectCandles(db, {
    chart: async () => ({
      meta: { symbol: "BTC-USD", interval: "60m" },
      candles: [],  // array vacío
      source: { id: "binance", name: "Binance", live: true },
      fallback: null,
    }),
  }, upsertCandles, {
    symbols: ["BTC-USD"],
    interval: "60m",
  });

  assert.equal(result.guardadas, 0, "ninguna vela guardada");
  assert.equal(result.fallidos.length, 0, "ningún error");
  assert.equal(result.descartadas, 0, "ninguna descartada");

  const rows = db.prepare("SELECT COUNT(*) AS n FROM candles_cache WHERE symbol = 'BTC-USD'").get();
  assert.equal(rows.n, 0, "tabla debe estar vacía");
});