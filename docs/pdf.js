/* A one-page PDF, written by hand, so that the page needs no library for it. Nothing here touches the page.
 *
 *   const pdf = new Pdf({ title: 'NACA 2412', author: '...' });           A4. All sizes in points (1/72 inch), y counts from the top
 *   pdf.text('Lift', 40, 60, { size: 9, bold: true, colour: '#24313a', align: 'right' });     returns how wide it is
 *   pdf.paragraph('Long text ...', 40, 80, 300, { size: 9 });             breaks it into lines, returns the y after the last one
 *   pdf.line([[40, 70], [200, 70]], { width: 0.5, colour: '#cccccc', dash: [3, 2] });
 *   pdf.shape(points, { fill: '#eeeeee', stroke: '#333333', width: 1 });
 *   pdf.circle(100, 100, 2, { fill, stroke });
 *   pdf.inside(x, y, w, h, () => { ... });      what is drawn in there is cut off at the edges
 *   pdf.link(x, y, w, h, 'https://...');                                 an address without spaces, the way URL.href gives it
 *   pdf.blob()
 *
 * A PDF is a list of numbered objects and a table of where each one starts. The page is one of them, a text full of drawing
 * commands: "m" moves the pen, "l" draws a line, "S" strokes, "f" fills, "Tj" writes. The font is Helvetica, which every
 * PDF viewer brings along. It has the letters of Western Europe, not Greek ones.
 */
(function (root) {
  'use strict';
  const WIDTH = 595.28, HEIGHT = 841.89;                         // A4
  // How wide the characters from the space to ~ are, in thousandths of the size, plain and bold
  const PLAIN = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
  const BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
  // Other characters: their code in the PDF and their widths. The minus sign is written as a dash of the same width.
  const OTHERS = { '−': [0x96, 556, 556], '–': [0x96, 556, 556], '°': [0xb0, 400, 400], '²': [0xb2, 333, 333], '³': [0xb3, 333, 333], '×': [0xd7, 584, 584], '’': [0x92, 222, 278], '\u00a0': [0x20, 278, 278] };

  const n = v => String(Math.round(v * 100) / 100);
  const letters = text => [...String(text)].map(c => OTHERS[c] || [c.charCodeAt(0) < 127 ? c.charCodeAt(0) : 63]);
  const widthOf = (text, size, bold) => letters(text).reduce((sum, [code, plain, wide]) => sum + (plain === undefined ? (bold ? BOLD : PLAIN)[code - 32] : bold ? wide : plain), 0) * size / 1000;
  /** Text in brackets, the way PDF wants it: ( ) and \ need a \ in front, everything past ~ is written as a number. */
  const quoted = text => `(${letters(text).map(([code]) => code > 126 ? `\\${code.toString(8).padStart(3, '0')}` : '()\\'.includes(String.fromCharCode(code)) ? `\\${String.fromCharCode(code)}` : String.fromCharCode(code)).join('')})`;
  const colourOf = hex => [1, 3, 5].map(i => n(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ');

  class Pdf {
    constructor({ title, author }) { Object.assign(this, { title, author, width: WIDTH, height: HEIGHT, out: [], links: [] }); }

    text(words, x, y, { size = 9, bold = false, colour = '#000000', align = 'left' } = {}) {
      const wide = widthOf(words, size, bold), left = align === 'right' ? x - wide : align === 'middle' ? x - wide / 2 : x;
      this.out.push(`BT /${bold ? 'B' : 'R'} ${n(size)} Tf ${colourOf(colour)} rg ${n(left)} ${n(HEIGHT - y)} Td ${quoted(words)} Tj ET`);
      return wide;
    }

    paragraph(words, x, y, wide, { size = 9, bold = false, lead = 1.35, ...rest } = {}) {
      let line = '';
      const write = () => { this.text(line, x, y, { size, bold, ...rest }); y += lead * size; };
      for (const word of words.split(' ')) {
        const longer = line ? `${line} ${word}` : word;
        if (widthOf(longer, size, bold) > wide && line) { write(); line = word; } else line = longer;
      }
      write();
      return y;
    }

    trace(points) { return points.map(([x, y], i) => `${n(x)} ${n(HEIGHT - y)} ${i ? 'l' : 'm'}`).join(' '); }

    line(points, { width = 0.5, colour = '#000000', dash = [], round = false } = {}) {
      if (points.length > 1) this.out.push(`${colourOf(colour)} RG ${n(width)} w ${round ? 1 : 0} J 1 j [${dash.map(n).join(' ')}] 0 d ${this.trace(points)} S`);
    }

    /** Closed. With a stroke, a fill, or both. */
    shape(points, { fill, stroke, width = 0.5 } = {}) {
      this.out.push(`${fill ? `${colourOf(fill)} rg ` : ''}${stroke ? `${colourOf(stroke)} RG ${n(width)} w [] 0 d 1 j ` : ''}${this.trace(points)} h ${fill && stroke ? 'B' : fill ? 'f' : 'S'}`);
    }

    box(x, y, w, h, look) { this.shape([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], look); }

    circle(x, y, r, look) { this.shape(Array.from({ length: 20 }, (_, i) => [x + r * Math.cos(i * Math.PI / 10), y + r * Math.sin(i * Math.PI / 10)]), look); }

    inside(x, y, w, h, draw) {
      this.out.push(`q ${n(x)} ${n(HEIGHT - y - h)} ${n(w)} ${n(h)} re W n`);
      draw();
      this.out.push('Q');
    }

    link(x, y, w, h, address) { this.links.push(`<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${n(x)} ${n(HEIGHT - y - h)} ${n(x + w)} ${n(HEIGHT - y)}] /A << /S /URI /URI (${address.replace(/[()\\]/g, c => `\\${c}`)}) >> >>`); }

    /** The finished file. Every character is one byte here, so positions can be counted in characters. */
    blob() {
      const drawing = this.out.join('\n'), font = name => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
      const objects = [
        '<< /Type /Catalog /Pages 2 0 R /Lang (en) /ViewerPreferences << /DisplayDocTitle true >> >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${WIDTH} ${HEIGHT}] /Contents 4 0 R /Resources << /Font << /R 5 0 R /B 6 0 R >> >> /Annots [${this.links.join(' ')}] >>`,
        `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`,
        font('Helvetica'), font('Helvetica-Bold'),
        `<< /Title ${quoted(this.title)} /Author ${quoted(this.author)} /Creator (NACA airfoil lab) >>`,
      ];
      let file = '%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n';
      const starts = objects.map((object, i) => { const at = file.length; file += `${i + 1} 0 obj\n${object}\nendobj\n`; return at; });
      const table = file.length;
      file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${starts.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`
        + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${table}\n%%EOF\n`;
      return new Blob([Uint8Array.from(file, c => c.charCodeAt(0))], { type: 'application/pdf' });
    }
  }
  Pdf.widthOf = widthOf;

  root.Pdf = Pdf;
})(typeof window !== 'undefined' ? window : globalThis);
