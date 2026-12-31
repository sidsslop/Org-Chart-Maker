// Automatic, distinct department colours.

const PALETTE = [
  '#2f6fdb', // blue
  '#e0732c', // orange
  '#1f9d6b', // green
  '#c23b6e', // magenta
  '#7b52d1', // violet
  '#c99a12', // ochre
  '#178fa6', // teal
  '#d14a3b', // red
  '#5a8a1f', // olive
  '#8a5a3c', // brown
  '#4a5bbf', // indigo
  '#d16fb0', // pink
];

/** Pick the first palette colour not already used, then golden-angle hues. */
export function nextDepartmentColor(used: string[]): string {
  const taken = new Set(used.map((c) => c.toLowerCase()));
  for (const c of PALETTE) if (!taken.has(c)) return c;
  const hue = Math.round((taken.size * 137.508) % 360);
  return hslToHex(hue, 55, 45);
}

function hslToHex(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const hex = (x: number) =>
    Math.round(x * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${hex(f(0))}${hex(f(8))}${hex(f(4))}`;
}
