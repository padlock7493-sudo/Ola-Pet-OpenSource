#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixture.json")));
if (process.argv.slice(2).join() !== "app-server" || process.cwd() !== fs.realpathSync(require("node:os").homedir())) process.exit(1);
if (!path.isAbsolute(process.env.CODEX_HOME) ||
    fs.realpathSync(path.dirname(process.env.CODEX_HOME)) !== __dirname ||
    path.basename(process.env.CODEX_HOME) !== "codex") process.exit(1);
let step = 0;
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { method, id, params } = JSON.parse(line);
  if (method !== ["initialize", "initialized", "account/usage/read"][step++]) process.exit(1);
  if (method === "initialize") return console.log(JSON.stringify({ id, result: {} }));
  if (method === "initialized") return;
  if (JSON.stringify(params) !== "{}") process.exit(1);
  if (fixture === "exit") process.exit(1);
  if (fixture === "hang") {
    fs.writeFileSync(path.join(__dirname, "started"), String(process.pid));
    return setInterval(() => {}, 1000);
  }
  if (fixture === "invalid") return console.log("invalid");
  if (fixture === "oversized") return process.stdout.write("x".repeat(2 ** 21));
  if (fixture === "error" || fixture === null) return console.log(JSON.stringify({ id, error: { code: -32601 } }));
  console.log(JSON.stringify({ method: "notice" }));
  console.log(JSON.stringify({ id: 90, result: { summary: { lifetimeTokens: 42 } } }));
  const output = JSON.stringify({ id, result: fixture });
  process.stdout.write(output.slice(0, 7));
  setTimeout(() => console.log(output.slice(7)), 5);
});
