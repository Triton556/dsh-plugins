// Puts encoded pictures into a WebM file: one video track, no sound. `chunks`: { time (ms),
// key, data }, in order, the first one a key frame. Written here because the recorder that
// Chrome offers writes files without a length, in which players cannot jump.

const text = (value) => new TextEncoder().encode(value);
const uint = (value, size) => { const bytes = []; for (let rest = value; rest > 0 || !bytes.length; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256); while (size && bytes.length < size) bytes.unshift(0); return Uint8Array.from(bytes); };
const float = (value) => { const view = new DataView(new ArrayBuffer(8)); view.setFloat64(0, value); return new Uint8Array(view.buffer); };
const join = (parts) => { const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let at = 0; for (const part of parts) { all.set(part, at); at += part.length; } return all; };
// An element: its number, its size in eight bytes, its content.
const element = (id, ...parts) => { const body = join(parts); const size = uint(body.length, 8); size[0] = 0x01; return join([uint(id), size, body]); };

export function webm({ width, height, duration, chunks }) {
  const clusters = [];
  for (const chunk of chunks) { if (chunk.key || !clusters.length) clusters.push([]); clusters.at(-1).push(chunk); }
  const info = element(0x1549A966, element(0x2AD7B1, uint(1000000)), element(0x4489, float(duration)), element(0x4D80, text('dsh-browser-bridge')), element(0x5741, text('dsh-browser-bridge')));
  const tracks = element(0x1654AE6B, element(0xAE, element(0xD7, uint(1)), element(0x73C5, uint(1)), element(0x83, uint(1)), element(0x86, text('V_VP8')), element(0xE0, element(0xB0, uint(width)), element(0xBA, uint(height)))));
  const bodies = clusters.map((list) => element(0x1F43B675, element(0xE7, uint(list[0].time)), ...list.map(({ time, key, data }) => { const after = time - list[0].time; return element(0xA3, Uint8Array.of(0x81, (after >> 8) & 255, after & 255, key ? 0x80 : 0), data); })));
  // Where each cluster begins, for jumping. Positions have a fixed size, so the size of this
  // table is known before they are.
  const cues = (positions) => element(0x1C53BB6B, ...clusters.map((list, i) => element(0xBB, element(0xB3, uint(list[0].time)), element(0xB7, element(0xF7, uint(1)), element(0xF1, uint(positions[i], 8))))));
  let at = info.length + tracks.length + cues(clusters.map(() => 0)).length;
  const positions = bodies.map((body) => { const here = at; at += body.length; return here; });
  const head = element(0x1A45DFA3, element(0x4286, uint(1)), element(0x42F7, uint(1)), element(0x42F2, uint(4)), element(0x42F3, uint(8)), element(0x4282, text('webm')), element(0x4287, uint(2)), element(0x4285, uint(2)));
  return join([head, element(0x18538067, info, tracks, cues(positions), ...bodies)]);
}
