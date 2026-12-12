// =====================================================================================
// report.js: turns a conversation report into a PDF file (used by save_report).
//
// Claude writes the content (only Claude has seen the conversation) as structured
// fields: summary, questions and answers, findings, actions, next steps. This file lays
// them out on A4 pages with pdfkit, a pure-JavaScript PDF library:
//
//   header        title, date, car, VIN, adapter
//   Summary       a short paragraph
//   Questions and answers   numbered, question in bold, answer below
//   Findings      table with a coloured status (OK / watch / problem)
//   Actions taken, Next steps, Open questions   bullet lists
//   Appendix      the raw readings of the session (optional)
//
// Language: the report is written in the user's language. Claude writes the content and
// translates the fixed texts (DEFAULT_LABELS below); nothing is hardcoded to one language.
//
// Fonts: the PDF standard fonts (Helvetica...) only cover Western European letters. The
// report may be in any language (with any alphabet), so we embed a TrueType font that's already
// on the computer (Arial / Segoe UI on Windows, Arial on macOS, DejaVu / Liberation /
// Noto on Linux). Set OBD_MCP_PDF_FONT (and optionally OBD_MCP_PDF_FONT_BOLD) to a .ttf
// file to choose another. Only when none is found do we fall back to Helvetica.
//
// Inside text, **bold** is honoured and `code` backticks are dropped; nothing else of
// Markdown is interpreted, so Claude should send plain sentences.
// =====================================================================================

import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';

// -------------------------------------------------------------------------------------
// Fonts
// -------------------------------------------------------------------------------------
const WIN_FONTS = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');

// Each candidate: [regular, bold, monospace]. The first one whose regular file exists wins.
const FONT_CANDIDATES = [
  [path.join(WIN_FONTS, 'arial.ttf'), path.join(WIN_FONTS, 'arialbd.ttf'), path.join(WIN_FONTS, 'consola.ttf')],
  [path.join(WIN_FONTS, 'segoeui.ttf'), path.join(WIN_FONTS, 'segoeuib.ttf'), path.join(WIN_FONTS, 'cour.ttf')],
  ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/System/Library/Fonts/Supplemental/Courier New.ttf'],
  ['/Library/Fonts/Arial.ttf', '/Library/Fonts/Arial Bold.ttf', '/Library/Fonts/Courier New.ttf'],
  ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf'],
  ['/usr/share/fonts/TTF/DejaVuSans.ttf', '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf', '/usr/share/fonts/TTF/DejaVuSansMono.ttf'],
  ['/usr/share/fonts/dejavu/DejaVuSans.ttf', '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/dejavu/DejaVuSansMono.ttf'],
  ['/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf'],
  ['/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf', '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf', '/usr/share/fonts/truetype/noto/NotoSansMono-Regular.ttf'],
];

const exists = (f) => { try { return !!f && fs.statSync(f).isFile(); } catch { return false; } };

// Pick the fonts once per report. Returns { regular, bold, mono, embedded }:
// file paths for TrueType fonts, or standard font names for the Helvetica fallback.
function pickFonts() {
  const custom = process.env.OBD_MCP_PDF_FONT;
  if (exists(custom)) {
    const bold = exists(process.env.OBD_MCP_PDF_FONT_BOLD) ? process.env.OBD_MCP_PDF_FONT_BOLD : custom;
    return { regular: custom, bold, mono: custom, embedded: true };
  }
  for (const [regular, bold, mono] of FONT_CANDIDATES) {
    if (!exists(regular)) continue;
    return { regular, bold: exists(bold) ? bold : regular, mono: exists(mono) ? mono : regular, embedded: true };
  }
  return { regular: 'Helvetica', bold: 'Helvetica-Bold', mono: 'Courier', embedded: false };
}

// -------------------------------------------------------------------------------------
// Layout constants (points: 72 per inch; A4 is 595 x 842)
// -------------------------------------------------------------------------------------
const MARGIN = 50;
const COLOR = { text: '#1f2328', muted: '#59636e', rule: '#d0d7de', accent: '#0b5cad', head: '#f3f5f7' };
const STATUS = {
  ok: { bg: '#dff3e4', fg: '#1a6b32' },
  watch: { bg: '#fff4d6', fg: '#8a5a00' },
  problem: { bg: '#fde2e1', fg: '#a4121b' },
};

