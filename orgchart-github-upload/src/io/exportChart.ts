// Draw export pages as PNG, PDF or PowerPoint. All three are drawn from the
// same ExportPage model, so they show exactly the fields the user allowed.

import type { ExportBox, ExportPage } from './exportModel';

const PAD = 40;
const HEADER = 56;
const COLORS = {
  ink: '#1c2230',
  ink2: '#4a5468',
  ink3: '#8a93a6',
  line: '#c9ced8',
  edge: '#a7afbf',
  dotted: '#7a64c8',
  vacantBg: '#f2f3f6',
  warn: '#b7621b',
};
const FONT = 'Helvetica, Arial, sans-serif';
const LINE_STYLE: Record<ExportBox['lines'][number]['style'], { size: number; color: string; bold?: boolean }> = {
  person: { size: 12.5, color: COLORS.ink },
  vacant: { size: 10.5, color: COLORS.ink3, bold: true },
  seats: { size: 11.5, color: COLORS.ink2 },
  meta: { size: 11, color: COLORS.ink2 },
  stats: { size: 10.5, color: COLORS.ink3 },
};

// ---- path parsing (our layout paths only use M, H, V, C) ----------------------
type Seg = { x1: number; y1: number; x2: number; y2: number };
export function pathSegments(d: string): Seg[] {
  const segs: Seg[] = [];
  const re = /([MHVC])([^MHVC]*)/g;
  let x = 0;
  let y = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d))) {
    const n = m[2].split(/[ ,]+/).filter(Boolean).map(Number);
    if (m[1] === 'M') [x, y] = n;
    else if (m[1] === 'H') {
      segs.push({ x1: x, y1: y, x2: n[0], y2: y });
      x = n[0];
    } else if (m[1] === 'V') {
      segs.push({ x1: x, y1: y, x2: x, y2: n[0] });
      y = n[0];
    } else if (m[1] === 'C') {
      // Approximate the curve with short straight pieces.
      const [c1x, c1y, c2x, c2y, ex, ey] = n;
      let px = x;
      let py = y;
      for (let i = 1; i <= 12; i++) {
        const t = i / 12;
        const u = 1 - t;
        const qx = u * u * u * x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * ex;
        const qy = u * u * u * y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ey;
        segs.push({ x1: px, y1: py, x2: qx, y2: qy });
        px = qx;
        py = qy;
      }
      x = ex;
      y = ey;
    }
  }
  return segs;
}

// ---- text fitting -------------------------------------------------------------
let measureCtx: CanvasRenderingContext2D | null = null;
function fitText(text: string, sizePx: number, bold: boolean, maxW: number): string {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  const ctx = measureCtx!;
  ctx.font = `${bold ? 'bold ' : ''}${sizePx}px ${FONT}`;
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo) + '…';
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function frame(page: ExportPage) {
  const b = page.bounds;
  const legendW = page.legend.reduce((s, l) => s + 30 + l.name.length * 7, 0);
  const w = Math.max(b.maxX - b.minX, legendW, 400) + PAD * 2;
  const h = b.maxY - b.minY + PAD * 2 + HEADER;
  return { w, h, ox: PAD - b.minX, oy: PAD + HEADER - b.minY };
}

