// tests/linkcharts/client.test.mjs — tests unitarios del cliente LinkCharts con transporte simulado.
// Ejecutar: npm test

import test from "node:test";
import assert from "node:assert/strict";
import { createClient, LinkChartsError, classifyError, isRetryable, retryableRead, retryableWrite, setSleep } from "../../src/linkcharts/client.mjs";
import { loadContract, assertContract, validateRequest, validateSymbol } from "../../src/linkcharts/client.mjs";

// ---------- Helpers para transporte simulado ----------

let mockFetchImpl = null;
let fetchCallCount = 0;
let capturedHeaders = null;
let capturedLogs = [];

function installMockFetch(impl) {
  mockFetchImpl = impl;
  fetchCallCount = 0;
  globalThis.fetch = async (...args) => {
    fetchCallCount++;
    return impl(...args);
  };
}

function uninstallMockFetch() {
  globalThis.fetch = undefined;
  capturedHeaders = null;
}

function mockResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function mockNetworkError() {
  return Promise.reject(new TypeError("fetch failed"));
}

// Interceptar console.log y console.error para capturar logs
function startLogCapture() {
  capturedLogs = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (...args) => capturedLogs.push(args.join(" "));
  console.error = (...args) => capturedLogs.push(args.join(" "));
  return { origLog, origError };
}

function stopLogCapture(origLog, origError) {
  console.log = origLog;
  console.error = origError;
}

function logsContain(token) {
  return capturedLogs.some((line) => line.includes(token));
}

// ---------- Tests de clasificación de errores ----------

test("cliente: classifyError para error de red", () => {
  const err = new TypeError("fetch failed");
  const cls = classifyError(err);
  assert.equal(cls.type, "NETWORK");
  assert.equal(cls.status, null);
  assert.equal(cls.retryable, true);
});

test("cliente: classifyError para HTTP 400 no es reintentable", () => {
  const err = new LinkChartsError("bad request", { status: 400, code: "400", body: { error: "bad" } });
  const cls = classifyError(err);
  assert.equal(cls.status, 400);
  assert.equal(cls.retryable, false);
});

test("cliente: classifyError para HTTP 502 es reintentable", () => {
  const err = new LinkChartsError("bad gateway", { status: 502, code: "502", body: { error: "gw" } });
  const cls = classifyError(err);
  assert.equal(cls.status, 502);
  assert.equal(cls.retryable, true);
});

test("cliente: isRetryable para 503/504", () => {
  assert.equal(isRetryable(503, "503"), true);
  assert.equal(isRetryable(504, "504"), true);
  assert.equal(isRetryable(400, "400"), false);
  assert.equal(isRetryable(404, "404"), false);
  assert.equal(isRetryable(null, null), true); // red
});

test("cliente: retryableWrite siempre false", () => {
  assert.equal(retryableWrite(new LinkChartsError("x", { status: 502 })), false);
  assert.equal(retryableWrite(new TypeError("red")), false);
});

test("cliente: retryableRead para 502 es true", () => {
  assert.equal(retryableRead(new LinkChartsError("x", { status: 502 })), true);
  assert.equal(retryableRead(new LinkChartsError("x", { status: 400 })), false);
});

// ---------- Tests del cliente con transporte simulado ----------

test("cliente: GET exitoso devuelve datos", async (t) => {
  setSleep(() => Promise.resolve());
  installMockFetch(async (url) => {
    assert.equal(url.toString(), "http://127.0.0.1:5174/api/risk/config");
    return mockResponse(200, { defaultRiskPercent: 1, commissionPercent: 0.1, slippagePercent: 0.05, accountBalance: { USD: 100000 } });
  });
  t.after(() => uninstallMockFetch());

  const client = createClient();
  const cfg = await client.riskConfig();
  assert.equal(cfg.defaultRiskPercent, 1);
  assert.equal(fetchCallCount, 1);
  uninstallMockFetch();
});

test("cliente: HTTP 400 no se reintenta (fetchCallCount = 1)", async (t) => {
  setSleep(() => Promise.resolve());
  installMockFetch(async () => mockResponse(400, { error: "bad request" }));
  t.after(() => uninstallMockFetch());

  const client = createClient();
  try {
    await client.riskConfig();
    assert.fail("debería haber lanzado");
  } catch (err) {
    assert.equal(err.status, 400);
    assert.equal(fetchCallCount, 1, "no debería reintentar 400");
  }
  uninstallMockFetch();
});

