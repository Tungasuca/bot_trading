// scripts/verify.mjs — verificación reproducible de tests
// Genera reporte con hash determinístico (sin duraciones)

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.dirname(__dirname);

async function runTests(testFiles) {
  const result = await new Promise((resolve) => {
    const proc = spawn("node", ["--test", ...testFiles], {
      cwd: PROJECT_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (d) => stdout += d);
    proc.stderr.on("data", (d) => stderr += d);

    proc.on("close", (code) => resolve({ code, stdout, stderr }));
  });

  return result;
}

function parseTestOutput(output) {
  // Parse individual test results
  const testResults = [];
  const testResultPattern = /^(?<status>✔|✘) (?<name>.+) \((?<time>[\d.]+)ms\)$/;
  const summaryPattern = /ℹ\s+(?<key>\w+)\s+(?<value>\d+)/;

  for (const line of output.split("\n")) {
    const resultMatch = testResultPattern.exec(line);
    if (resultMatch) {
      testResults.push({
        name: resultMatch.groups.name,
        status: resultMatch.groups.status,
      });
    }
  }

  // Parse summary
  const summary = {};
  for (const line of output.split("\n")) {
    const match = summaryPattern.exec(line);
    if (match) {
      summary[match.groups.key] = parseInt(match.groups.value);
    }
  }

  return { testResults, summary };
}

async function countTestsByFile(testFiles) {
  const counts = {};
  
  for (const file of testFiles) {
    const content = fs.readFileSync(file, "utf8");
    const matches = content.match(/^test\(/gm);
    const count = matches ? matches.length : 0;
    const relativePath = path.relative(PROJECT_ROOT, file);
    counts["" + count] = relativePath;
  }
  
  return counts;
}

function generateReport(testResults, summary, testFiles, output) {
  const now = new Date();
  const date = now.toISOString().split("T")[0];
  const time = now.toISOString().split("T")[1].replace(/:/g, "-").split(".")[0];
  const reportPath = path.join(PROJECT_ROOT, "reports", `verify-${date}T${time}.txt`);

  const passed = summary.pass || 0;
  const failed = summary.fail || 0;
  const total = summary.tests || 0;
  const skipped = summary.skip || 0;
  const cancelled = summary.cancelled || 0;

  // Generate lines without timestamps for hash: "nombre + resultado" (sorted by name)
  const hashLines = testResults.map(t => `${t.name}:${t.status === "✔" ? "PASS" : "FAIL"}`).sort();
  const hashContent = hashLines.join("\n");
  const sha256 = createHash("sha256").update(hashContent).digest("hex");

  let report = `--- VERIFICATION REPORT ---\n`;
  report += `Fecha: ${date}\n`;
  report += `Total: ${total}\n`;
  report += `Pasados: ${passed}\n`;
  report += `Fallidos: ${failed}\n`;
  report += `Omitidos: ${skipped}\n`;
  report += `Cancelados: ${cancelled}\n`;
  report += `--- CONTENIDO POR ARCHIVO ---\n`;
  
  // Count tests by file
  const byFile = {};
  for (const file of testFiles) {
    const content = fs.readFileSync(file, "utf8");
    const matches = content.match(/^test\(/gm);
    const count = matches ? matches.length : 0;
    const relativePath = path.relative(PROJECT_ROOT, file);
    byFile[relativePath] = count;
  }
  
  for (const [file, count] of Object.entries(byFile).sort()) {
    report += `${file}: ${count}\n`;
  }
  report += `--- HASH SHA-256 ---\n`;
  report += `${sha256}\n`;
  report += `--- LISTA DE TESTS (nombre:resultado) ---\n`;

  for (const t of testResults.sort((a, b) => a.name.localeCompare(b.name))) {
    const status = t.status === "✔" ? "PASS" : "FAIL";
    report += `${t.name}:${status}\n`;
  }

  report += `\n--- RUNTIME OUTPUT ---\n`;
  report += output;

  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, report);

  return { reportPath, sha256, total, passed, failed, byFile };
}

async function findTestFiles(dir) {
  const { readdir } = await import("node:fs/promises");
  const testFiles = [];
  
  async function walk(currentDir) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.name.endsWith(".test.mjs")) {
        testFiles.push(fullPath);
      }
    }
  }
  
  await walk(dir);
  return testFiles;
}

async function main() {
  console.log("Ejecutando: npm test");
  console.log("");

  const testFiles = await findTestFiles(PROJECT_ROOT);
  testFiles.sort();

  const result = await runTests(testFiles);
  const output = result.stdout + result.stderr;

  const { testResults, summary } = parseTestOutput(output);
  const { reportPath, sha256, total, passed, failed, byFile } = generateReport(testResults, summary, testFiles, output);

  console.log(`Hash SHA-256: ${sha256}`);
  console.log(`Total: ${total}`);
  console.log(`Pasados: ${passed}`);
  console.log(`Fallidos: ${failed}`);
  console.log(`Omitidos: ${summary.skip || 0}`);
  console.log(`--- Conteo por archivo ---`);
  for (const [file, count] of Object.entries(byFile).sort()) {
    console.log(`${file}: ${count}`);
  }
  console.log(`\nReporte guardado en: ${reportPath}`);

  if (result.code !== 0) {
    process.exit(result.code);
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});