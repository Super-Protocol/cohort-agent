/** Length-prefixed binary framing for the two PSI messages on one response. */
export const packFrames = (frames) => {
  const header = Buffer.alloc(4 * frames.length);
  frames.forEach((f, i) => header.writeUInt32BE(f.length, i * 4));
  return Buffer.concat([Buffer.from([frames.length]), header, ...frames.map(Buffer.from)]);
};

export const unpackFrames = (buf) => {
  const n = buf.readUInt8(0);
  const sizes = Array.from({ length: n }, (_, i) => buf.readUInt32BE(1 + i * 4));
  let at = 1 + 4 * n;
  return sizes.map((s) => {
    const f = buf.subarray(at, at + s);
    at += s;
    return f;
  });
};