// ---- SVG / PNG ------------------------------------------------------------------
export function pageToSvg(page: ExportPage, subtitle: string): { svg: string; w: number; h: number } {
  const { w, h, ox, oy } = frame(page);
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="${FONT}">`);
  out.push(`<rect width="${w}" height="${h}" fill="#ffffff"/>`);
  out.push(`<text x="${PAD}" y="${PAD + 4}" font-size="20" font-weight="bold" fill="${COLORS.ink}">${esc(page.title)}</text>`);
  out.push(`<text x="${PAD}" y="${PAD + 24}" font-size="12" fill="${COLORS.ink3}">${esc(subtitle)}</text>`);
  let lx = PAD;
  for (const l of page.legend) {
    const tx = fitText(l.name, 11, false, 200);
    out.push(`<rect x="${lx}" y="${PAD + 34}" width="10" height="10" rx="2" fill="${l.color}"/><text x="${lx + 14}" y="${PAD + 43}" font-size="11" fill="${COLORS.ink2}">${esc(tx)}</text>`);
    lx += 30 + tx.length * 6.5;
  }
  out.push(`<g transform="translate(${ox},${oy})">`);
  for (const t of page.teams) {
    out.push(`<rect x="${t.x}" y="${t.y}" width="${t.w}" height="${t.h}" rx="12" fill="${tint(t.color, 0.07)}" stroke="${tint(t.color, 0.45)}" stroke-width="1.2" stroke-dasharray="4 3"/>`);
  }
  out.push(`<path d="${page.solidPath}" fill="none" stroke="${COLORS.edge}" stroke-width="1.5"/>`);
  for (const d of page.dotted) out.push(`<path d="${d}" fill="none" stroke="${COLORS.dotted}" stroke-width="1.5" stroke-dasharray="5 4"/>`);
  for (const t of page.teams)
    if (t.labelY !== null) out.push(`<text x="${t.x + 10}" y="${t.labelY}" font-size="12" font-weight="bold" fill="${t.color}" stroke="#ffffff" stroke-width="4" stroke-linejoin="round" paint-order="stroke">${esc(t.label)}</text>`);
  for (const b of page.boxes) {
    out.push(
      `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="8" fill="${b.vacant ? COLORS.vacantBg : '#fff'}" stroke="${b.vacant ? COLORS.ink3 : COLORS.line}" stroke-width="1.5"${b.vacant ? ' stroke-dasharray="5 4"' : ''}/>`,
    );
    if (b.color) out.push(`<rect x="${b.x + 1.5}" y="${b.y + 1.5}" width="${b.w - 3}" height="5" rx="3" fill="${b.color}"/>`);
    let ty = b.y + 26;
    out.push(`<text x="${b.x + 11}" y="${ty}" font-size="13.5" font-weight="bold" fill="${COLORS.ink}">${esc(fitText(b.title, 13.5, true, b.w - 22))}</text>`);
    for (const l of b.lines) {
      const st = LINE_STYLE[l.style];
      ty += st.size + 6;
      if (ty > b.y + b.h - 6) break;
      out.push(`<text x="${b.x + 11}" y="${ty}" font-size="${st.size}"${st.bold ? ' font-weight="bold" letter-spacing="1"' : ''} fill="${st.color}">${esc(fitText(l.text, st.size, !!st.bold, b.w - 22))}</text>`);
    }
  }
  out.push('</g></svg>');
  return { svg: out.join(''), w, h };
}

export async function pageToPng(page: ExportPage, subtitle: string): Promise<Blob> {
  const { svg, w, h } = pageToSvg(page, subtitle);
  // Browsers cap canvas size; stay well inside the limits.
  const scale = Math.min(2, 16000 / w, 16000 / h, Math.sqrt(100_000_000 / (w * h)));
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error('Could not draw the chart image'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext('2d')!;
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, w, h);
    return await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Image too large'))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---- PDF (vector) ---------------------------------------------------------------
/** Mix a colour with white (amount = share of the colour), as an opaque hex value. */
function tint(c: string, amount: number): string {
  const n = parseInt(c.slice(1, 7), 16);
  const mix = (v: number) =>
    Math.round(255 - (255 - v) * amount)
      .toString(16)
      .padStart(2, '0');
  return `#${mix((n >> 16) & 255)}${mix((n >> 8) & 255)}${mix(n & 255)}`;
}

const hex = (c: string): [number, number, number] => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];

