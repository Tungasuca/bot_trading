#!/usr/bin/env bash

LOG="resultados.log"

run() {
  echo -e "\n===== $* =====" | tee -a "$LOG"
  "$@" 2>&1 | tee -a "$LOG"
  status=${PIPESTATUS[0]}
  echo "Código de salida: $status" | tee -a "$LOG"
}

: > "$LOG"  # Vacía el archivo anterior; quita esta línea para añadir al final.

run npm run db:backup
run npm run collect
run npm run db:sql "SELECT symbol, interval, source, COUNT(*) AS velas, datetime(MAX(time),'unixepoch') AS hasta FROM candles_cache GROUP BY symbol, interval, source ORDER BY symbol, interval"
run npm run collect
run npm run db:sql "SELECT COUNT(*) AS velas FROM candles_cache"
