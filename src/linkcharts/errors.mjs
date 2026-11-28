// src/linkcharts/errors.mjs — clasificación de errores de LinkCharts.
// Cada error tiene un tipo, un indicador `retryable` y separación entre
// operaciones de lectura y escritura.

export class LinkChartsError extends Error {
  constructor(message, { status = null, code = null, body = null, url = "" } = {}) {
    super(message);
    this.name = "LinkChartsError";
    this.status = status;
    this.code = code;
    this.body = body;
    this.url = url;
  }
}

/**
 * Clasificación de errores de LinkCharts.
 * Devuelve un objeto con:
 *   - type:     categoría de error
 *   - code:     código de error específico
 *   - retryable: si la operación puede reintentarse
 *   - message:  mensaje legible
 */
export function classifyError(error) {
  if (error instanceof LinkChartsError) {
    return {
      type: error.code || "UNKNOWN",
      code: error.code,
      status: error.status,
      body: error.body,
      url: error.url,
      retryable: isRetryable(error.status, error.code),
      message: error.message,
    };
  }
  // Error de red / nodo
  return {
    type: "NETWORK",
    code: "NETWORK",
    status: null,
    body: null,
    url: "",
    retryable: true,
    message: error.message || String(error),
  };
}

/**
 * Determina si un error es reintentable.
 * Se reintenta solo para red, 502, 503 y 504.
 * Nunca para 400, 404, 422.
 */
export function isRetryable(status, code) {
  if (status === null) return true; // error de red
  if (status === 502 || status === 503 || status === 504) return true;
  return false;
}

/**
 * Indica si una operación de lectura puede reintentarse.
 * Las lecturas son reintentables para errores de red y 5xx.
 */
export function retryableRead(error) {
  const cls = classifyError(error);
  return cls.retryable;
}

/**
 * Indica si una operación de escritura puede reintentarse.
 * Las escrituras (POST de órdenes) NUNCA se reintentan a ciegas tras un
 * timeout; la reconciliación se encarga de verificar el estado (etapa F5).
 */
export function retryableWrite(error) {
  return false;
}

/**
 * Tipos de error reconocidos.
 */
export const ERROR_TYPES = {
  NETWORK: "NETWORK",
  TIMEOUT: "TIMEOUT",
  BAD_REQUEST: "BAD_REQUEST",
  NOT_FOUND: "NOT_FOUND",
  UNPROCESSABLE: "UNPROCESSABLE",
  UPSTREAM: "UPSTREAM",
  CONTRACT: "CONTRACT",
};