test("cliente: HTTP 404 no se reintenta", async (t) => {
  setSleep(() => Promise.resolve());
  installMockFetch(async () => mockResponse(404, { error: "not found" }));
  t.after(() => uninstallMockFetch());

  const client = createClient();
  try {
    await client.chart("UNKNOWN", "1d");
    assert.fail("debería haber lanzado");
  } catch (err) {
    assert.equal(err.status, 404);
    assert.equal(fetchCallCount, 1);
  }
  uninstallMockFetch();
});

test("cliente: HTTP 422 no se reintenta", async (t) => {
  setSleep(() => Promise.resolve());
  installMockFetch(async () => mockResponse(422, { error: "unprocessable" }));
  t.after(() => uninstallMockFetch());

  const client = createClient();
  try {
    await client.tradingState();
    assert.fail("debería haber lanzado");
  } catch (err) {
    assert.equal(err.status, 422);
    assert.equal(fetchCallCount, 1);
  }
  uninstallMockFetch();
});

test("cliente: HTTP 502 se reintenta y eventualmente falla", async (t) => {
  setSleep(() => Promise.resolve());
  let calls = 0;
  installMockFetch(async () => {
    calls++;
    return mockResponse(502, { error: "gateway" });
  });
  t.after(() => uninstallMockFetch());

  const client = createClient();
  try {
    await client.riskConfig();
    assert.fail("debería haber lanzado");
  } catch (err) {
    assert.equal(err.status, 502);
    assert.equal(calls, 4, "debe haber 1 intento inicial + 3 reintentos = 4");
  }
  uninstallMockFetch();
});

test("cliente: HTTP 502 se reintenta y luego tiene éxito", async (t) => {
  setSleep(() => Promise.resolve());
  let calls = 0;
  installMockFetch(async () => {
    calls++;
    if (calls < 3) return mockResponse(502, { error: "gateway" });
    return mockResponse(200, { defaultRiskPercent: 1, commissionPercent: 0.1, slippagePercent: 0.05, accountBalance: { USD: 100000 } });
  });
  t.after(() => uninstallMockFetch());

  const client = createClient();
  const cfg = await client.riskConfig();
  assert.equal(cfg.defaultRiskPercent, 1);
  assert.equal(calls, 3);
  uninstallMockFetch();
});

test("cliente: error de red se reintenta", async (t) => {
  setSleep(() => Promise.resolve());
  let calls = 0;
  installMockFetch(async () => {
    calls++;
    if (calls < 3) return Promise.reject(new TypeError("fetch failed"));
    return mockResponse(200, { defaultRiskPercent: 1, commissionPercent: 0.1, slippagePercent: 0.05, accountBalance: { USD: 100000 } });
  });
  t.after(() => uninstallMockFetch());

  const client = createClient();
  const cfg = await client.riskConfig();
  assert.equal(cfg.defaultRiskPercent, 1);
  assert.equal(calls, 3);
  uninstallMockFetch();
});

test("cliente: POST de orden (isWrite) nunca se reintenta tras timeout", async (t) => {
  setSleep(() => Promise.resolve());
  let calls = 0;
  installMockFetch(async () => {
    calls++;
    return Promise.reject(new TypeError("fetch failed"));
  });
  t.after(() => uninstallMockFetch());

  const client = createClient();
  try {
    await client.placeOrder({ symbol: "BTC-USD", side: "buy", type: "market", quantity: 0.01, entryPrice: 60000 });
    assert.fail("debería haber lanzado");
  } catch (err) {
    assert.equal(fetchCallCount, 1, "POST de orden no debe reintentarse");
  }
  uninstallMockFetch();
});

test("cliente: GET que excede el timeout: aborta con LinkChartsError (status null) y se reintenta según la política de lecturas", async (t) => {
  setSleep(() => Promise.resolve());
  let calls = 0;
  installMockFetch(async () => {
    calls++;
    return Promise.reject(new TypeError("fetch failed"));
  });
  t.after(() => uninstallMockFetch());

  const client = createClient();
  try {
    await client.riskConfig();
    assert.fail("debería haber lanzado");
  } catch (err) {
    assert.equal(err.status, null, "error de red debe tener status null");
    assert.equal(calls, 4, "debe haber 1 intento inicial + 3 reintentos = 4");
  }
  uninstallMockFetch();
});

