// db/db.mjs — apertura, migración y semillas de la base SQLite del bot.
// Sin dependencias: usa node:sqlite (Node >= 22.5; sin flag desde Node 23.4).

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 2;
export const PROJECT_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
export const DEFAULT_DB_PATH =
  process.env.BOT_DB_PATH || path.join(PROJECT_ROOT, "data", "bot_training.db");

const SCHEMA_FILE = path.join(PROJECT_ROOT, "db", "schema.sql");
const MIGRATIONS_DIR = path.join(PROJECT_ROOT, "db", "migrations");

/** Símbolos iniciales del universo paper. Se pueden ampliar con `npm run db:seed`. */
export const SEED_SYMBOLS = [
  { symbol: "BTC-USD", kind: "crypto", currency: "USD" },
  { symbol: "ETH-USD", kind: "crypto", currency: "USD" },
  { symbol: "SOL-USD", kind: "crypto", currency: "USD" },
];

/** Criterios del gate paper (prompt, sección 9) persistidos para que sean auditables. */
export const PAPER_GATE_DEFAULTS = {
  "paper_gate.min_days_consecutive": "14",
  "paper_gate.min_trades_closed": "30",
  "paper_gate.max_drawdown_pct": "5",
  "paper_gate.min_profit_factor": "1.3",
  "paper_gate.min_win_rate_pct": "40",
  "paper_gate.max_daily_loss_pct": "3",
};

/**
 * Abre la base. `create: true` crea el directorio y el archivo si no existen.
 * `readOnly: true` sirve para inspección y para el CLI.
 */
export function openDb(dbPath = DEFAULT_DB_PATH, { create = false, readOnly = false } = {}) {
  if (create) fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  if (!create && !fs.existsSync(dbPath)) {
    throw new Error(
      `No existe la base ${dbPath}. Inicializala con: npm run db:init (o BOT_DB_PATH=... npm run db:init)`,
    );
  }
  const db = new DatabaseSync(dbPath, { readOnly, timeout: 5000 });
  if (!readOnly) {
    // WAL: lecturas concurrentes (CLI, reportes) sin bloquear al bot.
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
    db.exec("PRAGMA busy_timeout = 5000;");
  }
  db.exec("PRAGMA foreign_keys = ON;");
  return db;
}

/**
 * Aplica schema.sql si la base está vacía (user_version = 0) o aplica la
 * migración v1→v2 (user_version = 1) usando db/migrations/0002_f7b_f10.sql.
 * Idempotente: si ya está en v2 no hace nada.
 *
 * Para la migración v1→v2 se sigue el protocolo seguro:
 *   1. foreign_keys = OFF (SQLite no permite ALTER CHECK / quitar NOT NULL con FK activas)
 *   2. BEGIN IMMEDIATE ... COMMIT
 *   3. foreign_keys = ON + PRAGMA foreign_key_check (verificación post-migración)
 * No hay migración inversa: se restaura el backup si falla.
 */
export function migrate(db) {
  const { user_version: version } = db.prepare("PRAGMA user_version").get();
  if (version === SCHEMA_VERSION) return { applied: false, version };
  if (version > SCHEMA_VERSION) {
    throw new Error(
      `La base es más nueva que el código (schema ${version} > ${SCHEMA_VERSION}). Actualizá el bot.`,
    );
  }
  if (version === 0) {
    // Base vacía: aplicar schema.sql completo (deja user_version = 1)
    const sql = fs.readFileSync(SCHEMA_FILE, "utf8");
    db.exec("BEGIN");
    try {
      db.exec(sql);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    // Después de aplicar schema.sql, la base está en v1. Aplicar la migración v1→v2.
    return migrateV1ToV2(db);
  }
  if (version !== 1) {
    throw new Error(
      `No hay migración automática de schema ${version} a ${SCHEMA_VERSION}. Revisá docs/ARQUITECTURA-DB.md.`,
    );
  }
  return migrateV1ToV2(db);
}

/**
 * Ejecuta la migración v1→v2 (db/migrations/0002_f7b_f10.sql) con el protocolo seguro:
 * foreign_keys = OFF, BEGIN IMMEDIATE ... COMMIT, luego foreign_keys = ON + foreign_key_check.
 */
function migrateV1ToV2(db) {
  const migrationFile = path.join(MIGRATIONS_DIR, "0002_f7b_f10.sql");
  if (!fs.existsSync(migrationFile)) {
    throw new Error(
      `No se encontró el archivo de migración ${migrationFile}. Revisá docs/ARQUITECTURA-DB.md.`,
    );
  }
  const sql = fs.readFileSync(migrationFile, "utf8");
  db.exec("PRAGMA foreign_keys = OFF;");
  try {
    db.exec(sql);
  } catch (err) {
    db.exec("PRAGMA foreign_keys = ON;");
    throw err;
  }
  db.exec("PRAGMA foreign_keys = ON;");
  const fkViolations = db.prepare("PRAGMA foreign_key_check").all();
  if (fkViolations.length > 0) {
    throw new Error(
      `Migración v1→v2 falló: ${fkViolations.length} violación(es) de clave foránea. ` +
        `Restaurá el backup y revisá docs/ARQUITECTURA-DB.md.`,
    );
  }
  return { applied: true, version: SCHEMA_VERSION };
}

/** Semillas idempotentes: símbolos del universo y estado inicial del bot. */
export function seed(db) {
  const insertSymbol = db.prepare(
    "INSERT OR IGNORE INTO symbols (symbol, kind, currency, qty_step) VALUES (?, ?, ?, ?)",
  );
  const insertKv = db.prepare("INSERT OR IGNORE INTO kv_state (key, value) VALUES (?, ?)");

  db.exec("BEGIN");
  try {
    for (const s of SEED_SYMBOLS) insertSymbol.run(s.symbol, s.kind, s.currency, "0.00000001");
    const defaults = {
      "bot.mode": "paper",
      "bot.paper_ok": "0",
      "bot.kill_switch": "0",
      "linkcharts.contract_version": "1",
      ...PAPER_GATE_DEFAULTS,
    };
    for (const [key, value] of Object.entries(defaults)) insertKv.run(key, value);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** Crea (si hace falta), migra y siembra. Devuelve la conexión abierta. */
export function initDb(dbPath = DEFAULT_DB_PATH) {
  const db = openDb(dbPath, { create: true });
  const migration = migrate(db);
  seed(db);
  return { db, dbPath, migration };
}

/** Conteo de filas por tabla, para `db:stats` y `init`. */
export function tableCounts(db) {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((r) => r.name);
  const out = {};
  for (const t of tables) {
    out[t] = db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n;
  }
  return out;
}

export function schemaInfo(db) {
  const tables = db
    .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .get().n;
  const views = db
    .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'view'")
    .get().n;
  const { user_version: version } = db.prepare("PRAGMA user_version").get();
  const { journal_mode: journalMode } = db.prepare("PRAGMA journal_mode").get();
  return { version, journalMode, tables, views };
}
