/** Wrap the approved 256px PNG in an ICO container without altering frozen art. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const png = fs.readFileSync(path.join(root, "apps/desktop/renderer/assets/characters/giant_panda/v1/actions/idle/frame_000.png"));
if (png.readUInt32BE(16) !== 256 || png.readUInt32BE(20) !== 256) {
  throw new Error("Expected the approved 256 × 256 idle frame");
}
const header = Buffer.alloc(22);
header.writeUInt16LE(1, 2); // ICO type
header.writeUInt16LE(1, 4); // one PNG entry; zero width/height means 256px
header.writeUInt16LE(1, 10);
header.writeUInt16LE(32, 12);
header.writeUInt32LE(png.length, 14);
header.writeUInt32LE(header.length, 18);
const output = path.join(root, "apps/desktop/assets/ola-pet.ico");
fs.writeFileSync(output, Buffer.concat([header, png]));
console.log(`Built Windows icon: ${output}`);
