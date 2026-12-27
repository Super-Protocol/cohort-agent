import { describe, expect, it } from 'vitest';

import { PsiError } from '../errors.js';
import { packFrames, unpackFrames } from '../frames.js';

describe('the round-2 framing', () => {
  it('round-trips two frames, empty ones included', () => {
    const setup = Uint8Array.from([1, 2, 3]);
    const response = Uint8Array.from([]);
    const [a, b] = unpackFrames(packFrames([setup, response]), 2);
    expect(a).toEqual(setup);
    expect(b).toEqual(response);
  });

  it('refuses a payload cut short inside a frame', () => {
    const packed = packFrames([Uint8Array.from([1, 2, 3, 4]), Uint8Array.from([5])]);
    expect(() => unpackFrames(packed.subarray(0, packed.byteLength - 1), 2)).toThrow(PsiError);
  });

  it('refuses a payload cut short at a frame boundary, which is why the count is declared', () => {
    const first = packFrames([Uint8Array.from([1, 2, 3])]);
    expect(() => unpackFrames(first, 2)).toThrow(/ends inside the length of frame 2/);
  });

  it('refuses trailing bytes after the last declared frame', () => {
    const packed = packFrames([Uint8Array.from([1]), Uint8Array.from([2])]);
    const extended = new Uint8Array(packed.byteLength + 1);
    extended.set(packed);
    expect(() => unpackFrames(extended, 2)).toThrow(/1 bytes follow the last of 2 frames/);
  });

  it('refuses a length that claims more than the payload carries', () => {
    const forged = new Uint8Array([0x00, 0x00, 0xff, 0xff, 1, 2, 3]);
    expect(() => unpackFrames(forged, 2)).toThrow(/claims 65535 bytes/);
  });

  it('reads a frame out of a view that does not start at offset zero', () => {
    // `subarray` is how the protocol bytes arrive from a decoded base64 buffer, and a DataView
    // built over the wrong origin would read the preceding bytes as a length.
    const packed = packFrames([Uint8Array.from([7, 7]), Uint8Array.from([9])]);
    const padded = new Uint8Array(4 + packed.byteLength);
    padded.set(packed, 4);
    const [a, b] = unpackFrames(padded.subarray(4), 2);
    expect(a).toEqual(Uint8Array.from([7, 7]));
    expect(b).toEqual(Uint8Array.from([9]));
  });
});