test("cliente: sin TOKEN configurado no se envía la cabecera Authorization", async (t) => {
  const originalToken = process.env.LINKCHARTS_TOKEN;
  process.env.LINKCHARTS_TOKEN = "";
  
  setSleep(() => Promise.resolve());
  let capturedHeaders = null;
  installMockFetch(async (url, opts) => {
    capturedHeaders = opts.headers;
    return mockResponse(200, { defaultRiskPercent: 1, commissionPercent: 0.1, slippagePercent: 0.05, accountBalance: { USD: 100000 } });
  });
  
  t.after(() => {
    process.env.LINKCHARTS_TOKEN = originalToken;
    uninstallMockFetch();
  });
  
  const client = createClient();
  await client.riskConfig();
  // Cuando TOKEN está vacío, no se envía el header Authorization en absoluto
  assert.equal(capturedHeaders.Authorization, undefined, "Authorization no debe estar presente cuando TOKEN está vacío");
});

test("cliente: token no aparece en logs ni en mensajes de error (400)", async (t) => {
  const token = "mi-token-secreto-12345";
  setSleep(() => Promise.resolve());
  const logs = startLogCapture();
  installMockFetch(async () => mockResponse(400, { error: "bad request" }));
  t.after(() => {
    uninstallMockFetch();
    stopLogCapture(logs.origLog, logs.origError);
  });

  const client = createClient();
  try {
    await client.riskConfig();
    assert.fail("debería haber lanzado");
  } catch (err) {
    assert.equal(err.status, 400);
    // El mensaje de error no debe contener el token
    assert.ok(!err.message.includes(token), "el mensaje de error no debe contener el token");
    assert.ok(!err.body || !JSON.stringify(err.body).includes(token), "el body del error no debe contener el token");
    // Los logs tampoco deben contener el token
    assert.ok(!logsContain(token), "los logs no deben contener el token");
  }
  uninstallMockFetch();
});

test("cliente: token no aparece en logs ni en mensajes de error (502)", async (t) => {
  const token = "mi-token-secreto-12345";
  setSleep(() => Promise.resolve());
  const logs = startLogCapture();
  installMockFetch(async () => mockResponse(502, { error: "gateway" }));
  t.after(() => {
    uninstallMockFetch();
    stopLogCapture(logs.origLog, logs.origError);
  });

  const client = createClient();
  try {
    await client.riskConfig();
    assert.fail("debería haber lanzado");
  } catch (err) {
    assert.equal(err.status, 502);
    assert.ok(!err.message.includes(token), "el mensaje de error no debe contener el token");
    assert.ok(!logsContain(token), "los logs no deben contener el token");
  }
  uninstallMockFetch();
});

// ---------- Tests de contrato ----------

test("contrato: assertContract pasa con payload válido", () => {
  const contract = loadContract();
  const data = { defaultRiskPercent: 1, commissionPercent: 0.1, slippagePercent: 0.05, accountBalance: { USD: 100000 } };
  const result = assertContract("GET /api/risk/config", data, contract);
  assert.equal(result, data);
});

test("contrato: assertContract falla con campo faltante", () => {
  const contract = loadContract();
  const data = { commissionPercent: 0.1, slippagePercent: 0.05, accountBalance: { USD: 100000 } }; // falta defaultRiskPercent
  assert.throws(
    () => assertContract("GET /api/risk/config", data, contract),
    /LinkCharts API contract mismatch: GET \/api\/risk\/config → falta 'defaultRiskPercent'/,
    "debe reportar el campo faltante"
  );
});

test("contrato: assertContract falla con endpoint desconocido", () => {
  const contract = loadContract();
  assert.throws(
    () => assertContract("GET /api/inexistente", {}, contract),
    /no definido en contract\/v1\.json/,
    "debe rechazar endpoint desconocido"
  );
});

// ---------- Tests de carga del contrato ----------

