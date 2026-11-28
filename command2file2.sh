#!/usr/bin/env bash

LOG="resultados.log"

run() {
  printf '\n===== %s =====\n' "$1" | tee -a "$LOG"
  shift

  "$@" 2>&1 | tee -a "$LOG"
  status=${PIPESTATUS[0]}

  printf 'Código de salida: %s\n' "$status" | tee -a "$LOG"
}

: > "$LOG"  # Vacía el archivo anterior; quita esta línea para añadir resultados.

run "1. MATIC-USD: rango y fuente" \
  npm run db:sql "SELECT symbol, interval, source, COUNT(*) AS velas, datetime(MIN(time),'unixepoch') AS desde, datetime(MAX(time),'unixepoch') AS hasta FROM candles_cache WHERE symbol='MATIC-USD' GROUP BY symbol, interval, source"

run "2. Frescura de todas las series" \
  npm run db:sql "SELECT symbol, interval, datetime(MAX(time),'unixepoch') AS hasta FROM candles_cache GROUP BY symbol, interval ORDER BY hasta, symbol"

run "3. Huecos en todas las series" \
  npm run db:sql "SELECT symbol, interval, COUNT(*) AS velas, CASE interval WHEN '60m' THEN (MAX(time)-MIN(time))/3600+1 WHEN '1d' THEN (MAX(time)-MIN(time))/86400+1 END AS esperadas FROM candles_cache GROUP BY symbol, interval"

run "4. POL-USD en LinkCharts" \
  bash -c 'curl -sS -m 20 "http://127.0.0.1:5174/api/chart?symbol=POL-USD&interval=1d" -o /tmp/pol.json -w "HTTP %{http_code}\n" &&
    node -e "const j=JSON.parse(require(\"fs\").readFileSync(\"/tmp/pol.json\",\"utf8\")); const c=j.candles||[]; console.log(\"fuente:\", j.source&&j.source.id, \"velas:\", c.length, \"primera:\", c.length&&new Date(c[0].time*1000).toISOString(), \"ultima:\", c.length&&new Date(c[c.length-1].time*1000).toISOString())"'