// Every fixed text in the report. The report is written in the user's language: Claude
// writes the content in that language and passes translations of these labels (any it
// leaves out stay in English). {n} and {total} in page_of are the page numbers.
export const DEFAULT_LABELS = {
  title: 'Car diagnostic report',
  date: 'Date', car: 'Car', vin: 'VIN', adapter: 'Adapter',
  not_given: 'not given', not_read: 'not read', not_connected: 'not connected',
  summary: 'Summary',
  qa: 'Questions and answers',
  findings: 'Findings', finding: 'Finding', evidence: 'Evidence', status: 'Status', urgency: 'Urgency',
  ok: 'OK', watch: 'Watch', problem: 'Problem',
  actions: 'Actions taken', next_steps: 'Next steps', open_questions: 'Open questions',
  appendix: 'Appendix: readings taken in this session',
  appendix_note: 'The raw results of every reading, in order, exactly as the obd server returned them. Times are UTC.',
  sensor: 'Sensor', value: 'Value', unit: 'Unit / note', failed: 'failed',
  page_of: 'Page {n} of {total}',
};

// Drop Markdown that we don't render, so it doesn't show up as stray symbols.
const clean = (s) => String(s ?? '').replace(/`/g, '').replace(/^#+\s*/gm, '').trim();

// Write a paragraph in which **bold** parts are bold. pdfkit's `continued: true` keeps
// writing on the same line, so each part can switch font without breaking the line.
function rich(doc, text, { size = 10.5, indent = 0, color = COLOR.text, gap = 4 } = {}) {
  // split with a capture group: odd indexes are the bold parts. Empty parts are dropped.
  const parts = clean(text).split(/\*\*(.+?)\*\*/s)
    .map((t, i) => ({ t, bold: i % 2 === 1 }))
    .filter((p) => p.t);
  if (!parts.length) parts.push({ t: '—', bold: false });
  doc.fontSize(size).fillColor(color);
  const width = doc.page.width - MARGIN * 2 - indent;
  parts.forEach((part, i) => {
    doc.font(part.bold ? 'bold' : 'regular');
    const opts = { width, continued: i < parts.length - 1, lineGap: 1.5 };
    // Only the first part positions the text; the rest continue where it left off.
    if (i === 0) doc.text(part.t, MARGIN + indent, doc.y, opts);
    else doc.text(part.t, opts);
  });
  doc.moveDown(gap / size);
}

// Start a new page if fewer than `needed` points are left, so a heading is never the
// last line of a page.
function keepRoom(doc, needed) {
  if (doc.y + needed > doc.page.height - MARGIN) doc.addPage();
}

function heading(doc, text) {
  keepRoom(doc, 60);
  doc.moveDown(0.6);
  doc.font('bold').fontSize(13.5).fillColor(COLOR.accent).text(text, MARGIN, doc.y);
  const y = doc.y + 2;
  doc.moveTo(MARGIN, y).lineTo(doc.page.width - MARGIN, y).lineWidth(0.6).strokeColor(COLOR.rule).stroke();
  doc.y = y + 7;
}

function bullets(doc, items, numbered = false) {
  items.forEach((item, i) => {
    keepRoom(doc, 30);
    const y = doc.y;
    doc.font('regular').fontSize(10.5).fillColor(COLOR.muted)
      .text(numbered ? `${i + 1}.` : '•', MARGIN + 4, y, { width: 16, lineBreak: false });
    doc.y = y;
    rich(doc, item, { indent: 20, gap: 3 });
  });
}

// One table: header row shaded, thin grey borders. `rows` are arrays of cells (strings
// or pdfkit cell objects); widths are fractions of the page width.
function table(doc, header, rows, widths) {
  const usable = doc.page.width - MARGIN * 2;
  doc.font('regular').fontSize(9.5).fillColor(COLOR.text);
  doc.table({
    position: { x: MARGIN, y: doc.y },
    columnStyles: widths.map((w) => ({ width: usable * w })),
    defaultStyle: { padding: 5, border: 0.5, borderColor: COLOR.rule },
    data: [
      header.map((h) => ({ text: h, font: { src: 'bold' }, backgroundColor: COLOR.head })),
      ...rows,
    ],
  });
  doc.x = MARGIN;
  doc.moveDown(0.5);
}

// -------------------------------------------------------------------------------------
// The appendix: what the obd server actually returned, entry by entry.
// -------------------------------------------------------------------------------------
function appendix(doc, journal, L) {
  doc.addPage();
  heading(doc, L.appendix);
  rich(doc, L.appendix_note, { size: 9.5, color: COLOR.muted });

  for (const e of journal) {
    keepRoom(doc, 50);
    const args = Object.keys(e.args ?? {}).length ? `  ${JSON.stringify(e.args)}` : '';
    doc.moveDown(0.3);
    doc.font('bold').fontSize(9.5).fillColor(COLOR.text)
      .text(`${e.at.slice(11, 19)}  ${e.tool}${e.error ? `  (${L.failed})` : ''}`, MARGIN, doc.y, { continued: !!args });
    if (args) doc.font('regular').fillColor(COLOR.muted).text(args);
    doc.moveDown(0.2);

    // Live data reads best as a table; anything else as indented JSON.
    const data = e.result?.data;
    if (e.tool === 'read_live_data' && data && typeof data === 'object') {
      table(doc, [L.sensor, L.value, L.unit],
        Object.entries(data).map(([k, v]) => [k, v?.value ?? '—', v?.unit ?? v?.note ?? '']), [0.4, 0.2, 0.4]);
    } else {
      const body = e.error ?? JSON.stringify(e.result, null, 2);
      doc.font('mono').fontSize(8).fillColor(COLOR.text)
        .text(body, MARGIN + 8, doc.y, { width: doc.page.width - MARGIN * 2 - 8, lineGap: 0.5 });
      doc.moveDown(0.4);
    }
  }
}

// "Page 2 of 5" and the title at the bottom of every page. Drawn at the end, when the
// number of pages is known (bufferPages keeps every page open until then).
function footers(doc, title, L) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // writing inside the margin must not open a new page
    const y = doc.page.height - 32;
    doc.font('regular').fontSize(8).fillColor(COLOR.muted);
    doc.text(title, MARGIN, y, { width: 300, lineBreak: false });
    doc.text(L.page_of.replace('{n}', i + 1).replace('{total}', range.count), doc.page.width - MARGIN - 100, y, { width: 100, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
}

// -------------------------------------------------------------------------------------
// The report
//   file     where to write the PDF
//   meta     { title, date, car, vin, adapter, language, labels }  (labels: see DEFAULT_LABELS)
//   report   { summary, qa: [{question, answer}], findings: [{finding, evidence, status, urgency}],
//              actions: [], next_steps: [], open_questions: [] }
//   journal  the readings for the appendix, or [] to leave it out
// Resolves with { pages, font } once the file is completely written.
// -------------------------------------------------------------------------------------
export async function writeReportPdf(file, meta, report, journal = []) {
  const L = { ...DEFAULT_LABELS, ...meta.labels };
  const fonts = pickFonts();
  const doc = new PDFDocument({
    size: 'A4',
    margin: MARGIN,
    bufferPages: true,
    lang: meta.language || 'en', // tells screen readers and PDF viewers the report's language
    font: fonts.regular, // also the default font, so Helvetica is never loaded unless it's the fallback
    info: { Title: meta.title, Author: 'obd-mcp', Subject: `obd-mcp${meta.car ? `: ${meta.car}` : ''}` },
  });
  doc.registerFont('regular', fonts.regular);
  doc.registerFont('bold', fonts.bold);
  doc.registerFont('mono', fonts.mono);

  const done = new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file);
    out.on('finish', resolve);
    out.on('error', reject);
    doc.on('error', reject);
    doc.pipe(out);
  });

  // ---- Header -----------------------------------------------------------------------
  doc.font('bold').fontSize(20).fillColor(COLOR.text).text(clean(meta.title), MARGIN, MARGIN);
  doc.moveDown(0.4);
  const facts = [[L.date, meta.date], [L.car, meta.car], [L.vin, meta.vin], [L.adapter, meta.adapter]];
  for (const [label, value] of facts) {
    const y = doc.y;
    doc.font('bold').fontSize(10).fillColor(COLOR.muted).text(label, MARGIN, y, { width: 80 });
    doc.font('regular').fillColor(COLOR.text).text(value, MARGIN + 80, y, { width: doc.page.width - MARGIN * 2 - 80 });
    doc.moveDown(0.15);
  }

  // ---- Sections ---------------------------------------------------------------------
  heading(doc, L.summary);
  rich(doc, report.summary);

  if (report.qa?.length) {
    heading(doc, L.qa);
    report.qa.forEach(({ question, answer }, i) => {
      keepRoom(doc, 50);
      rich(doc, `**${i + 1}. ${clean(question).replace(/\*\*/g, '')}**`, { gap: 2 });
      rich(doc, answer, { indent: 14, gap: 8 });
    });
  }

  if (report.findings?.length) {
    heading(doc, L.findings);
    table(doc, [L.finding, L.evidence, L.status, L.urgency], report.findings.map((f) => {
      const s = STATUS[f.status] ?? STATUS.watch;
      return [clean(f.finding), clean(f.evidence),
        { text: L[f.status] ?? L.watch, backgroundColor: s.bg, textColor: s.fg, font: { src: 'bold' } },
        clean(f.urgency)];
    }), [0.25, 0.33, 0.17, 0.25]);
  }

  if (report.actions?.length) { heading(doc, L.actions); bullets(doc, report.actions); }
  if (report.next_steps?.length) { heading(doc, L.next_steps); bullets(doc, report.next_steps, true); }
  if (report.open_questions?.length) { heading(doc, L.open_questions); bullets(doc, report.open_questions); }

  if (journal.length) appendix(doc, journal, L);

  footers(doc, clean(meta.title), L);
  const pages = doc.bufferedPageRange().count;
  doc.end();
  await done;
  return { pages, font: fonts.embedded ? path.basename(fonts.regular) : 'Helvetica (no system font found; only Western European letters)' };
}
