// Met en page le texte d'une fiche en pages A4 (image JPEG), puis en PDF : mêmes fichiers que les photos,
// donc aucune règle de sécurité à changer. Le canvas gère tous les caractères (accents, ², ≠, →…).
import { makePdf } from './pdf.js';

const W = 1240;
const H = 1754; // A4 à 150 dpi
const M = 100;
const FOOT = 130;
const MAX_PAGES = 12;
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const INK = '#1b2038';
const ACCENT = '#4a5cff';
const MUTED = '#6b7190';

function parseBlocks(text) {
  const blocks = [];
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) blocks.push({ t: 'space' });
    else if ((m = line.match(/^#\s+(.*)/))) blocks.push({ t: 'h1', s: m[1] });
    else if ((m = line.match(/^#{2,6}\s+(.*)/))) blocks.push({ t: 'h2', s: m[1] });
    else if ((m = line.match(/^\s*[-*•]\s+(.*)/))) blocks.push({ t: 'li', s: m[1] });
    else if ((m = line.match(/^\s*(\d+)[.)]\s+(.*)/))) blocks.push({ t: 'num', n: m[1], s: m[2] });
    else blocks.push({ t: 'p', s: line.trim() });
  }
  return blocks;
}

// « mot **important** » → morceaux avec ou sans gras
function pieces(s, boldAll) {
  const out = [];
  s.split('**').forEach((seg, i) => {
    for (const w of seg.split(/(\s+)/)) if (w) out.push({ w, bold: boldAll || i % 2 === 1 });
  });
  return out;
}

const fontOf = (size, bold) => `${bold ? 700 : 400} ${size}px ${FONT}`;

function wrap(ctx, items, size, maxW) {
  const lines = [];
  let line = [];
  let width = 0;
  const flush = () => {
    while (line.length && /^\s+$/.test(line[line.length - 1].w)) line.pop();
    if (line.length) lines.push(line);
    line = [];
    width = 0;
  };
  const measure = (it) => {
    ctx.font = fontOf(size, it.bold);
    return ctx.measureText(it.w).width;
  };
  // Un « mot » regroupe les morceaux collés (ex. « **nationale** » + « . ») : on ne coupe jamais entre eux.
  const words = [];
  let cur = [];
  for (const it of items) {
    if (/^\s+$/.test(it.w)) {
      if (cur.length) words.push(cur);
      cur = [];
      words.push([it]);
    } else cur.push(it);
  }
  if (cur.length) words.push(cur);

  for (const word of words) {
    if (/^\s+$/.test(word[0].w)) {
      if (line.length) {
        const w = measure({ ...word[0], w: ' ' });
        line.push({ ...word[0], w: ' ', width: w });
        width += w;
      }
      continue;
    }
    const sized = word.map((it) => ({ ...it, width: measure(it) }));
    const total = sized.reduce((s, it) => s + it.width, 0);
    if (width + total > maxW && line.length) flush();
    for (const it of sized) line.push(it);
    width += total;
  }
  flush();
  return lines;
}

// → { bytes: PDF, thumb: dataURL, pages: nombre de pages }
export async function renderFiche({ title, subtitle, text }) {
  const canvases = [];
  let ctx;
  let y;
  const newPage = () => {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = 'alphabetic';
    canvases.push(c);
    y = M;
  };
  const room = (h) => y + h <= H - FOOT;
  const ensure = (h) => {
    if (!room(h) && canvases.length < MAX_PAGES) newPage();
  };

  const paragraph = (s, { size, color, bold = false, indent = 0, lead = 1.38, gapAfter = 10, bullet = null }) => {
    const lines = wrap(ctx, pieces(s, bold), size, W - 2 * M - indent);
    const lh = Math.round(size * lead);
    for (const [i, line] of lines.entries()) {
      ensure(lh);
      if (canvases.length > MAX_PAGES) return;
      if (i === 0 && bullet) {
        ctx.font = fontOf(size, true);
        ctx.fillStyle = ACCENT;
        ctx.fillText(bullet, M + indent - Math.round(size * 1.35), y + size);
      }
      let x = M + indent;
      for (const it of line) {
        ctx.font = fontOf(size, it.bold);
        ctx.fillStyle = it.bold && !bold ? '#10163a' : color;
        ctx.fillText(it.w, x, y + size);
        x += it.width;
      }
      y += lh;
    }
    y += gapAfter;
  };

  newPage();
  paragraph(title || 'Fiche de révision', { size: 56, color: INK, bold: true, lead: 1.2, gapAfter: 8 });
  if (subtitle) paragraph(subtitle, { size: 28, color: MUTED, gapAfter: 14 });
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(M, y);
  ctx.lineTo(M + 160, y);
  ctx.stroke();
  y += 34;

  for (const b of parseBlocks(text)) {
    if (b.t === 'space') y += 14;
    else if (b.t === 'h1') { y += 16; ensure(120); paragraph(b.s, { size: 42, color: ACCENT, bold: true, lead: 1.2, gapAfter: 10 }); }
    else if (b.t === 'h2') { y += 10; ensure(90); paragraph(b.s, { size: 34, color: INK, bold: true, lead: 1.2, gapAfter: 8 }); }
    else if (b.t === 'li') paragraph(b.s, { size: 30, color: INK, indent: 52, bullet: '•', gapAfter: 8 });
    else if (b.t === 'num') paragraph(b.s, { size: 30, color: INK, indent: 66, bullet: `${b.n}.`, gapAfter: 8 });
    else paragraph(b.s, { size: 30, color: INK, gapAfter: 12 });
  }

  const pages = [];
  for (const [i, c] of canvases.entries()) {
    const g = c.getContext('2d');
    g.fillStyle = MUTED;
    g.font = fontOf(22, false);
    g.fillText('Fiche générée avec une IA : à relire et à vérifier avec ton cours.', M, H - 62);
    const num = `${i + 1} / ${canvases.length}`;
    g.fillText(num, W - M - g.measureText(num).width, H - 62);
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
    if (!blob) throw new Error("La fiche n'a pas pu être mise en page.");
    pages.push({ bytes: new Uint8Array(await blob.arrayBuffer()), w: W, h: H });
  }
  const t = document.createElement('canvas');
  t.width = 150;
  t.height = Math.round((150 * H) / W);
  const tc = t.getContext('2d');
  tc.fillStyle = '#fff';
  tc.fillRect(0, 0, t.width, t.height);
  tc.drawImage(canvases[0], 0, 0, t.width, t.height);
  return { bytes: makePdf(pages), thumb: t.toDataURL('image/jpeg', 0.6), pages: pages.length };
}
