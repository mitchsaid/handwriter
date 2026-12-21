// SVG export for AxiDraw-style pen plotters.
//
// Every stroke becomes one unfilled <path> in a single Inkscape layer, in
// writing order, so the plotter draws the page the way a hand would. Sizes are
// in millimetres (96 CSS px per inch). Paper rules and the margin line are
// not exported; only ink, corrections and margin notes are.

const PX_TO_MM = 25.4 / 96;

export function toSVG(items, { width, height, strokeWidth = 1.6, color = '#1d2b53', title = 'Handwriter export' } = {}) {
  const r = (v) => Math.round(v * 100) / 100;
  const paths = [];
  for (const item of items) {
    for (const s of item.strokes) {
      if (!s.length) continue;
      let d = `M${r(s[0][0])} ${r(s[0][1])}`;
      if (s.length === 1) d += `l0.01 0`;
      for (let i = 1; i < s.length; i++) d += `L${r(s[i][0])} ${r(s[i][1])}`;
      paths.push(`    <path data-kind="${item.kind}" d="${d}"/>`);
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
     width="${r(width * PX_TO_MM)}mm" height="${r(height * PX_TO_MM)}mm" viewBox="0 0 ${r(width)} ${r(height)}">
  <title>${escapeXml(title)}</title>
  <g inkscape:groupmode="layer" inkscape:label="1 ink" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">
${paths.join('\n')}
  </g>
</svg>
`;
}

const escapeXml = (s) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