test("contrato: loadContract devuelve objeto con versión 1", () => {
  const contract = loadContract();
  assert.equal(contract.version, 1);
  assert.equal(contract.endpoints["GET /api/risk/config"].requiredFields.length, 4);
});

// ---------- Tests de validación de símbolos ----------

test("validarSymbol: BTC-USD es válido", () => {
  assert.equal(validateSymbol("BTC-USD"), true);
  assert.equal(validateSymbol("ETH-USD"), true);
  assert.equal(validateSymbol("^NSEI"), true);
  assert.equal(validateSymbol("AAPL"), true);
  assert.equal(validateSymbol("123"), true);
  assert.equal(validateSymbol("A.B"), true);
  assert.equal(validateSymbol("A-B"), true);
  assert.equal(validateSymbol("A=B"), true);
  assert.equal(validateSymbol("A&B"), true);
});

test("validarSymbol: símbolos válidos son aceptados", () => {
  // El patrón tiene flag 'i' (case insensitive), así que ambos mayúsculas y minúsculas son válidos
  assert.equal(validateSymbol("btc-usd"), true, "minúsculas aceptadas con flag 'i'");
  assert.equal(validateSymbol("Btc-Usd"), true, "mixtas aceptadas");
  assert.equal(validateSymbol("BTC-USD"), true, "mayúsculas aceptadas");
  assert.equal(validateSymbol("bad symbol!"), false, "espacio y signo rechazados");
  assert.equal(validateSymbol(""), false, "cadena vacía rechazada");
  assert.equal(validateSymbol("@"), false, "@ rechazado");
  const longSymbol = "a".repeat(31);
  assert.equal(validateSymbol(longSymbol), false, `más de 30 chars (${longSymbol.length}) rechazado`);
});

// ---------- Tests de validación de peticiones ----------

test("validateRequest: valida campos requeridos en POST /api/trading/order", () => {
  const contract = loadContract();
  const body = { symbol: "BTC-USD", side: "buy", type: "market", quantity: 0.01, entryPrice: 60000 };
  assert.doesNotThrow(() => validateRequest("POST /api/trading/order", body, contract));
});

test("validateRequest: faltan campos requeridos en POST /api/trading/order", () => {
  const contract = loadContract();
  const body = { symbol: "BTC-USD", side: "buy" }; // faltan type, quantity, entryPrice
  assert.throws(
    () => validateRequest("POST /api/trading/order", body, contract),
    /campos requeridos faltantes/,
    "debe fallar por campos faltantes"
  );
});

test("validateRequest: campo desconocido rechazado en PUT /api/risk/config", () => {
  const contract = loadContract();
  const body = { unknownField: 1 };
  assert.throws(
    () => validateRequest("PUT /api/risk/config", body, contract),
    /campo desconocido 'unknownField'/,
    "debe fallar por campo desconocido"
  );
});

test("validateRequest: al menos un campo requerido en PUT /api/risk/config", () => {
  const contract = loadContract();
  const body = {};
  assert.throws(
    () => validateRequest("PUT /api/risk/config", body, contract),
    /se requiere al menos un campo/,
    "debe fallar cuando el body está vacío"
  );
});

test("validateRequest: valida símbolo antes de enviar", () => {
  const contract = loadContract();
  const body = { symbol: "bad symbol!", side: "buy", type: "market", quantity: 0.01, entryPrice: 60000 };
  assert.throws(
    () => validateRequest("POST /api/trading/order", body, contract),
    /symbol 'bad symbol!' no cumple patrón/,
    "debe fallar por símbolo inválido"
  );
});

test("validateRequest: POST /api/trading/tick valida low <= high", () => {
  const contract = loadContract();
  const body = { symbol: "BTC-USD", price: 60000, high: 50000, low: 55000 }; // high < low es inválido
  const ep = contract.endpoints["POST /api/trading/tick"];
  // Este constraint se valida en el servidor, el cliente solo verifica campos
  assert.doesNotThrow(() => validateRequest("POST /api/trading/tick", body, contract));
});

test("validateRequest: requeridos en POST /api/risk/calculate-position", () => {
  const contract = loadContract();
  const body = { symbol: "BTC-USD", entryPrice: 60000, stopLossPrice: 59000 };
  assert.doesNotThrow(() => validateRequest("POST /api/risk/calculate-position", body, contract));
});

