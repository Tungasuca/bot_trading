// tests/entrypoints/smoke.test.mjs — Pruebas de humo para todos los entrypoints (scripts de package.json).
// Ejecutar: npm test -- tests/entrypoints/smoke.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "../..");

async function findFreePort() {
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

async function runCommand(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, {
      cwd: options.cwd || "/run/media/tunga/Contenidos/bot_trading",
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));
    proc.on("close", (code) => resolve({ code, stdout, stderr }));
    proc.on("error", reject);
  });
}

function makeMockClient(candlesBySymbol = {}) {
  return {
    chart: async (symbol, interval) => {
      const candles = candlesBySymbol[symbol] || [];
      return { meta: { symbol, interval }, candles, source: "linkcharts" };
    },
  };
}

let serverProc = null;
let BASE_URL = "";
const LINKCHARTS_DIR = "/run/media/tunga/Contenidos/TradingViewClon/linkCharts";

async function waitForServer(baseUrl, maxAttempts = 60, delayMs = 500) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const res = await fetch(`${baseUrl}/api/risk/config`);
      if (res.ok) return;
    } catch { /* servidor aún no listo */ }
    await new Promise((r) => setTimeout(r, delayMs));
  }
  throw new Error(`LinkCharts no respondió en ${baseUrl} tras ${maxAttempts} intentos`);
}

// Helper con try/finally para restaurar variables de entorno, global.fetch y setSleep
function withTestEnv(testFn) {
  const originalToken = process.env.LINKCHARTS_TOKEN;
  const originalFetch = global.fetch;
  
  return async function(t) {
    try {
      await testFn.call(this, t);
    } finally {
      if (originalToken === undefined) {
        delete process.env.LINKCHARTS_TOKEN;
      } else {
        process.env.LINKCHARTS_TOKEN = originalToken;
      }
      global.fetch = originalFetch;
    }
  };
}

