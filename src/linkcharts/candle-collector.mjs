// src/linkcharts/candle-collector.mjs — recolector de velas para LinkCharts.
// Descarga ventanas de /api/chart y las guarda en candles_cache mediante
// upsertCandles() del DAO. No importa el cliente HTTP; lo recibe como parámetro.
// No importa nada del DAO; recibe upsertCandles como parámetro.

/** Segundos por intervalo de vela, según lo que acepta LinkCharts (verificado contra servidor real).
 *  1h y 1w son rechazados con 400 por LinkCharts. 1mo se excluye del recolector porque su
 *  duración es variable (28-31 días) y no hay un mapeo estable a segundos.
 */
const INTERVAL_SECONDS = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "60m": 3600,
  "1d": 86400,
};

/** Margen de cierre: una vela cuyo cierre (time + intervalo) esté a menos de este
 *  margen de "ahora" se considera en curso y no se guarda. Valor en milisegundos. */
export const CANDLE_CLOSE_GRACE_MS = 5000;

const GRACE_SECONDS = CANDLE_CLOSE_GRACE_MS / 1000;

/** Resultado de una corrida de recolección. */
export class CollectResult {
  constructor() {
    this.guardadas = 0;
    this.descartadas = 0;
    this.fallidos = [];
    this.provenientes_fallback = 0; // velas que vinieron de proveedor fallback
    this.sin_source_id = 0;         // velas sin source.id
    this.fuente_inesperada = 0;     // velas donde source no coincide con el esperado
  }
}

/**
 * Descarga velas de /api/chart para cada símbolo e intervalo y las guarda
 * en candles_cache con source="linkcharts:<proveedor_id>", de forma idempotente.
 *
 * @param {Object} db - conexión SQLite (node:sqlite)
 * @param {Object} linkchartsClient - cliente con método chart(symbol, interval)
 * @param {Function} upsertCandles - función del DAO para guardar velas
 * @param {Object} opts - { symbols: string[], interval: string, now?: number, expectedSourceId?: string }
 *   - now: reloj inyectado en SEGUNDOS epoch (default: Date.now()/1000).
 *     Las velas cuyo cierre (time + intervalSeconds) sea > now - GRACE_SECONDS
 *     se consideran en curso y NO se guardan; la siguiente corrida las reemplazará.
 *   - expectedSourceId: fuente esperada (sin prefijo "linkcharts:"). Si el source devuelto
 *     difiere, se cuenta en fuente_inesperada y la vela NO se guarda.
 * @returns {CollectResult} { guardadas, descartadas, fallidos: [{symbol, error}], provenientes_fallback, sin_source_id, fuente_inesperada }
 */
export async function collectCandles(db, linkchartsClient, upsertCandles, { symbols, interval, now = Date.now() / 1000, expectedSourceId }) {
  const intervalSeconds = INTERVAL_SECONDS[interval];
  if (intervalSeconds === undefined) {
    throw new Error(`Intervalo no soportado: ${interval}. Válidos: ${Object.keys(INTERVAL_SECONDS).join(", ")}`);
  }

  const result = new CollectResult();

  for (const symbol of symbols) {
    try {
      const data = await linkchartsClient.chart(symbol, interval);
      const candles = data.candles || [];
      const providerId = data.source?.id;
      const isFallback = data.fallback && data.fallback.length > 0;
      const sourceId = providerId ? `linkcharts:${providerId}` : "linkcharts:unknown";

      // Verificar si el source coincide con el esperado
      if (expectedSourceId && providerId && `linkcharts:${providerId}` !== `linkcharts:${expectedSourceId}`) {
        result.fuente_inesperada++;
        result.descartadas += candles.length; // Contar todas las velas como descartadas
        if (isFallback) result.provenientes_fallback += candles.length;
        continue; // No procesar velas de fuente inesperada
      }

      const rows = [];

      for (const c of candles) {
        // Descartar velas con valores no finitos o high < low
        if (!Number.isFinite(c.open) || !Number.isFinite(c.high) || !Number.isFinite(c.low) || !Number.isFinite(c.close)) {
          result.descartadas++;
          continue;
        }
        if (c.high < c.low) {
          result.descartadas++;
          continue;
        }

        const closeTime = c.time + intervalSeconds; // time está en segundos, intervalSeconds en segundos
        if (closeTime > now - GRACE_SECONDS) {
          // Vela en curso: no se guarda como definitiva.
          // La siguiente corrida la reemplazará si cerró.
          result.descartadas++;
          continue;
        }

        if (!providerId) result.sin_source_id++;
        if (isFallback) {
          result.provenientes_fallback++;
        }

        rows.push({
          symbol,
          interval,
          time: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume ?? null,
          source: sourceId,
        });
      }

      if (rows.length > 0) {
        upsertCandles(db, rows);
        result.guardadas += rows.length;
      }
    } catch (err) {
      result.fallidos.push({
        symbol,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return result;
}