export async function pagesToPdf(pages: ExportPage[], subtitle: string): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  let doc: InstanceType<typeof jsPDF> | null = null;
  for (const page of pages) {
    const { w, h, ox, oy } = frame(page);
    // 1 px = 0.75 pt; PDF pages may not exceed 14400 pt.
    const s = Math.min(0.75, 14400 / w, 14400 / h);
    const size: [number, number] = [w * s, h * s];
    const orientation = size[0] >= size[1] ? 'landscape' : 'portrait';
    if (!doc) doc = new jsPDF({ unit: 'pt', format: size, orientation, compress: true });
    else doc.addPage(size, orientation);
    const d = doc;
    const P = (x: number) => x * s;
    d.setFont('helvetica', 'bold');
    d.setFontSize(20 * s);
    d.setTextColor(...hex(COLORS.ink));
    d.text(page.title, P(PAD), P(PAD + 4));
    d.setFont('helvetica', 'normal');
    d.setFontSize(12 * s);
    d.setTextColor(...hex(COLORS.ink3));
    d.text(subtitle, P(PAD), P(PAD + 24));
    let lx = PAD;
    d.setFontSize(11 * s);
    for (const l of page.legend) {
      d.setFillColor(...hex(l.color));
      d.rect(P(lx), P(PAD + 34), P(10), P(10), 'F');
      d.setTextColor(...hex(COLORS.ink2));
      d.text(l.name, P(lx + 14), P(PAD + 43));
      lx += 30 + d.getTextWidth(l.name) / s;
    }
    // Team regions
    d.setLineWidth(1.2 * s);
    for (const t of page.teams) {
      d.setFillColor(...hex(tint(t.color, 0.07)));
      d.setDrawColor(...hex(tint(t.color, 0.45)));
      d.setLineDashPattern([4 * s, 3 * s], 0);
      d.roundedRect(P(t.x + ox), P(t.y + oy), P(t.w), P(t.h), P(12), P(12), 'FD');
      d.setLineDashPattern([], 0);
      if (t.labelY !== null) {
        d.setFont('helvetica', 'bold');
        d.setFontSize(12 * s);
        d.setTextColor(...hex(t.color));
        d.text(t.label, P(t.x + 10 + ox), P(t.labelY + oy));
      }
    }
    // Connectors
    d.setLineWidth(1.5 * s);
    d.setDrawColor(...hex(COLORS.edge));
    for (const g of pathSegments(page.solidPath)) d.line(P(g.x1 + ox), P(g.y1 + oy), P(g.x2 + ox), P(g.y2 + oy));
    d.setDrawColor(...hex(COLORS.dotted));
    d.setLineDashPattern([5 * s, 4 * s], 0);
    for (const p of page.dotted) for (const g of pathSegments(p)) d.line(P(g.x1 + ox), P(g.y1 + oy), P(g.x2 + ox), P(g.y2 + oy));
    d.setLineDashPattern([], 0);
    // Boxes
    const fit = (t: string, size: number, maxW: number) => {
      d.setFontSize(size * s);
      if (d.getTextWidth(t) <= P(maxW)) return t;
      let lo = 0;
      let hi = t.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (d.getTextWidth(t.slice(0, mid) + '...') <= P(maxW)) lo = mid;
        else hi = mid - 1;
      }
      return t.slice(0, lo) + '...';
    };
    for (const b of page.boxes) {
      const x = b.x + ox;
      const y = b.y + oy;
      d.setFillColor(...hex(b.vacant ? COLORS.vacantBg : '#ffffff'));
      d.setDrawColor(...hex(b.vacant ? COLORS.ink3 : COLORS.line));
      if (b.vacant) d.setLineDashPattern([5 * s, 4 * s], 0);
      d.roundedRect(P(x), P(y), P(b.w), P(b.h), P(8), P(8), 'FD');
      d.setLineDashPattern([], 0);
      if (b.color) {
        d.setFillColor(...hex(b.color));
        d.roundedRect(P(x + 1), P(y + 1), P(b.w - 2), P(6), P(3), P(3), 'F');
      }
      d.setFont('helvetica', 'bold');
      d.setTextColor(...hex(COLORS.ink));
      let ty = y + 26;
      d.text(fit(b.title, 13.5, b.w - 22), P(x + 11), P(ty));
      for (const l of b.lines) {
        const st = LINE_STYLE[l.style];
        ty += st.size + 6;
        if (ty > y + b.h - 6) break;
        d.setFont('helvetica', st.bold ? 'bold' : 'normal');
        d.setTextColor(...hex(st.color));
        d.text(fit(l.text, st.size, b.w - 22), P(x + 11), P(ty));
      }
    }
  }
  return doc!.output('blob');
}

