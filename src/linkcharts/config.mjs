// src/linkcharts/config.mjs — configuración del cliente LinkCharts.
// Lee .env de forma mínima (sin dependencia dotenv). Todos los valores son
// sobrescribibles por variables de entorno.

import fs from "node:fs";

const ENV_FILE = ".env";

/** Lee .env y devuelve un objeto con las variables definidas. No sobrescribe variables de entorno existentes. */
function loadEnv() {
  const env = { ...process.env };
  try {
    if (fs.existsSync(ENV_FILE)) {
      const lines = fs.readFileSync(ENV_FILE, "utf8").split("\n");
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq < 0) continue;
        const key = trimmed.slice(0, eq).trim();
        let value = trimmed.slice(eq + 1).trim();
        // Quitar comillas circundantes
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        }
        if (!(key in process.env)) env[key] = value;
      }
    }
  } catch {
    // Si no se puede leer .env, seguimos con process.env
  }
  return env;
}

const ENV = loadEnv();

/** Versión del contrato de LinkCharts que el bot espera. */
export const CONTRACT_VERSION = 1;

/** URL base de LinkCharts. */
export const BASE_URL = ENV.LINKCHARTS_URL || "http://127.0.0.1:5174";

/** Token de autenticación (opcional; LinkCharts hoy no usa auth). */
export const TOKEN = ENV.LINKCHARTS_TOKEN || "";

/** Timeout por defecto para peticiones HTTP (ms). */
export const TIMEOUT_MS = Number(ENV.LINKCHARTS_TIMEOUT_MS || 15000);

/** User-Agent que el cliente envía en cada petición. */
export const USER_AGENT = "bot-training/1.0 (linkcharts-client)";

/** Intervalo por defecto para velas. */
export const DEFAULT_INTERVAL = "1d";

/** Símbolos por defecto (solo como fallback documentado, no para uso silencioso). */
const DEFAULT_UNIVERSE_FALLBACK = "BTC-USD,ETH-USD";

/**
 * Valida que UNIVERSE esté definida explícitamente (en process.env o .env).
 * Lanza Error con mensaje claro si no está definida o tiene problemas.
 * NO usa DEFAULT_UNIVERSE silenciosamente.
 */
export function validateUniverse() {
  // Prioridad: process.env > .env (ENV ya combina ambos, pero process.env tiene prioridad en loadEnv)
  const raw = ENV.UNIVERSE;
  if (!raw || !raw.trim()) {
    throw new Error("UNIVERSE no está definida. Debe configurarse en .env o como variable de entorno (ej: UNIVERSE=BTC-USD,ETH-USD)");
  }
  const symbols = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (symbols.length === 0) {
    throw new Error("UNIVERSE no contiene símbolos válidos");
  }
  const seen = new Set();
  for (const s of symbols) {
    if (!s) {
      throw new Error("UNIVERSE contiene símbolo vacío");
    }
    if (seen.has(s)) {
      throw new Error(`Símbolo duplicado en UNIVERSE: ${s}`);
    }
    seen.add(s);
  }
  return symbols;
}

/** Valida UNIVERSE al cargar el módulo. Lanza si no está definida. */
export const UNIVERSE = validateUniverse();

export { ENV };
