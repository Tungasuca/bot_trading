// src/linkcharts/client.mjs — cliente HTTP para LinkCharts (contrato v1).
// Un método por endpoint; cero URLs armadas fuera del cliente.
// Reintentos con backoff solo para red / 502 / 503 / 504. Nunca para 400/404/422.
// Los POST de orden no se reintentan a ciegas tras un timeout (la reconciliación es de F5).

import { CONTRACT_VERSION, BASE_URL, TOKEN, TIMEOUT_MS, USER_AGENT } from "./config.mjs";
import { LinkChartsError, classifyError, isRetryable, retryableRead, retryableWrite } from "./errors.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Carga el descriptor de contrato v1.json.
 */
export function loadContract() {
  const contractPath = join(__dirname, "../../contract/v1.json");
  const text = readFileSync(contractPath, "utf8");
  return JSON.parse(text);
}

/**
 * Valida un símbolos contra el patrón del contrato.
 * @param {string} symbol - Símbolo a validar
 * @returns {boolean} true si es válido
 */
function validateSymbol(symbol) {
  const contract = loadContract();
  const pattern = new RegExp(contract.symbolPattern, contract.symbolPatternFlags);
  return pattern.test(symbol);
}

/**
 * Valida que el body de una petición cumpla con el contrato.
 * - Campos requeridos presentes
 * - Campos desconocidos rechazados SIEMPRE (fail-closed)
 * - Al menos un campo presente (si atLeastOne)
 * @param {string} endpoint - Nombre del endpoint
 * @param {Object} body - Body a validar
 * @param {Object} contract - Contrato cargado
 * @param {string} method - Método HTTP (POST, PUT, PATCH)
 * @throws LinkChartsError si la validación falla
 */
function validateRequest(endpoint, body, contract, method = null) {
  const ep = contract.endpoints[endpoint];
  if (!ep) {
    throw new LinkChartsError(`Endpoint '${endpoint}' no definido en contract/v1.json`, {
      status: null, code: "CONTRACT", body: null, url: endpoint,
    });
  }

  const req = ep.request;
  // Fail-closed: para métodos de escritura, exigir schema de request
  if (!req) {
    if (method === "POST" || method === "PUT" || method === "PATCH") {
      throw new LinkChartsError(
        `Validación: ${endpoint} → método ${method} sin schema de request definido en contrato (fail-closed)`,
        { status: null, code: "VALIDATION", body, url: endpoint }
      );
    }
    return; // GET/DELETE sin schema de request son válidos
  }

  const { requiredFields, optionalFields, atLeastOne } = req;

  // Validar que body sea un objeto válido (no null, no array, no texto primitivo)
  if (body !== null && body !== undefined) {
    if (typeof body !== "object") {
      throw new LinkChartsError(
        `Validación: ${endpoint} → body debe ser un objeto, recibido ${typeof body}`,
        { status: null, code: "VALIDATION", body, url: endpoint }
      );
    }
    if (Array.isArray(body)) {
      throw new LinkChartsError(
        `Validación: ${endpoint} → body no puede ser un array`,
        { status: null, code: "VALIDATION", body, url: endpoint }
      );
    }
  }

  // Validar símbolo si está presente
  if (body && typeof body === "object" && body.symbol !== undefined) {
    if (!validateSymbol(body.symbol)) {
      throw new LinkChartsError(
        `Validación: symbol '${body.symbol}' no cumple patrón ${contract.symbolPattern}`,
        { status: null, code: "VALIDATION", body, url: endpoint }
      );
    }
  }

  // Validar campos requeridos (tratar undefined como ausente)
  const missing = [];
  for (const field of (requiredFields || [])) {
    if (body === null || body === undefined || body[field] === undefined) {
      missing.push(field);
    }
  }
  if (missing.length > 0) {
    throw new LinkChartsError(
      `Validación: ${endpoint} → campos requeridos faltantes: ${missing.join(", ")}`,
      { status: null, code: "VALIDATION", body, url: endpoint }
    );
  }

  // Validar campos desconocidos - SIEMPRE (fail-closed)
  const allowed = new Set([...(requiredFields || []), ...(optionalFields || [])]);
  if (body && typeof body === "object") {
    for (const key of Object.keys(body)) {
      if (!allowed.has(key)) {
        throw new LinkChartsError(
          `Validación: ${endpoint} → campo desconocido '${key}'`,
          { status: null, code: "VALIDATION", body, url: endpoint }
        );
      }
    }
  }

  // Validar al menos uno si está marcado
  if (atLeastOne && (!body || typeof body !== "object" || Object.keys(body).length === 0)) {
    throw new LinkChartsError(
      `Validación: ${endpoint} → se requiere al menos un campo`,
      { status: null, code: "VALIDATION", body, url: endpoint }
    );
  }
}

