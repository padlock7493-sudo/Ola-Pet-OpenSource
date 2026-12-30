// An extracted source archive can be inside an unrelated Git checkout.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
if (existsSync(path.join(root, ".git"))) {
  execFileSync("git", ["diff", "--check"], { cwd: root, stdio: "inherit", windowsHide: true });
} else {
  console.log("Source archive: no local .git, skipping git diff --check.");
}