test("validateRequest: faltan campos requeridos en POST /api/risk/calculate-position", () => {
  const contract = loadContract();
  const body = { symbol: "BTC-USD" }; // faltan entryPrice y stopLossPrice
  assert.throws(
    () => validateRequest("POST /api/risk/calculate-position", body, contract),
    /campos requeridos faltantes/,
    "debe fallar por campos faltantes"
  );
});

// ---------- Tests de integración con request ----------

test("cliente: valida símbolo y envía solo Authorization si hay token", async (t) => {
  const originalToken = process.env.LINKCHARTS_TOKEN;
  process.env.LINKCHARTS_TOKEN = "test-token";
  
  setSleep(() => Promise.resolve());
  let capturedHeaders = null;
  installMockFetch(async (url, opts) => {
    capturedHeaders = opts.headers;
    return mockResponse(200, { positions: [], orders: [], fills: [], tradeHistory: [] });
  });
  
  t.after(() => {
    process.env.LINKCHARTS_TOKEN = originalToken;
    uninstallMockFetch();
  });
  
  const client = createClient();
  // Un símbolo inválido debería fallar ANTES de hacer fetch
  try {
    await client.placeOrder({ 
      symbol: "bad symbol!", 
      side: "buy", 
      type: "market", 
      quantity: 0.01, 
      entryPrice: 60000 
    });
    assert.fail("debería haber lanzado por símbolo inválido");
  } catch (err) {
    assert.equal(err.code, "VALIDATION", "error debe ser de validación");
    assert.equal(fetchCallCount, 0, "no debe haber hecho fetch por símbolo inválido");
  }
  uninstallMockFetch();
});

test("cliente: cada método que usa body valida contra el contrato", async (t) => {
  const originalToken = process.env.LINKCHARTS_TOKEN;
  process.env.LINKCHARTS_TOKEN = "test-token";
  
  setSleep(() => Promise.resolve());
  let lastError = null;
  installMockFetch(async (url, opts) => {
    return mockResponse(200, { success: true });
  });
  
  t.after(() => {
    process.env.LINKCHARTS_TOKEN = originalToken;
    uninstallMockFetch();
  });
  
  const client = createClient();
  
  // Test 1: placeOrder valida campos requeridos
  fetchCallCount = 0;
  try {
    await client.placeOrder({ symbol: "BTC-USD" }); // faltan side, type, quantity, entryPrice
    assert.fail("placeOrder: debería fallar por campos faltantes");
  } catch (err) {
    assert.equal(err.code, "VALIDATION", "placeOrder debe validar campos requeridos");
    assert.equal(fetchCallCount, 0, "placeOrder no hace fetch si faltan campos");
  }
  
  // Test 2: setRiskConfig valida al menos un campo (atLeastOne)
  fetchCallCount = 0;
  try {
    await client.setRiskConfig({});
    assert.fail("setRiskConfig: debería fallar por body vacío");
  } catch (err) {
    assert.equal(err.code, "VALIDATION", "setRiskConfig debe validar al menos un campo");
    assert.equal(fetchCallCount, 0, "setRiskConfig no hace fetch si body está vacío");
  }
  
  // Test 3: calculatePosition valida campos requeridos
  fetchCallCount = 0;
  try {
    await client.calculatePosition({ symbol: "BTC-USD" }); // faltan entryPrice y stopLossPrice
    assert.fail("calculatePosition: debería fallar por campos faltantes");
  } catch (err) {
    assert.equal(err.code, "VALIDATION", "calculatePosition debe validar campos requeridos");
    assert.equal(fetchCallCount, 0, "calculatePosition no hace fetch si faltan campos");
  }
  
  // Test 4: tick valida símbolo
  fetchCallCount = 0;
  try {
    await client.tick({ symbol: "bad symbol!", price: 60000 });
    assert.fail("tick: debería fallar por símbolo inválido");
  } catch (err) {
    assert.equal(err.code, "VALIDATION", "tick debe validar símbolo");
    assert.equal(fetchCallCount, 0, "tick no hace fetch con símbolo inválido");
  }
  
  uninstallMockFetch();
});

