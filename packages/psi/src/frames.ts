import { PsiError } from './errors.js';

/**
 * Round 2 carries two protocol messages — the server's setup message and its response — in one
 * `PsiRound` payload (architecture 5.4: "the server's setup message and response together"). The
 * `PsiRound` schema has one opaque `payload` field and deliberately no sizes, so the framing is
 * part of the protocol bytes rather than of the message.
 *
 * Four big-endian bytes of length per frame, nothing else. The reader is handed the number of
 * frames it expects and refuses anything that does not describe exactly that: a length that runs
 * past the buffer, a short header, or trailing bytes after the last frame. A reader that guessed
 * the frame count from the buffer would accept a payload that was cut short at a frame boundary.
 */

const HEADER_BYTES = 4;

export function packFrames(frames: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const frame of frames) {
    if (frame.byteLength > 0xff_ff_ff_ff) {
      throw new PsiError('frames', `a frame of ${frame.byteLength} bytes does not fit a 32-bit length`);
    }
    total += HEADER_BYTES + frame.byteLength;
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let offset = 0;
  for (const frame of frames) {
    view.setUint32(offset, frame.byteLength, false);
    offset += HEADER_BYTES;
    out.set(frame, offset);
    offset += frame.byteLength;
  }
  return out;
}

export function unpackFrames(bytes: Uint8Array, expected: number): Uint8Array[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frames: Uint8Array[] = [];
  let offset = 0;
  for (let index = 0; index < expected; index += 1) {
    if (offset + HEADER_BYTES > bytes.byteLength) {
      throw new PsiError('frames', `the payload ends inside the length of frame ${index + 1}`, {
        context: { expected, read: index, bytes: bytes.byteLength },
      });
    }
    const length = view.getUint32(offset, false);
    offset += HEADER_BYTES;
    if (offset + length > bytes.byteLength) {
      throw new PsiError('frames', `frame ${index + 1} claims ${length} bytes the payload does not carry`, {
        context: { expected, read: index, claimed: length, bytes: bytes.byteLength },
      });
    }
    frames.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
  if (offset !== bytes.byteLength) {
    throw new PsiError('frames', `${bytes.byteLength - offset} bytes follow the last of ${expected} frames`, {
      context: { expected, trailing: bytes.byteLength - offset },
    });
  }
  return frames;
}
