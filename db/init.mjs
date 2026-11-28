#!/usr/bin/env node
// db/init.mjs — habilita la base local del bot (crear, migrar, sembrar).

import fs from "node:fs";
import { initDb, schemaInfo, tableCounts, DEFAULT_DB_PATH } from "./db.mjs";

const dbPath = process.env.BOT_DB_PATH || DEFAULT_DB_PATH;

try {
  const { db, migration } = initDb(dbPath);
  const info = schemaInfo(db);
  const counts = tableCounts(db);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const bytes = fs.statSync(dbPath).size;

  console.log("bot_training · SQLite");
  console.log(`  archivo      ${dbPath}`);
  console.log(`  tamaño       ${(bytes / 1024).toFixed(0)} KiB`);
  console.log(`  schema       v${info.version}${migration.applied ? " (recién aplicado)" : " (sin cambios)"}`);
  console.log(`  journal      ${info.journalMode}`);
  console.log(`  tablas       ${info.tables} · vistas ${info.views}`);
  console.log(`  filas        ${total}`);
  const symbols = db.prepare("SELECT symbol, currency FROM symbols ORDER BY symbol").all();
  console.log(`  universo     ${symbols.map((s) => `${s.symbol} (${s.currency})`).join(", ")}`);
  console.log(`  gate paper   ${db.prepare("SELECT value FROM kv_state WHERE key = 'bot.paper_ok'").get()?.value === "1" ? "OK" : "pendiente"}`);
  console.log("\nListo. Siguiente paso: npm run db:stats");
  db.close();
} catch (err) {
  console.error(`No se pudo inicializar la base: ${err.message}`);
  process.exit(1);
}
