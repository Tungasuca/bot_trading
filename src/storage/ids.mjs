// src/storage/ids.mjs — identificadores, hashes y claves canónicas.
// Sin dependencias: usa crypto del núcleo de Node.

import crypto from "node:crypto";

/** UUID v4 aleatorio para claves primarias lógicas (uid de runs, sim_runs, etc.). */
export function uid() {
  return crypto.randomUUID();
}

/** Hash SHA-256 hex de una cadena o de un objeto serializado a JSON determinista. */
export function hashSha256(input) {
  const data = typeof input === "string" ? input : JSON.stringify(input);
  return crypto.createHash("sha256").update(data).digest("hex");
}

/**
 * Clave de dedupe canónica para una decisión de ejecución.
 * Incluye símbolo, acción, cantidad, precio de entrada redondeado, minuto y decisionId
 * para evitar envíos duplicados tras un timeout de red.
 */
export function dedupeKey(symbol, action, qty, entryPrice, minute, decisionId) {
  const entryRounded = Math.round(Number(entryPrice) * 1e5) / 1e5;
  return `${symbol}|${action}|${qty}|${entryRounded}|${minute}|${decisionId}`;
}

/** Hash del dataset de velas (para result_hash de sim_runs). */
export function datasetHash(symbol, interval, rows) {
  const payload = JSON.stringify({ symbol, interval, count: rows.length, first: rows[0]?.time, last: rows[rows.length - 1]?.time });
  return hashSha256(payload);
}
