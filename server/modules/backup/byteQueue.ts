/*
 * Bytes arriving in pieces of any size, handed out in pieces of the size a reader wants
 * (crypto.ts). O(n) time and O(buffered) memory: a take copies only the bytes it returns.
 */
export class ByteQueue {
  private pieces: Array<Buffer> = [];

  size = 0;

  push(piece: Uint8Array): void {
    if (piece.length === 0) return;
    this.pieces.push(Buffer.from(piece.buffer, piece.byteOffset, piece.length));
    this.size += piece.length;
  }

  take(count: number): Buffer {
    const out = Buffer.allocUnsafe(count);
    let filled = 0;
    while (filled < count) {
      const [piece] = this.pieces;
      if (piece === undefined) throw new Error('ByteQueue.take past its size');
      const wanted = count - filled;
      if (piece.length <= wanted) {
        piece.copy(out, filled);
        filled += piece.length;
        this.pieces.shift();
      } else {
        piece.copy(out, filled, 0, wanted);
        this.pieces[0] = piece.subarray(wanted);
        filled += wanted;
      }
    }
    this.size -= count;
    return out;
  }
}