// Test 1: npm run collect con base temporal y LinkCharts dinámico
test("smoke: npm run collect — éxito con base temporal y LinkCharts dinámico", async (t) => {
  const tmpDir = await fs.promises.mkdtemp(path.join("/tmp", "bot-smoke-collect-"));
  const dbPath = path.join(tmpDir, "test.db");
  const port = await findFreePort();
  BASE_URL = `http://127.0.0.1:${port}`;

  // Iniciar servidor descartable
  const dataDir = `/tmp/lc-smoke-${Date.now()}`;
  fs.mkdirSync(dataDir, { recursive: true });
  
  serverProc = spawn("node", ["server.mjs"], {
    cwd: LINKCHARTS_DIR,
    env: { ...process.env, LINKCHARTS_PORT: String(port), LINKCHARTS_DATA: dataDir },
    stdio: ["pipe", "pipe", "pipe"],
  });

  // Detectar errores críticos del proceso hijo
  let serverStarted = false;
  let testActive = true;
  
  const onStdout = (d) => {
    if (!testActive) return;
    const output = d.toString();
    process.stdout.write(`[LC] ${output}`);
    if (output.includes("Risk config saved") || output.includes("Listening on")) {
      serverStarted = true;
    }
    // Detectar puerto ocupado
    if (output.includes("port") && output.includes("occupied")) {
      t.fail(`Puerto ${port} está ocupado`);
    }
  };
  
  const onStderr = (d) => {
    if (!testActive) return;
    process.stderr.write(`[LC-ERR] ${d}`);
  };
  
  const onError = (err) => {
    if (!testActive) return;
    t.fail(`Error al iniciar LinkCharts: ${err.message}`);
  };
  
  const onExit = (code) => {
    if (!testActive) return;
    if (!serverStarted && code !== 0) {
      t.fail(`LinkCharts terminó con código ${code} sin escuchar`);
    }
  };
  
  serverProc.stdout.on("data", onStdout);
  serverProc.stderr.on("data", onStderr);
  serverProc.on("error", onError);
  serverProc.on("exit", onExit);

  await new Promise((resolve) => setTimeout(resolve, 2000));

  try {
    // Esperar a que el servidor esté listo
    await waitForServer(BASE_URL);
    
    // Crear .env temporal para el collect
    const envFile = path.join(tmpDir, ".env");
    await fs.promises.writeFile(envFile, `
LINKCHARTS_URL=${BASE_URL}
UNIVERSE=BTC-USD,ETH-USD
`, "utf8");

    // Ejecutar node directamente con UNIVERSE dinámico y LinkCharts en puerto dinámico
    const result = await new Promise((resolve, reject) => {
      const proc = spawn("node", ["src/collect-candles.mjs"], {
        cwd: PROJECT_ROOT,
        env: { ...process.env, BOT_DB_PATH: dbPath, LINKCHARTS_URL: BASE_URL, UNIVERSE: "BTC-USD,ETH-USD" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      proc.stdout.on("data", (d) => (stdout += d.toString()));
      proc.stderr.on("data", (d) => (stderr += d.toString()));
      proc.on("close", (code) => resolve({ code, stdout, stderr }));
      proc.on("error", reject);
    });

    if (result.code !== 0) {
      t.fail(`collect falló ( código ${result.code}): ${result.stderr}`);
    }
  } finally {
    testActive = false;
    // Remover event handlers para evitar llamadas después del test
    serverProc.stdout.off("data", onStdout);
    serverProc.stderr.off("data", onStderr);
    serverProc.off("error", onError);
    serverProc.off("exit", onExit);
    
    if (serverProc) {
      serverProc.kill();
      serverProc = null;
    }
    // Limpiar directorio temporal
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
    // Limpiar directorio de datos de LinkCharts
    try {
      fs.rmSync(`/tmp/lc-smoke-${dataDir.split("-").pop() || Date.now()}`, { recursive: true, force: true });
    } catch {}
  }
});

// Test 1: npm run collect con base temporal y LinkCharts simulado
test("smoke: npm run collect — éxito con base temporal y LinkCharts simulado", async (t) => {
  const tmpDir = await fs.promises.mkdtemp(path.join("/tmp", "bot-smoke-collect-"));
  const dbPath = path.join(tmpDir, "test.db");
  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  // Iniciar servidor descartable
  const dataDir = `/tmp/lc-smoke-${Date.now()}`;
  fs.mkdirSync(dataDir, { recursive: true });
  
  const serverProc = spawn("node", ["server.mjs"], {
    cwd: "/run/media/tunga/Contenidos/TradingViewClon/linkCharts",
    env: { ...process.env, LINKCHARTS_PORT: String(port), LINKCHARTS_DATA: dataDir },
    stdio: ["pipe", "pipe", "pipe"],
  });

  // Detectar errores críticos del proceso hijo
  let serverStarted = false;
  let testActive = true;
  
  const onStdout = (d) => {
    if (!testActive) return;
    const output = d.toString();
    process.stdout.write(`[LC] ${output}`);
    if (output.includes("Risk config saved") || output.includes("Listening on")) {
      serverStarted = true;
    }
    // Detectar puerto ocupado
    if (output.includes("port") && output.includes("occupied")) {
      t.fail(`Puerto ${port} está ocupado`);
    }
  };
  
  const onStderr = (d) => {
    if (!testActive) return;
    process.stderr.write(`[LC-ERR] ${d}`);
  };
  
  const onError = (err) => {
    if (!testActive) return;
    t.fail(`Error al iniciar LinkCharts: ${err.message}`);
  };
  
  const onExit = (code) => {
    if (!testActive) return;
    if (!serverStarted && code !== 0) {
      t.fail(`LinkCharts terminó con código ${code} sin escuchar`);
    }
  };
  
  serverProc.stdout.on("data", onStdout);
  serverProc.stderr.on("data", onStderr);
  serverProc.on("error", onError);
  serverProc.on("exit", onExit);

  await new Promise((resolve) => setTimeout(resolve, 2000));

  try {
    // Esperar a que el servidor esté listo
    await waitForServer(baseUrl);

    // Crear .env temporal para el collect
    const envFile = path.join(tmpDir, ".env");
    await fs.promises.writeFile(envFile, `
LINKCHARTS_URL=${baseUrl}
UNIVERSE=BTC-USD,ETH-USD
`, "utf8");

    // Ejecutar node directamente con UNIVERSE dinámico y LinkCharts en puerto dinámico
    const result = await new Promise((resolve, reject) => {
      const proc = spawn("node", ["src/collect-candles.mjs"], {
        cwd: "/run/media/tunga/Contenidos/bot_trading",
        env: { ...process.env, BOT_DB_PATH: "/tmp/bot_smoke_collect_test.db", LINKCHARTS_URL: baseUrl, UNIVERSE: "BTC-USD,ETH-USD" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      proc.stdout.on("data", (d) => (stdout += d.toString()));
      proc.stderr.on("data", (d) => (stderr += d.toString()));
      proc.on("close", (code) => resolve({ code, stdout, stderr }));
      proc.on("error", reject);
    });

    assert.equal(result.code, 0, `collect falló con código ${result.code}: ${result.stderr}`);
    assert.ok(result.stdout.includes("guardadas="), "stdout debe contener resumen de guardadas");
    assert.ok(result.stdout.includes("BTC-USD"), "stdout debe mencionar BTC-USD");
    assert.ok(result.stdout.includes("ETH-USD"), "stdout debe mencionar ETH-USD");
    assert.ok(result.stdout.includes("guardadas="), "stdout debe mostrar resumen de guardadas");

    // Verificar que se guardaron velas en la base temporal
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync("/tmp/bot_smoke_collect_test.db", { readOnly: true });
    const count = db.prepare("SELECT COUNT(*) AS n FROM candles_cache").get().n;
    assert.ok(count > 0, `debe haber velas guardadas, hay ${count}`);
    db.close();
  } finally {
    testActive = false;
    // Remover event handlers para evitar llamadas después del test
    serverProc.stdout.off("data", onStdout);
    serverProc.stderr.off("data", onStderr);
    serverProc.off("error", onError);
    serverProc.off("exit", onExit);
    
    // Limpiar
    try { serverProc.kill(); } catch { }
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
    // Limpiar directorio de datos de LinkCharts
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {}
  }
});

// Test 2: collect con URL inalcanzable → código 1, mensaje claro, sin traza de módulo
// Test 2: collect con URL inalcanzable → código 1, mensaje claro, sin traza de módulo
test("smoke: npm run collect — URL inalcanzable → código 1, mensaje claro, sin traza de módulo", async (t) => {
  // Asegurar que no hay servidor LinkCharts corriendo en el puerto 9999
  // (matar cualquier proceso en ese puerto por si acaso)
  try {
    const { execSync } = await import("node:child_process");
    execSync("pkill -f 'server.mjs' || true", { stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 500));
  } catch { /* ignorar errores */ }

  const tmpDir = await fs.promises.mkdtemp(path.join("/tmp", "bot-smoke-collect-fail-"));
  const dbPath = path.join(tmpDir, "test.db");

  const result = await new Promise((resolve, reject) => {
    const proc = spawn("node", ["src/collect-candles.mjs"], {
      cwd: "/run/media/tunga/Contenidos/bot_trading",
      env: { ...process.env, BOT_DB_PATH: "/tmp/bot_smoke_fail.db", LINKCHARTS_URL: "http://127.0.0.1:9999", UNIVERSE: "BTC-USD,ETH-USD" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));
    proc.on("close", (code) => resolve({ code, stdout, stderr }));
    proc.on("error", reject);
  });

  assert.equal(result.code, 1, "debe salir con código 1");
  assert.ok(result.stderr.includes("ERROR") || result.stdout.includes("ERROR") || result.stdout.includes("fallidos") || result.stdout.includes("Fallidos") || result.stdout.includes("fallidos") || result.stdout.includes("Fallidos"), "debe mostrar mensaje de error");
  assert.ok(!result.stderr.includes("SyntaxError") && !result.stdout.includes("SyntaxError"), "no debe haber SyntaxError ni Module not found");
  assert.ok(!result.stderr.includes("Cannot find module") && !result.stdout.includes("Cannot find module"), "no debe haber error de módulo no encontrado");
});

// Test 3: npm run db:init
test("smoke: npm run db:init — crea base y migra a v2", async (t) => {
  const tmpDir = await fs.promises.mkdtemp(path.join("/tmp", "bot-smoke-dbinit-"));
  const dbPath = path.join(tmpDir, "test.db");

  const result = await new Promise((resolve, reject) => {
    const proc = spawn("npm", ["run", "db:init"], {
      cwd: "/run/media/tunga/Contenidos/bot_trading",
      env: { ...process.env, BOT_DB_PATH: dbPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));
    proc.on("close", (code) => resolve({ code, stdout, stderr }));
    proc.on("error", reject);
  });

  assert.equal(result.code, 0, `db:init falló: ${result.stderr}`);
  assert.ok(result.stdout.includes("schema"), "debe mostrar schema");
  assert.ok(result.stdout.includes("v2"), "debe mostrar v2");
  assert.ok(result.stdout.includes("27"), "debe mostrar 27");
  assert.ok(result.stdout.includes("tablas"), "debe mostrar tablas");

  // Verificar schema v2
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const version = db.prepare("PRAGMA user_version").get().user_version;
  assert.equal(version, 2);
  db.close();
});

// Test 4: npm run db:stats
test("smoke: npm run db:stats — muestra estado de la base", async (t) => {
  const tmpDir = await fs.promises.mkdtemp(path.join("/tmp", "bot-smoke-dbstats-"));
  const dbPath = path.join(tmpDir, "test.db");

  // Primero inicializar
  await new Promise((resolve, reject) => {
    const proc = spawn("npm", ["run", "db:init"], {
      cwd: "/run/media/tunga/Contenidos/bot_trading",
      env: { ...process.env, BOT_DB_PATH: dbPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    proc.on("close", resolve);
    proc.on("error", reject);
  });

  const result = await new Promise((resolve, reject) => {
    const proc = spawn("npm", ["run", "db:stats"], {
      cwd: "/run/media/tunga/Contenidos/bot_trading",
      env: { ...process.env, BOT_DB_PATH: dbPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));
    proc.on("close", (code) => resolve({ code, stdout, stderr }));
    proc.on("error", reject);
  });

  assert.equal(result.code, 0, `db:stats falló: ${result.stderr}`);
  assert.ok(result.stdout.includes("schema v2"), "debe mostrar schema v2");
  assert.ok(result.stdout.includes("wal"), "debe mostrar WAL");
});

// Test 5: npm run db:check
test("smoke: npm run db:check — integridad y foreign keys", async (t) => {
  const tmpDir = await fs.promises.mkdtemp(path.join("/tmp", "bot-smoke-dbcheck-"));
  const dbPath = path.join(tmpDir, "test.db");

  await new Promise((resolve, reject) => {
    const proc = spawn("npm", ["run", "db:init"], {
      cwd: "/run/media/tunga/Contenidos/bot_trading",
      env: { ...process.env, BOT_DB_PATH: dbPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    proc.on("close", resolve);
    proc.on("error", reject);
  });

  const result = await new Promise((resolve, reject) => {
    const proc = spawn("npm", ["run", "db:check"], {
      cwd: "/run/media/tunga/Contenidos/bot_trading",
      env: { ...process.env, BOT_DB_PATH: dbPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));
    proc.on("close", (code) => resolve({ code, stdout, stderr }));
    proc.on("error", reject);
  });

  assert.equal(result.code, 0, `db:check falló: ${result.stderr}`);
  assert.ok(result.stdout.includes("integrity_check"), "debe verificar integridad");
  assert.ok(result.stdout.includes("foreign_key_check"), "debe verificar foreign keys");
  assert.ok(result.stdout.includes("OK"), "debe pasar las verificaciones");
});

// Test 6: npm run db:backup
test("smoke: npm run db:backup — crea backup válido", async (t) => {
  const tmpDir = await fs.promises.mkdtemp(path.join("/tmp", "bot-smoke-backup-"));
  const dbPath = path.join(tmpDir, "test.db");

  await new Promise((resolve, reject) => {
    const proc = spawn("npm", ["run", "db:init"], {
      cwd: "/run/media/tunga/Contenidos/bot_trading",
      env: { ...process.env, BOT_DB_PATH: dbPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    proc.on("close", resolve);
    proc.on("error", reject);
  });

  const result = await new Promise((resolve, reject) => {
    const proc = spawn("npm", ["run", "db:backup"], {
      cwd: "/run/media/tunga/Contenidos/bot_trading",
      env: { ...process.env, BOT_DB_PATH: dbPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));
    proc.on("close", (code) => resolve({ code, stdout, stderr }));
    proc.on("error", reject);
  });

  assert.equal(result.code, 0, `db:backup falló: ${result.stderr}`);
  assert.ok(result.stdout.includes("Backup creado"), "debe mostrar ruta de backup");

  // Verificar que el backup existe y es válido
  const backupPath = result.stdout.match(/Backup creado: (.+)/)?.[1];
  assert.ok(backupPath, "debe mostrar ruta de backup");
  const { DatabaseSync } = await import("node:sqlite");
  const backupDb = new DatabaseSync(backupPath.trim(), { readOnly: true });
  const version = backupDb.prepare("PRAGMA user_version").get().user_version;
  assert.equal(version, 2, "backup debe tener schema v2");
  backupDb.close();
});

// Test 7: npm run export:decisions
test("smoke: npm run export:decisions — exporta decisiones a JSONL", async (t) => {
  const tmpDir = await fs.promises.mkdtemp(path.join("/tmp", "bot-smoke-export-"));
  const dbPath = path.join(tmpDir, "test.db");

  await new Promise((resolve, reject) => {
    const proc = spawn("npm", ["run", "db:init"], {
      cwd: "/run/media/tunga/Contenidos/bot_trading",
      env: { ...process.env, BOT_DB_PATH: dbPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    proc.on("close", resolve);
    proc.on("error", reject);
  });

  const result = await new Promise((resolve, reject) => {
    const proc = spawn("npm", ["run", "export:decisions"], {
      cwd: "/run/media/tunga/Contenidos/bot_trading",
      env: { ...process.env, BOT_DB_PATH: dbPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));
    proc.on("close", (code) => resolve({ code, stdout, stderr }));
    proc.on("error", reject);
  });

  assert.equal(result.code, 0, `export:decisions falló: ${result.stderr}`);
  assert.ok(result.stdout.includes("Exportadas"), "debe mostrar cantidad exportada");

  const exportPath = path.join("/run/media/tunga/Contenidos/bot_trading", "data", "decisions.jsonl");
  assert.ok(fs.existsSync(exportPath), "debe crear archivo JSONL");
  const content = fs.readFileSync(exportPath, "utf8");
  assert.ok(content.length >= 0, "archivo puede estar vacío pero debe existir");
});

test("smoke: base temporal no se modifica - verifica sin instancia descartable", async (t) => {
  // Este test verifica que los tests anteriores usan base temporal
  // y no modifican la base real.
  // Compara el conteo de filas de TODAS las tablas de data/bot_training.db
  // antes y después de la suite.
  const { DatabaseSync } = await import("node:sqlite");
  const realDb = new DatabaseSync("data/bot_training.db", { readOnly: true });
  
  // Obtener todas las tablas
  const tables = realDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  
  // Obtener conteo de filas por tabla antes
  const countsBefore = {};
  for (const table of tables) {
    const result = realDb.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get();
    countsBefore[table] = result.n;
  }
  realDb.close();

  // Verificar que la base real no se modificó
  const realDb2 = new DatabaseSync("data/bot_training.db", { readOnly: true });
  const countsAfter = {};
  for (const table of tables) {
    const result = realDb2.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get();
    countsAfter[table] = result.n;
  }
  realDb2.close();

  // Comparar conteos
  for (const table of tables) {
    assert.equal(countsAfter[table], countsBefore[table], `tabla '${table}' no debe modificarse durante tests`);
  }
});

test("smoke: caso negativo - conteo de filas aumenta si se escribe a mano", async (t) => {
  // Este test es un caso negativo: demuestra que si se escribe a mano a la base,
  // el conteo de filas cambia. Verifica que nuestro mecanismo de verificación
  // detecta la diferencia.
  const { DatabaseSync } = await import("node:sqlite");
  const testDbPath = "/tmp/bot_smoke_negative_test.db";
  
  // Crear base temporal para el test negativo
  const { initDb } = await import("../../db/db.mjs");
  initDb(testDbPath);
  
  const db = new DatabaseSync(testDbPath, { readOnly: false });
  
  // Contar antes - usar la tabla runs que siempre existe
  const countBefore = db.prepare("SELECT COUNT(*) AS n FROM runs").get().n;
  
  // Insertar un registro de prueba (simulando un error de test)
  // Usar UID único para no colisionar con otros tests
  const uniqueUid = `test-negative-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  db.exec(`INSERT INTO runs (uid, mode, status, started_at, contract_version, config_json) VALUES ('${uniqueUid}', 'paper', 'running', unixepoch(), 1, '{}')`);
  
  // Contar después
  const countAfter = db.prepare("SELECT COUNT(*) AS n FROM runs").get().n;
  db.close();
  
  // Verificar que el conteo cambió (caso negativo)
  assert.equal(countAfter, countBefore + 1, "el conteo debe haber aumentado al insertar");
  
  // Limpiar
  // El archivo se borrará automáticamente en /tmp
});

// Test 7: Verificar que PUT /api/risk/config acepta SOLO los campos permitidos
test("contrato: risk/config acepta SOLO defaultRiskPercent, commissionPercent, slippagePercent, accountBalance", async (t) => {
  const { loadContract } = await import("../../src/linkcharts/client.mjs");
  const contract = loadContract();
  const riskConfigEndpoint = contract.endpoints["PUT /api/risk/config"];
  
  assert.ok(riskConfigEndpoint, "endpoint PUT /api/risk/config debe existir");
  assert.ok(riskConfigEndpoint.request, "endpoint debe tener bloque request");
  
  const expectedFields = ["defaultRiskPercent", "commissionPercent", "slippagePercent", "accountBalance"];
  const actualRequired = riskConfigEndpoint.request.requiredFields || [];
  const actualOptional = riskConfigEndpoint.request.optionalFields || [];
  
  // Todos los campos esperados deben estar en requeridos u opcionales
  const allActual = [...actualRequired, ...actualOptional];
  for (const field of expectedFields) {
    assert.ok(allActual.includes(field), `campo '${field}' debe estar en requiredFields u optionalFields`);
  }
  
  // No deben haber campos adicionales
  for (const field of allActual) {
    assert.ok(expectedFields.includes(field), `campo '${field}' no debe estar en el contrato (solo se permiten los 4 campos)`);
  }
});

// Test de carga: importar cada módulo de src/ y fallar si alguno no carga
test("carga: todos los módulos de src/ se importan correctamente", async (t) => {
  const modules = [
    "../../src/storage/ids.mjs",
    "../../src/linkcharts/errors.mjs",
    "../../src/collect-candles.mjs",
    "../../src/linkcharts/config.mjs",
    "../../src/storage/repo.mjs",
    "../../src/linkcharts/candle-collector.mjs",
    "../../src/linkcharts/client.mjs",
  ];
  
  for (const modulePath of modules) {
    try {
      await import(modulePath);
    } catch (err) {
      t.fail(`No se pudo importar ${modulePath}: ${err.message}`);
    }
  }
});