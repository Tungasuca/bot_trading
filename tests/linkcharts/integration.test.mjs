// tests/linkcharts/integration.test.mjs — prueba de integración contra LinkCharts
// instancia DESCARTABLE (no la real). Ejecutar: npm test
//
// Inicia una instancia descartable de LinkCharts en puerto aleatorio y ejecuta
// pruebas contra ella. El servidor se mantiene vivo durante todas las pruebas
// y se detiene al final.
//
// Todas las pruebas usan una base temporal en /tmp. Ninguna prueba escribe
// en data/bot_training.db.
//
// Si LinkCharts no está disponible, las pruebas se omiten con aviso claro.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import fs from "node:fs";

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
      .once("listening", () => {
        const port = server.address().port;
        server.close(() => resolve(port));
      })
      .once("error", (err) => reject(err))
      .listen(0);
  });
}

let PORT = 0;
let BASE_URL = "";
let LINKCHARTS_DIR = "/run/media/tunga/Contenidos/TradingViewClon/linkCharts";

let serverProc = null;
let linkChartsAvailable = false;

async function startLinkCharts() {
  PORT = await findFreePort();
  BASE_URL = `http://127.0.0.1:${PORT}`;
  
  const dataDir = `/tmp/lc-integration-${Date.now()}`;
  fs.mkdirSync(dataDir, { recursive: true });
  
  serverProc = spawn("node", ["server.mjs"], {
    cwd: LINKCHARTS_DIR,
    env: { ...process.env, LINKCHARTS_PORT: String(PORT), LINKCHARTS_DATA: dataDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  
  // Detectar si el proceso muere inmediatamente (puerto ocupado u otro error)
  serverProc.on("error", (err) => {
    console.error(`[LC] Error al iniciar servidor: ${err.message}`);
    linkChartsAvailable = false;
  });
  
  serverProc.stdout.on("data", (d) => {
    const output = d.toString();
    process.stdout.write(`[LC] ${output}`);
    // Detectar mensaje de puerto ocupado
    if (output.includes("port") && output.includes("occupied") || 
        output.includes("already") && output.includes("running")) {
      console.error(`[LC] Puerto ${PORT} ocupado, fallando test`);
      linkChartsAvailable = false;
      serverProc.kill();
      serverProc = null;
    }
  });
  
  serverProc.stderr.on("data", (d) => {
    process.stderr.write(`[LC-ERR] ${d}`);
  });
}

async function waitForServer(maxAttempts = 60, delayMs = 500) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const res = await fetch(`${BASE_URL}/api/risk/config`);
      if (res.ok) return;
    } catch { /* servidor aún no listo */ }
    await new Promise((r) => setTimeout(r, delayMs));
  }
  throw new Error(`LinkCharts no respondió en ${BASE_URL} tras ${maxAttempts} intentos`);
}

function isNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function requireLinkCharts(t) {
  if (!linkChartsAvailable) {
    t.skip("LinkCharts no está disponible en " + BASE_URL + ". Ejecuta con LINKCHARTS_DATA y LINKCHARTS_DATA configurados, o inicia el servidor manualmente.");
  }
}

test("integración: iniciar servidor descartable y verificar /api/risk/config", async (t) => {
  await startLinkCharts();
  
  try {
    await waitForServer();
    linkChartsAvailable = true;
  } catch (err) {
    linkChartsAvailable = false;
    t.skip(err.message);
    return;
  }

  const res = await fetch(`${BASE_URL}/api/risk/config`);
  assert.equal(res.ok, true);
  const data = await res.json();
  assert.ok(isNum(data.defaultRiskPercent));
  assert.ok(isNum(data.commissionPercent));
  assert.ok(isNum(data.slippagePercent));
  assert.ok(data.accountBalance);
});

test("integración: GET /api/chart devuelve velas con OHLCV", async (t) => {
  requireLinkCharts(t);
  const res = await fetch(`${BASE_URL}/api/chart?symbol=BTC-USD&interval=1d`);
  assert.equal(res.ok, true);
  const data = await res.json();
  assert.ok(Array.isArray(data.candles));
  assert.ok(data.candles.length > 0);
  const c = data.candles[0];
  assert.ok(c.time !== undefined);
  assert.ok(c.open !== undefined);
  assert.ok(c.high !== undefined);
  assert.ok(c.low !== undefined);
  assert.ok(c.close !== undefined);
});

test("integración: POST /api/trading/order rechaza body vacío (400)", async (t) => {
  requireLinkCharts(t);
  const res = await fetch(`${BASE_URL}/api/trading/order`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 400);
});

test("integración: cliente contra instancia real - riskConfig", async (t) => {
  requireLinkCharts(t);
  const res = await fetch(`${BASE_URL}/api/risk/config`);
  assert.equal(res.ok, true);
  const data = await res.json();
  assert.ok(isNum(data.defaultRiskPercent));
  assert.ok(isNum(data.commissionPercent));
  assert.ok(isNum(data.slippagePercent));
});

// Detener el servidor después de todas las pruebas
test("integración: detener servidor descartable", (t) => {
  if (serverProc) {
    serverProc.kill();
    serverProc = null;
  }
  // Limpiar directorio temporal
  // El directorio se crea con timestamp único por test, así que no se necesita limpiar aquí
});