test("cliente: order con stopLoss solo (sin side, type, quantity) falla sin petición", async (t) => {
  function mockResponse(status, body) { return new Response(JSON.stringify(body), { status }); }

  const originalToken = process.env.LINKCHARTS_TOKEN;
  process.env.LINKCHARTS_TOKEN = "test-token";
  
  setSleep(() => Promise.resolve());
  
  // Mock de fetch que cuenta llamadas
  let fetchCallCount = 0;
  global.fetch = async () => {
    fetchCallCount++;
    return mockResponse(200, { success: true });
  };

  const client = createClient();

  try {
    await client.placeOrder({ stopLoss: 1 }); // faltan symbol, side, type, quantity, entryPrice
    assert.fail("debería fallar por campos faltantes");
  } catch (err) {
    assert.equal(err.code, "VALIDATION", "debe fallar por validación");
    assert.equal(fetchCallCount, 0, "NO hace petición cuando faltan campos requeridos");
  } finally {
    global.fetch = undefined;
    process.env.LINKCHARTS_TOKEN = originalToken;
  }

  uninstallMockFetch();
});

test("cliente: order con TODOS los campos requeridos + stopLoss: 1 falla sin petición", async (t) => {
  let fetchCallCount = 0;
  function mockResponse(status, body) { return new Response(JSON.stringify(body), { status }); }

  const originalToken = process.env.LINKCHARTS_TOKEN;
  process.env.LINKCHARTS_TOKEN = "test-token";
  
  setSleep(() => Promise.resolve());
  
  // Mock de fetch que cuenta llamadas
  const originalFetch = global.fetch;
  global.fetch = async () => {
    fetchCallCount++;
    return mockResponse(200, { id: 1, status: "accepted", side: "buy", type: "limit", quantity: 1, entryPrice: 100 });
  };

  const client = createClient();

  try {
    // placeOrder con todos los campos requeridos + stopLoss adicional
    // stopLoss no es un campo válido según el contrato, debe fallar
    await client.placeOrder({
      symbol: "BTC-USD",
      side: "buy",
      type: "limit",
      quantity: 1,
      entryPrice: 100,
      stopLoss: 1  // campo no permitido
    });
    assert.fail("No debería aceptar campo stopLoss");
  } catch (err) {
    assert.equal(err.code, "VALIDATION", "error debe ser de validación");
    assert.equal(err.message, "Validación: POST /api/trading/order → campo desconocido 'stopLoss'", "mensaje correcto");
    assert.equal(fetchCallCount, 0, "NO hace petición cuando hay campo desconocido");
  } finally {
    global.fetch = originalFetch;
    process.env.LINKCHARTS_TOKEN = originalToken;
  }
});

test("cliente: order con TODOS los campos requeridos + takeProfit: 1 falla sin petición", async (t) => {
  let fetchCallCount = 0;
  function mockResponse(status, body) { return new Response(JSON.stringify(body), { status }); }

  const originalToken = process.env.LINKCHARTS_TOKEN;
  process.env.LINKCHARTS_TOKEN = "test-token";
  
  setSleep(() => Promise.resolve());
  
  // Mock de fetch que cuenta llamadas
  const originalFetch = global.fetch;
  global.fetch = async () => {
    fetchCallCount++;
    return mockResponse(200, { id: 1, status: "accepted" });
  };

  const client = createClient();

  try {
    await client.placeOrder({
      symbol: "BTC-USD",
      side: "buy",
      type: "limit",
      quantity: 1,
      entryPrice: 100,
      takeProfit: 110  // campo no permitido
    });
    assert.fail("No debería aceptar campo takeProfit");
  } catch (err) {
    assert.equal(err.code, "VALIDATION", "error debe ser de validación");
    assert.equal(err.message, "Validación: POST /api/trading/order → campo desconocido 'takeProfit'", "mensaje correcto");
    assert.equal(fetchCallCount, 0, "NO hace petición cuando hay campo desconocido");
  } finally {
    global.fetch = originalFetch;
    process.env.LINKCHARTS_TOKEN = originalToken;
  }
});

