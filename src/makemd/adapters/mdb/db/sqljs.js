import sqliteGzip from "sqljs/sql-wasm.wasm";

// sql.js shares its initialization promise. Share the argument preparation too.
let engine;
export function loadSQL() {
  if (!engine) {
    const initSqlJs = require("sql.js");
    const wasmBinary = require("zlib").gunzipSync(Buffer.from(sqliteGzip, "base64"));
    engine = initSqlJs({wasmBinary});
  }
  return engine;
}
