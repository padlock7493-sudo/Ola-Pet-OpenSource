/**
 * 构建前清空编译目录，避免旧模块混入安装包。
 * Remove compiled output before each build so stale modules cannot enter the package.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
fs.rmSync(path.join(projectRoot, "apps", "desktop", "dist"), {
  recursive: true,
  force: true
});
