/** Synthetic archives only. Exercise framing independently of stream chunk boundaries. */
import assert from "node:assert/strict";
import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { ZstdFrameValidator } from "../apps/desktop/dist/electron-main/zstd-frame.js";

function validate(bytes, expanded, stride = Math.max(1, bytes.length)) {
  const frame = new ZstdFrameValidator();
  for (let i = 0; i < bytes.length; i += stride) frame.push(bytes.subarray(i, i + stride));
  frame.finish(expanded);
}

for (const contentSize of [0, 1]) {
  for (const checksum of [0, 1]) {
    for (const size of [0, 100, 1000, 400000]) {
      const input = Buffer.alloc(size, "synthetic usage record\n");
      const bytes = zstdCompressSync(input, { params: {
        [constants.ZSTD_c_contentSizeFlag]: contentSize,
        [constants.ZSTD_c_checksumFlag]: checksum
      } });
      assert.deepEqual(zstdDecompressSync(bytes), input);
      for (const stride of [1, 3, 11, bytes.length]) validate(bytes, size, stride);
      for (let end = 0; end < bytes.length; end++) {
        assert.throws(() => validate(bytes.subarray(0, end), size, 7), /zstd/);
      }
      if (contentSize) assert.throws(() => validate(bytes, size + 1), /zstd/);
      assert.throws(() => validate(Buffer.concat([bytes, bytes]), size * 2, bytes.length), /multiple/);
      assert.throws(() => validate(Buffer.concat([bytes, Buffer.of(0)]), size), /Trailing/);
    }
  }
}

// A raw block followed by a final RLE block, with an eight-byte frame content size.
const mixed = Buffer.from("28b52ffde0050000000000000010000061621b000063", "hex");
assert.equal(zstdDecompressSync(mixed).toString(), "abccc");
validate(mixed, 5, 1);
assert.throws(() => validate(mixed.subarray(0, -1), 5), /zstd/);
assert.throws(() => validate(mixed, 4), /zstd/);
assert.throws(() => validate(Buffer.alloc(5), 0), /header/);
assert.throws(() => validate(Buffer.from("28b52ffd2000070000", "hex"), 0), /block/);
console.log("Zstd frame completeness tests passed.");