/**
 * Valida que una respuesta del servidor cumpla con los campos requeridos
 * del contrato para el endpoint dado.
 * Lanza LinkChartsError con type='CONTRACT' si falta algo.
 */
export function assertContract(endpoint, data, contract) {
  const ep = contract.endpoints[endpoint];
  if (!ep) {
    throw new LinkChartsError(`Contrato: endpoint '${endpoint}' no definido en contract/v1.json`, {
      status: null,
      code: "CONTRACT",
      body: null,
      url: endpoint,
    });
  }

  const missing = [];
  for (const field of ep.requiredFields || []) {
    if (data === null || data === undefined || !(field in data)) {
      missing.push(field);
    }
  }

  if (missing.length > 0) {
    throw new LinkChartsError(
      `LinkCharts API contract mismatch: ${endpoint} → falta '${missing.join(
        ", "
      )}' (esperado v1)`,
      { status: null, code: "CONTRACT", body: data, url: endpoint }
    );
  }

  return data;
}

/**
 * Ejecuta una petición HTTP con timeout, reintentos selectivos y verificación de contrato.
 *
 * @param {string} method - Método HTTP (GET, POST, PUT)
 * @param {string} endpoint - Nombre del endpoint en contract/v1.json (ej. "GET /api/risk/config")
 * @param {Object} options - Opciones de la petición
 * @param {Object} [options.query] - Parámetros de query string
 * @param {any} [options.body] - Cuerpo JSON de la petición
 * @param {number} [options.timeoutMs] - Timeout en ms
 * @param {number} [options.maxRetries] - Número máximo de reintentos (solo lectura/red/5xx)
 * @param {boolean} [options.isWrite] - Si es una operación de escritura (POST de orden)
 * @param {boolean} [options.validateContract] - Si validar el contrato de respuesta
 * @returns {Promise<any>} Datos de la respuesta
 */
