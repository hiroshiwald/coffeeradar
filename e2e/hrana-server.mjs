// Minimal Hrana v2 server (JSON over HTTP) on a SQLite file, for end-to-end
// tests only. The app's database client, @libsql/client/web, speaks only HTTP,
// and no libSQL server binary is available here. Production uses Turso.
//
// Usage: node e2e/hrana-server.mjs <db-file> <port>
// Supports the requests the app sends: execute, batch (with conditions),
// store_sql/close_sql, sequence, get_autocommit and close. Every pipeline ends its stream, so the
// server always answers with a null baton.
import http from "node:http";
import { DatabaseSync } from "node:sqlite";

const [dbPath, portArg] = process.argv.slice(2);
if (!dbPath || !portArg) {
  console.error("usage: node e2e/hrana-server.mjs <db-file> <port>");
  process.exit(2);
}
const db = new DatabaseSync(dbPath);

function toSqlValue(value) {
  switch (value.type) {
    case "null": return null;
    case "integer": return BigInt(value.value);
    case "float": return value.value;
    case "text": return value.value;
    case "blob": return Buffer.from(value.base64, "base64");
    default: throw new Error(`unsupported value type: ${value.type}`);
  }
}

// Integers are read as bigint, so every JS number here is a REAL.
function toHranaValue(value) {
  if (value === null) return { type: "null" };
  if (typeof value === "bigint") return { type: "integer", value: value.toString() };
  if (typeof value === "number") return { type: "float", value };
  if (typeof value === "string") return { type: "text", value };
  if (value instanceof Uint8Array) return { type: "blob", base64: Buffer.from(value).toString("base64") };
  throw new Error(`unsupported column value: ${typeof value}`);
}

// sqls holds the stream's stored statements (store_sql), keyed by sql_id.
function stmtSql(stmt, sqls) {
  if (typeof stmt.sql === "string") return stmt.sql;
  const stored = sqls.get(stmt.sql_id);
  if (stored === undefined) throw new Error(`unknown sql_id: ${stmt.sql_id}`);
  return stored;
}

function executeStmt(stmt, sqls) {
  if (stmt.named_args?.length) throw new Error("named arguments are not supported");
  const prepared = db.prepare(stmtSql(stmt, sqls));
  prepared.setReadBigInts(true);
  prepared.setReturnArrays(true);
  const args = (stmt.args ?? []).map(toSqlValue);
  const columns = prepared.columns();
  if (columns.length > 0) {
    const rows = prepared.all(...args);
    return {
      cols: columns.map((c) => ({ name: c.name, decltype: c.type })),
      rows: rows.map((row) => row.map(toHranaValue)),
      affected_row_count: 0,
      last_insert_rowid: null,
    };
  }
  const { changes, lastInsertRowid } = prepared.run(...args);
  return { cols: [], rows: [], affected_row_count: Number(changes), last_insert_rowid: String(lastInsertRowid) };
}

function toError(err) {
  return { message: err instanceof Error ? err.message : String(err), code: "SQLITE_ERROR" };
}

function conditionHolds(cond, outcomes) {
  if (!cond) return true;
  switch (cond.type) {
    case "ok": return outcomes[cond.step] === "ok";
    case "error": return outcomes[cond.step] === "error";
    case "not": return !conditionHolds(cond.cond, outcomes);
    case "and": return cond.conds.every((c) => conditionHolds(c, outcomes));
    case "or": return cond.conds.some((c) => conditionHolds(c, outcomes));
    case "is_autocommit": return !db.isTransaction;
    default: throw new Error(`unsupported condition: ${cond.type}`);
  }
}

function runBatch(steps, sqls) {
  const outcomes = [];
  const result = { step_results: [], step_errors: [] };
  for (const step of steps) {
    let stepResult = null;
    let stepError = null;
    if (!conditionHolds(step.condition, outcomes)) {
      outcomes.push("skipped");
    } else {
      try {
        stepResult = executeStmt(step.stmt, sqls);
        outcomes.push("ok");
      } catch (err) {
        stepError = toError(err);
        outcomes.push("error");
      }
    }
    result.step_results.push(stepResult);
    result.step_errors.push(stepError);
  }
  return result;
}

function handleStreamRequest(request, sqls) {
  switch (request.type) {
    case "execute": return { type: "execute", result: executeStmt(request.stmt, sqls) };
    case "batch": return { type: "batch", result: runBatch(request.batch.steps, sqls) };
    case "store_sql": sqls.set(request.sql_id, request.sql); return { type: "store_sql" };
    case "close_sql": sqls.delete(request.sql_id); return { type: "close_sql" };
    case "sequence": db.exec(request.sql); return { type: "sequence" };
    case "get_autocommit": return { type: "get_autocommit", is_autocommit: !db.isTransaction };
    case "close": return { type: "close" };
    default: throw new Error(`unsupported request: ${request.type}`);
  }
}

function runPipeline(body) {
  const sqls = new Map();
  const results = body.requests.map((request) => {
    try {
      return { type: "ok", response: handleStreamRequest(request, sqls) };
    } catch (err) {
      return { type: "error", error: toError(err) };
    }
  });
  // The stream ends with this pipeline, so a transaction left open is rolled back.
  if (db.isTransaction) db.exec("ROLLBACK");
  return { baton: null, base_url: null, results };
}

function send(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

// Test switch: POST /outage/on makes every query fail, as in a database outage,
// until POST /outage/off.
let outage = false;

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true });
  if (req.method === "POST" && (req.url === "/outage/on" || req.url === "/outage/off")) {
    outage = req.url === "/outage/on";
    return send(res, 200, { outage });
  }
  if (req.method !== "POST" || req.url !== "/v2/pipeline") return send(res, 404, { error: "not found" });
  if (outage) return send(res, 503, { error: "database outage (test switch)" });
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    try {
      send(res, 200, runPipeline(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
    } catch (err) {
      console.error("[hrana-server] bad pipeline request:", err);
      send(res, 400, { error: toError(err).message });
    }
  });
});

server.listen(Number(portArg), "127.0.0.1", () => {
  console.log(`[hrana-server] listening on http://127.0.0.1:${portArg} (${dbPath})`);
});
