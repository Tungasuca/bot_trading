#!/usr/bin/env node
// scripts/db.mjs — CLI de operación de la base local.
//
//   node scripts/db.mjs stats
//   node scripts/db.mjs check
//   node scripts/db.mjs sql "SELECT * FROM v_open_orders"
//   node scripts/db.mjs backup [--out archivo.db]
//   node scripts/db.mjs reset-kill --by "tu nombre" --note "revisado"
//   node scripts/db.mjs export-decisions [--out decisions.jsonl]

import fs from "node:fs";
import path from "node:path";
import {
  openDb,
  initDb,
  schemaInfo,
  tableCounts,
  DEFAULT_DB_PATH,
  PROJECT_ROOT,
} from "../db/db.mjs";

const argv = process.argv.slice(2);
const parsed = parseArgs(argv);
const cmd = parsed._[0] || "stats";
const dbPath = parsed.flags.db || process.env.BOT_DB_PATH || DEFAULT_DB_PATH;

function parseArgs(list) {
  const out = { _: [], flags: {} };
  const positionalOnly = [];
  let afterDoubleDash = false;
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (afterDoubleDash) { positionalOnly.push(a); continue; }
    if (a === "--") { afterDoubleDash = true; continue; }
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = list[i + 1];
      const value = next !== undefined && !next.startsWith("--") ? list[++i] : true;
      out.flags[key] = value;
    } else {
      positionalOnly.push(a);
    }
  }
  out._ = positionalOnly;
  return out;
}

function fmt(n) {
  return typeof n === "number" ? n.toLocaleString("es-AR", { maximumFractionDigits: 4 }) : String(n ?? "—");
}