async function request(method, endpoint, options = {}) {
  const {
    query,
    body,
    timeoutMs = TIMEOUT_MS,
    maxRetries = 3,
    isWrite = false,
    validateContract = true,
    skipRequestValidation = false,
  } = options;

  const contract = loadContract();
  const ep = contract.endpoints[endpoint];
  if (!ep) {
    throw new LinkChartsError(`Endpoint '${endpoint}' no definido en contract/v1.json`, {
      status: null,
      code: "CONTRACT",
      url: endpoint,
    });
  }

  // Validar solicitud contra el contrato (antes de hacer la petición)
  if (body !== undefined && !skipRequestValidation) {
    validateRequest(endpoint, body, contract, method);
  }

  const pathMatch = endpoint.match(/^(GET|POST|PUT)\s+(\/.+)$/);
  const path = pathMatch ? pathMatch[2] : endpoint;
  const fullUrl = new URL(BASE_URL + path);

  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) fullUrl.searchParams.set(k, String(v));
    }
  }

  const headers = {
    Accept: "application/json",
    "X-LinkCharts-Contract": String(CONTRACT_VERSION),
    "User-Agent": USER_AGENT,
    ...(TOKEN && { "Authorization": `Bearer ${TOKEN}` }),
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(fullUrl.toString(), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);

      const text = await res.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }

      if (!res.ok) {
        const message =
          data && typeof data === "object" && data.error
            ? data.error
            : `HTTP ${res.status}`;
        const err = new LinkChartsError(message, {
          status: res.status,
          code: String(res.status),
          body: data,
          url: fullUrl.toString(),
        });

        // No reintentar escrituras (POST de orden) nunca
        if (isWrite) throw err;

        // Reintentar solo para red / 502 / 503 / 504
        if (attempt < maxRetries && isRetryable(res.status, String(res.status))) {
          lastError = err;
          await backoff(attempt);
          continue;
        }
        throw err;
      }

      if (validateContract) {
        assertContract(endpoint, data, contract);
      }
      return data;
    } catch (err) {
      clearTimeout(timer);

      // Si ya es un LinkChartsError, usarlo directamente
      if (err instanceof LinkChartsError) {
        lastError = err;
        // No reintentar escrituras
        if (isWrite) throw err;
        // Reintentar solo errores de red y 5xx
        if (attempt < maxRetries && isRetryable(err.status, err.code)) {
          await backoff(attempt);
          continue;
        }
        throw err;
      }

      // Error de red / nodo
      lastError = err;
      if (isWrite) throw err;
      if (attempt < maxRetries && isRetryable(null, null)) {
        await backoff(attempt);
        continue;
      }
      // Envolver error de red en LinkChartsError con status null
      throw new LinkChartsError(err.message || String(err), { status: null, code: "NETWORK", body: null, url: fullUrl.toString() });
    }
  }

  throw lastError;
}

/**
 * Función de sueño inyectable para tests. Por defecto usa setTimeout.
 * Los tests pueden reemplazarla con setSleep(fn) para evitar esperas reales.
 */
let _sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Reemplaza la función de sueño interna. Útil en tests para evitar esperas reales.
 */
export function setSleep(fn) {
  _sleep = fn;
}

/**
 * Espera con backoff exponencial antes del siguiente reintento.
 * @param {number} attempt - Número del intento actual (0-indexed)
 */
function backoff(attempt) {
  const delay = Math.min(500 * Math.pow(2, attempt), 5000);
  return _sleep(delay);
}

/**
 * Crea un cliente tipado con un método por endpoint.
 */
export function createClient() {
  return {
    // ---------------- market data ----------------
    chart: (symbol, interval = "1d") =>
      request("GET", "GET /api/chart", { query: { symbol, interval } }),
    quotes: (symbols) =>
      request("GET", "GET /api/quotes", {
        query: { symbols: Array.isArray(symbols) ? symbols.join(",") : symbols },
      }),
    search: (q) => request("GET", "GET /api/search", { query: { q } }),
    providers: () => request("GET", "GET /api/providers"),
    screenerMeta: () => request("GET", "GET /api/screener/meta"),
    performance: (symbols) =>
      request("GET", "GET /api/perf", {
        query: { symbols: Array.isArray(symbols) ? symbols.join(",") : symbols },
      }),
    userdata: () => request("GET", "GET /api/userdata"),
    atr: (symbol, interval = "1d", period = 14) =>
      request("GET", "GET /api/indicators/atr", {
        query: { symbol, interval, period },
      }),

    // ---------------- risk ----------------
    riskConfig: () => request("GET", "GET /api/risk/config"),
    setRiskConfig: (patch) => request("PUT", "PUT /api/risk/config", { body: patch }),
    accountMetrics: (currency) =>
      request("GET", "GET /api/account/metrics", {
        query: currency ? { currency } : undefined,
      }),
    calculatePosition: (payload) =>
      request("POST", "POST /api/risk/calculate-position", { body: payload }),

    // ---------------- trading ----------------
    tradingState: () => request("GET", "GET /api/trading/state"),
    placeOrder: (order) =>
      request("POST", "POST /api/trading/order", { body: order, isWrite: true }),
    tick: (payload = {}) =>
      request("POST", "POST /api/trading/tick", {
        body: payload,
        isWrite: true,
      }),
  };
}

export { LinkChartsError, classifyError, isRetryable, retryableRead, retryableWrite, request, validateRequest, validateSymbol };
