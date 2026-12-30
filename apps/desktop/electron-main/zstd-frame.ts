/**
 * Node's streaming decoder can accept a truncated frame at EOF. Check framing
 * alongside it (RFC 8878 §3.1.1), leaving decompression and checksum values to
 * the decoder. Only the frame header or a three-byte block header is buffered.
 */
export class ZstdFrameValidator {
  private readonly header = Buffer.alloc(18);
  private buffered = 0;
  private needed = 5;
  private phase: "prefix" | "fields" | "block" | "end" = "prefix";
  private remaining = 0;
  private checksumBytes = 0;
  private sizeBytes = 0;
  private expected?: number;

  push(chunk: Buffer): void {
    let offset = 0;
    while (offset < chunk.length) {
      if (this.remaining) {
        const count = Math.min(this.remaining, chunk.length - offset);
        offset += count;
        this.remaining -= count;
        continue;
      }
      if (this.phase === "end") throw new Error("Trailing data or multiple zstd frames");
      const count = Math.min(this.needed - this.buffered, chunk.length - offset);
      chunk.copy(this.header, this.buffered, offset, offset + count);
      offset += count;
      this.buffered += count;
      if (this.buffered < this.needed) return;

      if (this.phase === "prefix") {
        const descriptor = this.header[4];
        if (this.header.readUInt32LE(0) !== 0xfd2fb528 || (descriptor & 8)) {
          throw new Error("Invalid zstd frame header");
        }
        const singleSegment = (descriptor & 32) !== 0;
        this.checksumBytes = descriptor & 4 ? 4 : 0;
        this.sizeBytes = [singleSegment ? 1 : 0, 2, 4, 8][descriptor >> 6];
        const dictionaryBytes = [0, 1, 2, 4][descriptor & 3];
        this.needed += Number(!singleSegment) + dictionaryBytes + this.sizeBytes;
        this.phase = "fields";
        continue;
      }
      if (this.phase === "fields") {
        const start = this.needed - this.sizeBytes;
        if (this.sizeBytes === 8) {
          this.expected = Number(this.header.readBigUInt64LE(start));
        } else if (this.sizeBytes) {
          this.expected = this.header.readUIntLE(start, this.sizeBytes) + (this.sizeBytes === 2 ? 256 : 0);
        }
        this.phase = "block";
        this.needed = 3;
      } else {
        const block = this.header.readUIntLE(0, 3);
        const type = (block >> 1) & 3;
        const size = block >>> 3;
        if (type === 3 || size > 128 * 1024) throw new Error("Invalid zstd block header");
        // For RLE the size describes the output, but only one byte is stored.
        this.remaining = type === 1 ? 1 : size;
        if (block & 1) {
          this.remaining += this.checksumBytes;
          this.phase = "end";
        }
      }
      this.buffered = 0;
    }
  }

  finish(expanded: number): void {
    if (this.phase !== "end" || this.remaining || !Number.isSafeInteger(expanded) || expanded < 0 ||
        (this.expected !== undefined && this.expected !== expanded)) {
      throw new Error("Incomplete or unsupported Codex zstd archive");
    }
  }
}