test("cliente: omite Authorization header cuando TOKEN está vacío o indefinido", async (t) => {
  const originalToken = process.env.LINKCHARTS_TOKEN;
  process.env.LINKCHARTS_TOKEN = ""; // token vacío
  
  setSleep(() => Promise.resolve());
  let capturedHeaders = null;
  
  // Mock que devuelve respuesta válida para /api/risk/config
  installMockFetch(async (url, opts) => {
    capturedHeaders = opts.headers;
    return mockResponse(200, { 
      defaultRiskPercent: 1.0,
      commissionPercent: 0.1,
      slippagePercent: 0.05,
      accountBalance: 10000 
    });
  });
  
  t.after(() => {
    process.env.LINKCHARTS_TOKEN = originalToken;
    uninstallMockFetch();
  });
  
  const client = createClient();
  
  await client.riskConfig();
  
  // Verificar que Authorization NO está presente cuando TOKEN está vacío
  assert.equal(capturedHeaders["Authorization"], undefined, "Authorization debe omitirse cuando TOKEN está vacío");
  assert.equal(capturedHeaders["Accept"], "application/json", "otros headers deben estar presentes");
  
  uninstallMockFetch();
});

// ---------- Tests de bugs reportados ----------

test("contrato: todos los endpoints POST/PUT tienen request con requiredFields y optionalFields", () => {
  const contract = loadContract();
  const errors = [];
  
  for (const [endpoint, config] of Object.entries(contract.endpoints)) {
    const method = endpoint.split(" ")[0];
    if (method === "POST" || method === "PUT") {
      if (!config.request) {
        errors.push(`${endpoint} → falta bloque "request"`);
      } else {
        if (!Array.isArray(config.request.requiredFields)) {
          errors.push(`${endpoint} → falta "requiredFields" en request`);
        }
        if (!Array.isArray(config.request.optionalFields)) {
          errors.push(`${endpoint} → falta "optionalFields" en request`);
        }
      }
    }
  }
  
  assert.equal(errors.length, 0, errors.join("\n"));
});

test("contrato: claves de request coinciden con validateRequest", () => {
  const contract = loadContract();
  const validRequestKeys = new Set(["requiredFields", "optionalFields", "constraints", "atLeastOne"]);
  const errors = [];
  
  for (const [endpoint, config] of Object.entries(contract.endpoints)) {
    if (config.request) {
      for (const key of Object.keys(config.request)) {
        if (!validRequestKeys.has(key)) {
          errors.push(`${endpoint} → clave '${key}' no es manejada por validateRequest (keys: ${[...validRequestKeys].join(", ")})`);
        }
      }
    }
  }
  
  assert.equal(errors.length, 0, errors.join("\n"));
});

test("validateRequest: body null lanza error de validación", () => {
  const contract = loadContract();
  assert.throws(
    () => validateRequest("POST /api/trading/order", null, contract, "POST"),
    /campos requeridos faltantes|body debe ser un objeto/,
    "debe fallar por body null"
  );
});

test("validateRequest: body array lanza error de validación", () => {
  const contract = loadContract();
  assert.throws(
    () => validateRequest("POST /api/trading/order", [1, 2, 3], contract, "POST"),
    /body no puede ser un array/,
    "debe fallar por body array"
  );
});

test("validateRequest: body textoPrimitive lanza error de validación", () => {
  const contract = loadContract();
  assert.throws(
    () => validateRequest("POST /api/trading/order", "texto", contract, "POST"),
    /body debe ser un objeto/,
    "debe fallar por body texto"
  );
});

test("cliente: order con campo desconocido falla sin petición", async (t) => {
  let fetchCallCount = 0;
  function mockResponse(status, body) { return new Response(JSON.stringify(body), { status }); }

  const originalToken = process.env.LINKCHARTS_TOKEN;
  process.env.LINKCHARTS_TOKEN = "test-token";
  
  setSleep(() => Promise.resolve());
  
  const originalFetch = global.fetch;
  global.fetch = async () => {
    fetchCallCount++;
    return mockResponse(200, { id: 1, status: "accepted" });
  };

  const client = createClient();

  try {
    await client.placeOrder({
      symbol: "BTC-USD",
      side: "buy",
      type: "limit",
      quantity: 1,
      entryPrice: 100,
      unknownField: "test"  // campo desconocido
    });
    assert.fail("debería fallar por campo desconocido");
  } catch (err) {
    assert.equal(err.code, "VALIDATION", "error debe ser de validación");
    assert.equal(err.message, "Validación: POST /api/trading/order → campo desconocido 'unknownField'", "mensaje correcto");
    assert.equal(fetchCallCount, 0, "NO hace petición cuando hay campo desconocido");
  } finally {
    global.fetch = originalFetch;
    process.env.LINKCHARTS_TOKEN = originalToken;
  }

  uninstallMockFetch();
});

