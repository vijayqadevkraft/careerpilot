/**
 * Pure-Node.js Serverless-Safe PDF 1.4 Generator
 * Produces clean, ATS-friendly A4 PDFs with Helvetica / Helvetica-Bold fonts.
 * Zero external binaries (works on Windows, Linux, and Vercel Serverless).
 */

function sanitizePdfText(str = '') {
  return String(str)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapLine(text, maxChars = 88) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];
  const lines = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      current = w;
    } else if (current.length + 1 + w.length <= maxChars) {
      current += ' ' + w;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Convert plain-text / markdown-light document into styled PDF lines.
 */
function parseDocumentToStyledLines(title, subtitle, bodyText) {
  const styled = [];
  if (title) {
    styled.push({ text: title, font: 'F2', size: 16, gapAfter: 6 });
  }
  if (subtitle) {
    for (const l of wrapLine(subtitle, 92)) {
      styled.push({ text: l, font: 'F1', size: 9.5, gapAfter: 3, color: '0.28 0.35 0.45' });
    }
    styled.push({ text: '', font: 'F1', size: 6, gapAfter: 4, rule: true });
  }

  const rawLines = String(bodyText || '').split(/\r?\n/);
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) {
      styled.push({ text: '', font: 'F1', size: 6, gapAfter: 4 });
      continue;
    }
    // Section headings (ALL CAPS or ## Heading)
    if (trimmed.startsWith('## ') || trimmed.startsWith('# ')) {
      const heading = trimmed.replace(/^#+\s*/, '').toUpperCase();
      styled.push({ text: '', font: 'F1', size: 4, gapAfter: 2 });
      styled.push({ text: heading, font: 'F2', size: 11, gapAfter: 4, color: '0.11 0.31 0.85' });
      continue;
    }
    if (/^[A-Z][A-Z0-9\s/&,-]{3,45}$/.test(trimmed)) {
      styled.push({ text: '', font: 'F1', size: 4, gapAfter: 2 });
      styled.push({ text: trimmed, font: 'F2', size: 11, gapAfter: 4, color: '0.11 0.31 0.85' });
      continue;
    }
    // Bullet points
    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      const bulletText = trimmed.slice(2).trim();
      const wrapped = wrapLine(bulletText, 84);
      wrapped.forEach((w, idx) => {
        styled.push({
          text: idx === 0 ? `* ${w}` : `  ${w}`,
          font: 'F1',
          size: 10,
          gapAfter: 3.5,
          indent: 10
        });
      });
      continue;
    }
    // Regular paragraph
    for (const w of wrapLine(trimmed, 88)) {
      styled.push({ text: w, font: 'F1', size: 10, gapAfter: 3.5 });
    }
  }
  return styled;
}

export function buildPdfBuffer({ title = '', subtitle = '', body = '' }) {
  const pageWidth = 595.28; // A4 width in pt
  const pageHeight = 841.89; // A4 height in pt
  const marginX = 48;
  const topY = pageHeight - 48;
  const bottomY = 48;

  const styledLines = parseDocumentToStyledLines(title, subtitle, body);
  const pages = [];
  let currentOps = [];
  let y = topY;

  const pushPage = () => {
    pages.push(currentOps.join('\n'));
    currentOps = [];
    y = topY;
  };

  for (const item of styledLines) {
    const lineHeight = item.size * 1.25 + (item.gapAfter || 2);
    if (y - lineHeight < bottomY) {
      pushPage();
    }
    if (item.rule) {
      currentOps.push(`0.8 0.84 0.88 RG 0.7 w ${marginX} ${y.toFixed(2)} m ${(pageWidth - marginX).toFixed(2)} ${y.toFixed(2)} l S`);
      y -= 8;
      continue;
    }
    if (item.text) {
      const x = marginX + (item.indent || 0);
      const color = item.color || '0.08 0.11 0.16';
      currentOps.push(
        `BT /${item.font} ${item.size} Tf ${color} rg ${x.toFixed(2)} ${y.toFixed(2)} Td (${sanitizePdfText(item.text)}) Tj ET`
      );
    }
    y -= lineHeight;
  }
  if (currentOps.length > 0 || pages.length === 0) {
    pages.push(currentOps.join('\n'));
  }

  // Assemble PDF objects:
  // 1: Catalog, 2: Pages, 3: F1 (Helvetica), 4: F2 (Helvetica-Bold), then pairs of (Page, Content)
  const objects = [];
  const pageObjIds = [];

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj');
  objects.push('2 0 obj\n<< /Type /Pages /Kids [__KIDS__] /Count __COUNT__ >>\nendobj');
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj');
  objects.push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj');

  let nextId = 5;
  for (const contentStream of pages) {
    const pageId = nextId++;
    const contentId = nextId++;
    pageObjIds.push(`${pageId} 0 R`);

    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>\nendobj`
    );
    const len = Buffer.byteLength(contentStream, 'utf8');
    objects.push(
      `${contentId} 0 obj\n<< /Length ${len} >>\nstream\n${contentStream}\nendstream\nendobj`
    );
  }

  objects[1] = objects[1]
    .replace('__KIDS__', pageObjIds.join(' '))
    .replace('__COUNT__', String(pages.length));

  const chunks = ['%PDF-1.4\n'];
  const offsets = [0];
  let bytePos = Buffer.byteLength(chunks[0], 'utf8');

  for (const obj of objects) {
    offsets.push(bytePos);
    const entry = `${obj}\n`;
    chunks.push(entry);
    bytePos += Buffer.byteLength(entry, 'utf8');
  }

  const xrefOffset = bytePos;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i < offsets.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }

  chunks.push(xrefLines.join(''));
  chunks.push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return Buffer.from(chunks.join(''), 'utf8');
}