function withDb(fn, { create = false } = {}) {
  const db = create ? initDb(dbPath).db : openDb(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function printStats(db) {
  const info = schemaInfo(db);
  const counts = tableCounts(db);
  const size = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
  const kv = Object.fromEntries(db.prepare("SELECT key, value FROM kv_state").all().map((r) => [r.key, r.value]));
  const activeKill = db
    .prepare("SELECT * FROM kill_switch WHERE deactivated_at IS NULL ORDER BY activated_at DESC LIMIT 1")
    .get();
  const gate = db.prepare("SELECT * FROM v_latest_gate").get();
  const today = db
    .prepare(
      `SELECT COALESCE(SUM(pnl_net), 0) AS pnl, COUNT(*) AS n
       FROM trades WHERE date(exit_at, 'unixepoch') = date('now')`,
    )
    .get();
  const decisionsToday = db
    .prepare(
      `SELECT status, COUNT(*) AS n FROM decisions
       WHERE date(decided_at, 'unixepoch') = date('now') GROUP BY status`,
    )
    .all();

  console.log("bot_training · estado de la base");
  console.log(`  archivo      ${dbPath}`);
  console.log(`  tamaño       ${(size / 1024).toFixed(1)} KiB · schema v${info.version} · ${info.journalMode}`);
  console.log(
    `  filas        runs ${fmt(counts.runs)} · decisiones ${fmt(counts.decisions)} · órdenes ${fmt(counts.orders)} · fills ${fmt(counts.fills)} · trades ${fmt(counts.trades)}`,
  );
  console.log(
    `  ahora        modo ${kv["bot.mode"] || "?"} · paper_ok ${kv["bot.paper_ok"]} · kill_switch ${activeKill ? "ACTIVO" : "inactivo"}`,
  );
  if (activeKill) {
    console.log(`               motivo: ${activeKill.reason} (desde ${new Date(activeKill.activated_at * 1000).toISOString()})`);
  }
  console.log(
    `  hoy (UTC)    PnL ${fmt(Number(today.pnl.toFixed ? today.pnl.toFixed(4) : today.pnl))} · trades ${today.n} · decisiones ${
      decisionsToday.map((d) => `${d.status}=${d.n}`).join(" ") || "0"
    }`,
  );
  if (gate) {
    console.log(
      `  gate         ${gate.paper_ok ? "PAPER_OK" : "pendiente"} · días ${gate.days_consecutive} · trades ${gate.trades_closed} · DD ${fmt(gate.max_drawdown_pct)}% · PF ${fmt(gate.profit_factor)} · WR ${fmt(gate.win_rate)}%`,
    );
  } else {
    console.log("  gate         sin evaluar (se calcula al cerrar el día)");
  }

  const decisions = db
    .prepare(
      `SELECT id, datetime(decided_at, 'unixepoch') AS ts, symbol, side, status,
              COALESCE(reject_code, '') AS reject_code, substr(motivo, 1, 44) AS motivo
       FROM decisions ORDER BY decided_at DESC, id DESC LIMIT 5`,
    )
    .all();
  if (decisions.length) {
    console.log("\n  últimas decisiones");
    for (const d of decisions) {
      console.log(`   #${d.id} ${d.ts} ${d.symbol} ${d.side} ${d.status}${d.reject_code ? ` [${d.reject_code}]` : ""} — ${d.motivo}`);
    }
  }

  const trades = db
    .prepare(
      `SELECT id, symbol, direction, pnl_net, exit_reason, datetime(exit_at, 'unixepoch') AS ts
       FROM trades ORDER BY exit_at DESC LIMIT 5`,
    )
    .all();
  if (trades.length) {
    console.log("\n  últimos trades");
    for (const t of trades) {
      console.log(`   #${t.id} ${t.ts} ${t.symbol} ${t.direction} ${t.exit_reason} PnL ${fmt(t.pnl_net)}`);
    }
  }
}

function printCheck(db) {
  const integrity = db.prepare("PRAGMA integrity_check").get();
  const fk = db.prepare("PRAGMA foreign_key_check").all();
  const unresolved = db.prepare("SELECT COUNT(*) AS n FROM v_unresolved_risk").get().n;
  const orphans = db
    .prepare(
      `SELECT COUNT(*) AS n FROM fills f
       LEFT JOIN orders o ON o.id = f.order_id
       WHERE f.order_id IS NOT NULL AND o.id IS NULL`,
    )
    .get().n;

  console.log("bot_training · chequeo de integridad");
  console.log(`  integrity_check   ${integrity.integrity_check}`);
  console.log(`  foreign_key_check ${fk.length === 0 ? "OK" : `${fk.length} violación(es)`}`);
  console.log(`  fills huérfanos   ${orphans}`);
  console.log(`  riesgos abiertos  ${unresolved}`);
  if (fk.length) {
    for (const row of fk.slice(0, 10)) console.log(`   ${row.table} → ${row.parent} (rowid ${row.rowid})`);
  }
  if (integrity.integrity_check !== "ok" || fk.length || orphans) process.exitCode = 1;
}

function runSql(db, query) {
  if (/;\s*\S/.test(query)) throw new Error("Una sola sentencia por invocación (sin ';' intermedio).");
  const clean = query.trim().replace(/;$/, "");
  const readOnly = /^(select|with|pragma|explain)\b/i.test(clean);
  if (!readOnly && !parsed.flags.write) {
    throw new Error("Sentencia de escritura bloqueada. Repetí con --write si es intencional.");
  }
  if (readOnly) {
    const rows = db.prepare(clean).all();
    console.log(JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  } else {
    db.exec(clean);
    console.log("OK");
  }
}

function backup(db) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dest = path.resolve(parsed.flags.out || path.join(PROJECT_ROOT, "data", `backup-${stamp}.db`));
  if (fs.existsSync(dest)) throw new Error(`Ya existe ${dest}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
  console.log(`Backup creado: ${dest}`);
}

function resetKillSwitch(db) {
  const by = parsed.flags.by;
  const note = parsed.flags.note;
  if (!by || by === true) throw new Error('Falta --by "quién autoriza" (queda en la auditoría).');
  const active = db.prepare("SELECT * FROM kill_switch WHERE deactivated_at IS NULL").all();
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE kill_switch SET deactivated_at = unixepoch(), reset_by = ?, note = ? WHERE deactivated_at IS NULL").run(String(by), note && note !== true ? String(note) : null);
    db.prepare("UPDATE kv_state SET value = '0', updated_at = unixepoch() WHERE key = 'bot.kill_switch'").run();
    db.prepare("UPDATE risk_events SET resolved_at = unixepoch() WHERE resolved_at IS NULL AND kind = 'kill_switch'").run();
    db.prepare("INSERT INTO risk_events (ts, kind, severity, message, detail_json) VALUES (unixepoch(), 'kill_switch', 'info', ?, ?)").run(
      `Kill switch reseteado manualmente por ${by}`,
      JSON.stringify({ by, note: note && note !== true ? note : null, closed: active.length }),
    );
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  console.log(`Kill switch reseteado. Eventos cerrados: ${active.length}.`);
}

function exportDecisions(db) {
  const dest = path.resolve(parsed.flags.out || path.join(PROJECT_ROOT, "data", "decisions.jsonl"));
  const rows = db
    .prepare(
      `SELECT d.id, d.decided_at, d.symbol, d.side, d.status, d.reject_code, d.reject_reason,
              d.motivo, d.qty_final, d.entry_price, d.stop_price, d.tp_price, d.order_id,
              o.status AS order_status, o.fill_price
       FROM decisions d
       LEFT JOIN orders o ON o.id = d.order_id
       ORDER BY d.decided_at, d.id`,
    )
    .all();
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
  console.log(`Exportadas ${rows.length} decisiones → ${dest}`);
}

try {
  switch (cmd) {
    case "init":
      withDb((db) => {
        const info = schemaInfo(db);
        console.log(`Base lista: ${dbPath} (schema v${info.version})`);
      }, { create: true });
      break;
    case "stats":
      withDb(printStats);
      break;
    case "check":
      withDb(printCheck);
      break;
    case "sql": {
      const query = parsed._[1];
      if (!query) throw new Error('Uso: node scripts/db.mjs sql "SELECT ..."');
      withDb((db) => runSql(db, query));
      break;
    }
    case "backup":
      withDb(backup);
      break;
    case "reset-kill":
      withDb(resetKillSwitch);
      break;
    case "export-decisions":
      withDb(exportDecisions);
      break;
    case "help":
    case "--help":
      console.log(
        "Comandos: stats | check | sql <query> | backup [--out f] | reset-kill --by X | export-decisions [--out f]",
      );
      break;
    default:
      console.error(`Comando desconocido: ${cmd}`);
      console.error("Probá: node scripts/db.mjs help");
      process.exit(1);
  }
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