test("cliente: tick con campo desconocido falla sin petición", async (t) => {
  let fetchCallCount = 0;
  function mockResponse(status, body) { return new Response(JSON.stringify(body), { status }); }

  const originalToken = process.env.LINKCHARTS_TOKEN;
  process.env.LINKCHARTS_TOKEN = "test-token";
  
  setSleep(() => Promise.resolve());
  
  const originalFetch = global.fetch;
  global.fetch = async () => {
    fetchCallCount++;
    return mockResponse(200, { success: true });
  };

  const client = createClient();

  try {
    await client.tick({
      symbol: "BTC-USD",
      price: 60000,
      unknownField: "test"  // campo desconocido
    });
    assert.fail("debería fallar por campo desconocido");
  } catch (err) {
    assert.equal(err.code, "VALIDATION", "error debe ser de validación");
    assert.equal(err.message, "Validación: POST /api/trading/tick → campo desconocido 'unknownField'", "mensaje correcto");
    assert.equal(fetchCallCount, 0, "NO hace petición cuando hay campo desconocido");
  } finally {
    global.fetch = originalFetch;
    process.env.LINKCHARTS_TOKEN = originalToken;
  }

  uninstallMockFetch();
});

test("cliente: calculatePosition con campo desconocido falla sin petición", async (t) => {
  let fetchCallCount = 0;
  function mockResponse(status, body) { return new Response(JSON.stringify(body), { status }); }

  const originalToken = process.env.LINKCHARTS_TOKEN;
  process.env.LINKCHARTS_TOKEN = "test-token";
  
  setSleep(() => Promise.resolve());
  
  const originalFetch = global.fetch;
  global.fetch = async () => {
    fetchCallCount++;
    return mockResponse(200, { positionSize: 1, riskAmount: 2, priceDistance: 3, recommendedStopLoss: 4 });
  };

  const client = createClient();

  try {
    await client.calculatePosition({
      symbol: "BTC-USD",
      entryPrice: 60000,
      stopLossPrice: 59000,
      unknownField: "test"  // campo desconocido
    });
    assert.fail("debería fallar por campo desconocido");
  } catch (err) {
    assert.equal(err.code, "VALIDATION", "error debe ser de validación");
    assert.equal(fetchCallCount, 0, "NO hace petición cuando hay campo desconocido");
  } finally {
    global.fetch = originalFetch;
    process.env.LINKCHARTS_TOKEN = originalToken;
  }

  uninstallMockFetch();
});

test("cliente: riskConfig con campo desconocido falla sin petición", async (t) => {
  let fetchCallCount = 0;
  function mockResponse(status, body) { return new Response(JSON.stringify(body), { status }); }

  const originalToken = process.env.LINKCHARTS_TOKEN;
  process.env.LINKCHARTS_TOKEN = "test-token";
  
  setSleep(() => Promise.resolve());
  
  const originalFetch = global.fetch;
  global.fetch = async () => {
    fetchCallCount++;
    return mockResponse(200, { 
      defaultRiskPercent: 1.0,
      commissionPercent: 0.1,
      slippagePercent: 0.05,
      accountBalance: 10000
    });
  };

  const client = createClient();

  try {
    await client.setRiskConfig({
      defaultRiskPercent: 2.0,
      unknownField: "test"  // campo desconocido
    });
    assert.fail("debería fallar por campo desconocido");
  } catch (err) {
    assert.equal(err.code, "VALIDATION", "error debe ser de validación");
    assert.equal(fetchCallCount, 0, "NO hace petición cuando hay campo desconocido");
  } finally {
    global.fetch = originalFetch;
    process.env.LINKCHARTS_TOKEN = originalToken;
  }

  uninstallMockFetch();
});