// ---- PowerPoint (native, editable shapes) ----------------------------------------
export async function pagesToPptx(pages: ExportPage[], subtitle: string): Promise<Blob> {
  const PptxGenJS = (await import('pptxgenjs')).default;
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE'; // 13.333 × 7.5 in
  const SW = 13.333;
  const SH = 7.5;
  for (const page of pages) {
    const slide = pptx.addSlide();
    slide.addText(page.title, { x: 0.3, y: 0.15, w: 9, h: 0.45, fontSize: 20, bold: true, color: '1C2230', fontFace: 'Arial' });
    slide.addText(subtitle, { x: 0.3, y: 0.55, w: 9, h: 0.3, fontSize: 10, color: '8A93A6', fontFace: 'Arial' });
    let lx = 0.3;
    for (const l of page.legend) {
      slide.addShape(pptx.ShapeType.rect, { x: lx, y: 0.92, w: 0.12, h: 0.12, fill: { color: l.color.slice(1) }, line: { color: l.color.slice(1) } });
      slide.addText(l.name, { x: lx + 0.18, y: 0.86, w: 1.6, h: 0.24, fontSize: 9, color: '4A5468', fontFace: 'Arial', margin: 0 });
      lx += 0.45 + l.name.length * 0.085;
    }
    const b = page.bounds;
    const top = 1.2;
    const cw = b.maxX - b.minX || 1;
    const ch = b.maxY - b.minY || 1;
    const s = Math.min((SW - 0.6) / cw, (SH - top - 0.25) / ch); // inches per px
    const ox = 0.3 + (SW - 0.6 - cw * s) / 2 - b.minX * s;
    const oy = top - b.minY * s;
    const X = (x: number) => ox + x * s;
    const Y = (y: number) => oy + y * s;
    const pt = (px: number) => Math.max(1, Math.round(px * s * 72 * 10) / 10);

    const drawSegs = (segs: Seg[], color: string, dash: boolean) => {
      for (const g of segs) {
        const x = Math.min(g.x1, g.x2);
        const y = Math.min(g.y1, g.y2);
        const w = Math.abs(g.x2 - g.x1);
        const h = Math.abs(g.y2 - g.y1);
        if (w < 0.01 && h < 0.01) continue;
        slide.addShape(pptx.ShapeType.line, {
          x: X(x),
          y: Y(y),
          w: w * s,
          h: h * s,
          flipV: (g.x2 - g.x1) * (g.y2 - g.y1) < 0,
          line: { color, width: Math.max(0.25, 1.5 * s * 72), dashType: dash ? 'dash' : 'solid' },
        });
      }
    };
    for (const t of page.teams) {
      slide.addShape(pptx.ShapeType.roundRect, {
        x: X(t.x),
        y: Y(t.y),
        w: t.w * s,
        h: t.h * s,
        rectRadius: 12 * s,
        fill: { color: tint(t.color, 0.07).slice(1) },
        line: { color: tint(t.color, 0.45).slice(1), width: Math.max(0.25, 1.2 * s * 72), dashType: 'dash' },
      });
      if (t.labelY !== null)
        slide.addText(t.label, { x: X(t.x + 10), y: Y(t.labelY - 13), w: Math.max(0.3, (t.w - 20) * s), h: 16 * s, fontSize: pt(12), bold: true, color: t.color.slice(1), fontFace: 'Arial', margin: 0, valign: 'top' });
    }
    drawSegs(pathSegments(page.solidPath), 'A7AFBF', false);
    for (const d of page.dotted) drawSegs(pathSegments(d), '7A64C8', true);

    for (const bx of page.boxes) {
      const runs: { text: string; options: Record<string, unknown> }[] = [{ text: bx.title, options: { bold: true, fontSize: pt(13.5), color: '1C2230', breakLine: true } }];
      for (const l of bx.lines) {
        const st = LINE_STYLE[l.style];
        runs.push({ text: l.text, options: { fontSize: pt(st.size), color: st.color.slice(1), bold: !!st.bold, breakLine: true } });
      }
      slide.addText(runs as never, {
        x: X(bx.x),
        y: Y(bx.y),
        w: bx.w * s,
        h: bx.h * s,
        shape: pptx.ShapeType.roundRect,
        rectRadius: 8 * s,
        fill: { color: bx.vacant ? 'F2F3F6' : 'FFFFFF' },
        line: { color: bx.vacant ? '8A93A6' : 'C9CED8', width: Math.max(0.25, 1.5 * s * 72), dashType: bx.vacant ? 'dash' : 'solid' },
        valign: 'top',
        align: 'left',
        fontFace: 'Arial',
        margin: [Math.max(1, 10 * s * 72), Math.max(1, 8 * s * 72), 0, Math.max(1, 8 * s * 72)],
        fit: 'shrink',
      });
      if (bx.color) slide.addShape(pptx.ShapeType.rect, { x: X(bx.x + 3), y: Y(bx.y + 1), w: (bx.w - 6) * s, h: Math.max(0.02, 5 * s), fill: { color: bx.color.slice(1) }, line: { color: bx.color.slice(1), width: 0 } });
    }
  }
  return (await pptx.write({ outputType: 'blob' })) as Blob;
}

export function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
