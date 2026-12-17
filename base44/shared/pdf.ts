// Server-side PDF rendering for the résumé and cover letter.
//
// The same document the Word export builds, drawn with pdf-lib: the chosen style's
// typography (base44/shared/resumeTemplates.ts) and its section order, so the PDF a
// candidate downloads carries exactly what the Word file carries. Only the standard PDF
// fonts are available, so a style's serif family draws
// as Times and its sans family as Helvetica; decorative treatments (bands behind the
// identity, portraits) are not reproduced. Text stays real and selectable, which keeps the
// file readable by applicant tracking systems.

import { PDFDocument, StandardFonts, rgb } from 'npm:pdf-lib@1.17.1';
import { documentFile, documentName } from './filenames.ts';
import { applyLayoutToTheme, applyStyleOverrides, resolveDocxConfig, resolveDocxTheme, tintHex } from './resumeTemplates.ts';

const PAGE = { width: 612, height: 792 }; // US Letter, points
const INK = rgb(0.12, 0.13, 0.16);
const MUTED = rgb(0.4, 0.42, 0.47);

const SECTION_LABELS: Record<string, string> = {
  summary: 'Professional summary',
  skills: 'Core skills',
  experience: 'Professional experience',
  education: 'Education',
  certifications: 'Certifications',
  keywords: 'Keywords for screening software'
};

// pdf-lib's standard fonts only cover WinAnsi; anything outside it would throw.
function safe(text: unknown): string {
  return String(text ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2013/g, '-')
    .replace(/\u2014/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/[\r\n\t\f\v]+/g, ' ')
    .replace(/[^\x20-\x7E\u00A1-\u00FF\u2022]/g, '')
    .trim();
}

function ink(value: unknown, fallback = INK) {
  const hex = String(value ?? '').replace('#', '').trim();
  if (!/^[0-9a-f]{6}$/i.test(hex)) return fallback;
  return rgb(
    parseInt(hex.slice(0, 2), 16) / 255,
    parseInt(hex.slice(2, 4), 16) / 255,
    parseInt(hex.slice(4, 6), 16) / 255
  );
}

function isSerif(font: unknown) {
  return /georgia|times|serif|garamond|cambria|playfair|merriweather/i.test(String(font ?? ''));
}

// Theme sizes are half-points and spacing is in twentieths of a point (twips).
function halfPoints(value: unknown, fallback: number) {
  return typeof value === 'number' && value > 0 ? value / 2 : fallback;
}

function twips(value: unknown, fallback: number) {
  return typeof value === 'number' && value > 0 ? value / 20 : fallback;
}

interface FontSet {
  regular: any;
  bold: any;
  italic: any;
}

interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface TextOptions {
  font?: any;
  size?: number;
  color?: any;
  align?: 'left' | 'center' | 'right';
  indent?: number;
  after?: number;
  before?: number;
  lineGap?: number;
  upper?: boolean;
}

class Writer {
  doc: PDFDocument;
  page: any;
  y: number;
  fonts: FontSet;
  margin: Margins;

  constructor(doc: PDFDocument, fonts: FontSet, margin: Margins) {
    this.doc = doc;
    this.fonts = fonts;
    this.margin = margin;
    this.page = doc.addPage([PAGE.width, PAGE.height]);
    this.y = PAGE.height - margin.top;
  }

  get width() {
    return PAGE.width - this.margin.left - this.margin.right;
  }

  ensure(height: number) {
    if (this.y - height < this.margin.bottom) {
      this.page = this.doc.addPage([PAGE.width, PAGE.height]);
      this.y = PAGE.height - this.margin.top;
    }
  }

  // Height still standing on this page before the bottom margin.
  room(): number {
    return this.y - this.margin.bottom;
  }

  wrap(text: string, font: any, size: number, width: number): string[] {
    const words = text.split(' ');
    const lines: string[] = [];
    let line = '';
    for (const word of words) {
      const candidate = line ? line + ' ' + word : word;
      if (font.widthOfTextAtSize(candidate, size) <= width) {
        line = candidate;
      } else {
        if (line) lines.push(line);
        // A single word wider than the column is broken by character.
        if (font.widthOfTextAtSize(word, size) > width) {
          let chunk = '';
          for (const ch of word) {
            if (font.widthOfTextAtSize(chunk + ch, size) <= width) chunk += ch;
            else {
              lines.push(chunk);
              chunk = ch;
            }
          }
          line = chunk;
        } else {
          line = word;
        }
      }
    }
    if (line) lines.push(line);
    return lines;
  }

  text(raw: unknown, opts: TextOptions = {}) {
    const value = opts.upper ? safe(raw).toUpperCase() : safe(raw);
    if (!value) return;
    const font = opts.font || this.fonts.regular;
    const size = opts.size || 10.5;
    const color = opts.color || INK;
    const indent = opts.indent || 0;
    const lineHeight = size * (opts.lineGap || 1.35);
    if (opts.before) this.y -= opts.before;
    const lines = this.wrap(value, font, size, this.width - indent);
    for (const line of lines) {
      this.ensure(lineHeight);
      const textWidth = font.widthOfTextAtSize(line, size);
      const x = opts.align === 'center'
        ? (PAGE.width - textWidth) / 2
        : opts.align === 'right'
          ? PAGE.width - this.margin.right - textWidth
          : this.margin.left + indent;
      this.page.drawText(line, { x, y: this.y - size, size, font, color });
      this.y -= lineHeight;
    }
    this.y -= opts.after ?? 4;
  }

  // A list printed as one designed line — the skills. Items wrap between themselves and
  // never inside one, and the whole list is kept on a single page, so a printed page can
  // never show half of it and read as a shorter list than the screen shows.
  flow(items: string[], separator: string, opts: TextOptions = {}) {
    const font = opts.font || this.fonts.regular;
    const size = opts.size || 10.5;
    const color = opts.color || INK;
    const lineHeight = size * (opts.lineGap || 1.35);
    const sep = separator || '   \u2022   ';
    const labels = items.map((item) => safe(item)).filter(Boolean);
    if (!labels.length) return;
    const lines: string[] = [];
    let current = '';
    labels.forEach((label, index) => {
      const unit = index === 0 ? label : sep + label;
      if (current && font.widthOfTextAtSize(current + unit, size) > this.width) {
        lines.push(current);
        current = unit.trimStart();
      } else {
        current += unit;
      }
    });
    if (current) lines.push(current);
    this.ensure(lines.length * lineHeight + (opts.after ?? 4));
    lines.forEach((line) => {
      this.page.drawText(line, {
        x: this.margin.left + (opts.indent || 0),
        y: this.y - size,
        size,
        font,
        color
      });
      this.y -= lineHeight;
    });
    this.y -= opts.after ?? 4;
  }

  // One line drawn as several runs, each in its own font, size and colour: the degree and
  // its dates sit side by side the way the preview prints them.
  runs(items: { text: string; font?: any; size?: number; color?: any }[], opts: TextOptions = {}) {
    const size = opts.size || 10.5;
    const lineHeight = size * (opts.lineGap || 1.35);
    this.ensure(lineHeight);
    let x = this.margin.left + (opts.indent || 0);
    for (const item of items) {
      const value = safe(item.text);
      if (!value) continue;
      const font = item.font || this.fonts.regular;
      const runSize = item.size || size;
      this.page.drawText(value, { x, y: this.y - size, size: runSize, font, color: item.color || INK });
      x += font.widthOfTextAtSize(value, runSize);
    }
    this.y -= lineHeight;
    this.y -= opts.after ?? 2;
  }

  // A full-width filled band; the caller writes the text inside it.
  band(color: any, height: number) {
    this.ensure(height);
    this.page.drawRectangle({
      x: 0,
      y: this.y - height,
      width: PAGE.width,
      height,
      color
    });
    this.y -= height;
  }

  rule(color: any, thickness: number, width?: number, align: 'left' | 'center' | 'right' = 'left') {
    const lineWidth = Math.min(width || this.width, this.width);
    const x = align === 'center'
      ? (PAGE.width - lineWidth) / 2
      : align === 'right'
        ? PAGE.width - this.margin.right - lineWidth
        : this.margin.left;
    this.page.drawLine({
      start: { x, y: this.y },
      end: { x: x + lineWidth, y: this.y },
      thickness,
      color
    });
    this.y -= thickness + 2;
  }

  bullet(raw: unknown, opts: TextOptions & { marker?: string; markerColor?: any } = {}) {
    const value = safe(raw);
    if (!value) return;
    const font = opts.font || this.fonts.regular;
    const size = opts.size || 10.5;
    const color = opts.color || INK;
    const indent = opts.indent ?? 14;
    const lineHeight = size * (opts.lineGap || 1.35);
    const marker = safe(opts.marker) || '\u2022';
    const lines = this.wrap(value, font, size, this.width - indent);
    lines.forEach((line, index) => {
      this.ensure(lineHeight);
      if (index === 0) {
        this.page.drawText(marker, {
          x: this.margin.left + 3,
          y: this.y - size,
          size,
          font,
          color: opts.markerColor || color
        });
      }
      this.page.drawText(line, { x: this.margin.left + indent, y: this.y - size, size, font, color });
      this.y -= lineHeight;
    });
    this.y -= opts.after ?? 2;
  }

  // Two columns of short items, the left half beside the right, on one shared baseline.
  columns(left: string[], right: string[], opts: TextOptions = {}) {
    const font = opts.font || this.fonts.regular;
    const size = opts.size || 10.5;
    const color = opts.color || INK;
    const lineHeight = size * (opts.lineGap || 1.35);
    const columnWidth = (this.width - 16) / 2;
    const rows = Math.max(left.length, right.length);
    for (let index = 0; index < rows; index += 1) {
      const leftLines = left[index] ? this.wrap(left[index], font, size, columnWidth) : [];
      const rightLines = right[index] ? this.wrap(right[index], font, size, columnWidth) : [];
      const height = Math.max(leftLines.length, rightLines.length, 1) * lineHeight;
      this.ensure(height);
      const top = this.y;
      leftLines.forEach((line, lineIndex) => {
        this.page.drawText(line, {
          x: this.margin.left,
          y: top - size - lineIndex * lineHeight,
          size,
          font,
          color
        });
      });
      rightLines.forEach((line, lineIndex) => {
        this.page.drawText(line, {
          x: this.margin.left + columnWidth + 16,
          y: top - size - lineIndex * lineHeight,
          size,
          font,
          color
        });
      });
      this.y = top - height;
    }
    this.y -= opts.after ?? 4;
  }

  // Skills on their own plates: one wrapping row, a two-column grid, or one per line. A
  // bubble carries an outline, a block a heavier fill, and the plate tints the list's colour.
  chips(items: string[], opts: TextOptions & { fill?: any; border?: any; cols?: number; stack?: boolean } = {}) {
    const font = opts.font || this.fonts.regular;
    const size = opts.size || 10.5;
    const color = opts.color || INK;
    const pad = Math.max(4, size * 0.45);
    const gap = 6;
    const rowHeight = size + pad * 1.4;
    const labels = items.map((item) => safe(item)).filter(Boolean);
    if (!labels.length) return;

    const perRow = opts.stack ? 1 : opts.cols === 2 ? 2 : 0;
    const rows: string[][] = [];
    if (perRow) {
      for (let i = 0; i < labels.length; i += perRow) rows.push(labels.slice(i, i + perRow));
    } else {
      let row: string[] = [];
      let used = 0;
      for (const label of labels) {
        const width = font.widthOfTextAtSize(label, size) + pad * 2;
        if (row.length && used + gap + width > this.width) {
          rows.push(row);
          row = [];
          used = 0;
        }
        used += row.length ? gap + width : width;
        row.push(label);
      }
      if (row.length) rows.push(row);
    }

    const columnWidth = perRow === 2 ? (this.width - gap) / 2 : this.width;
    for (const row of rows) {
      this.ensure(rowHeight);
      let x = this.margin.left;
      row.forEach((label, index) => {
        const width = perRow
          ? Math.min(font.widthOfTextAtSize(label, size) + pad * 2, columnWidth)
          : font.widthOfTextAtSize(label, size) + pad * 2;
        if (perRow && index) x = this.margin.left + index * (columnWidth + gap);
        const y = this.y - rowHeight;
        this.page.drawRectangle({
          x,
          y,
          width,
          height: rowHeight,
          color: opts.fill,
          borderColor: opts.border,
          borderWidth: opts.border ? 0.7 : 0
        });
        this.page.drawText(label, { x: x + pad, y: y + rowHeight / 2 - size * 0.35, size, font, color });
        if (!perRow) x += width + gap;
      });
      this.y -= rowHeight + 2;
    }
    this.y -= opts.after ?? 4;
  }
}

async function open(margin: Margins) {
  const doc = await PDFDocument.create();
  const sans: FontSet = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique)
  };
  const serif: FontSet = {
    regular: await doc.embedFont(StandardFonts.TimesRoman),
    bold: await doc.embedFont(StandardFonts.TimesRomanBold),
    italic: await doc.embedFont(StandardFonts.TimesRomanItalic)
  };
  return { doc, writer: new Writer(doc, sans, margin), families: { sans, serif } };
}

function cleanFilename(parts: unknown[], fallback: string) {
  const name = parts
    .map((p) => safe(p))
    .filter(Boolean)
    .join(' - ')
    .replace(/[\\/:*?"<>|]+/g, '')
    .trim();
  return (name || fallback) + '.pdf';
}

export async function buildResumePdf({
  profile,
  company,
  resume,
  template,
  layout,
  overrides
}: {
  profile: any;
  resume: any;
  // The posting this résumé is aimed at. It only feeds the file name.
  company?: string;
  template?: string;
  layout?: any;
  overrides?: any;
}) {
  // The style's own placement and section order, with the candidate's adjustments and the
  // parts they restyled by clicking them in the preview on top.
  const theme = applyStyleOverrides(applyLayoutToTheme(resolveDocxTheme(template), layout), overrides);
  const config = resolveDocxConfig(template, layout);
  // The file prints the résumé exactly as the page shows it: nothing is trimmed on the way
  // out, so a skill the candidate added is a skill the reader receives.
  const data: any = resume || {};

  const side = Math.max(34, twips(theme.margin, 50.4));
  const margin: Margins = { top: side, right: side, bottom: side, left: side };
  const { doc, writer: w, families } = await open(margin);
  // The title is what a print or Save-as-PDF dialog offers as the file name, so the
  // document carries the same name the download would have given it.
  doc.setTitle(documentName({ fullName: profile?.full_name, kind: 'resume', company }));
  doc.setProducer('Spokefolio');
  if (profile?.full_name) doc.setAuthor(String(profile.full_name));
  const pick = (name: unknown): FontSet => (isSerif(name) ? families.serif : families.sans);

  // --- identity block ---
  const nameFont = pick(theme.nameFont).bold;
  const nameSize = halfPoints(theme.nameSize, 22);
  const nameColor = ink(theme.identityNameColor || theme.nameColor, INK);
  const headlineFont = pick(theme.headlineFont).regular;
  const headlineSize = halfPoints(theme.headlineSize, 11);
  const headlineColor = ink(theme.identityHeadlineColor || theme.headlineColor, MUTED);
  const contactFont = pick(theme.contactFont).regular;
  const contactSize = halfPoints(theme.contactSize, 9.5);
  const contactColor = ink(theme.identityContactColor || theme.contactColor, MUTED);
  const align: 'left' | 'center' | 'right' = theme.nameAlign || 'left';
  const nameAlign = theme.identityFill ? 'left' : align;
  const headlineAlign = theme.identityFill ? 'left' : theme.headlineAlign || align;
  const contactAlign = theme.identityFill ? 'left' : theme.contactAlign || align;
  const nameText = safe(profile?.full_name || 'Your Name');
  const headlineText = data.headline ? safe(data.headline) : '';
  // The same line the preview prints: same details, same order, same separator.
  const contact = [profile?.email, profile?.phone, profile?.location, profile?.linkedin, profile?.website]
    .filter(Boolean)
    .map((part) => safe(part))
    .join(theme.contactSeparator || '   \u2022   ');

  if (theme.identityFill) {
    const pad = 20;
    const columns = w.width - pad * 2;
    const nameLines = w.wrap(theme.nameUpper ? nameText.toUpperCase() : nameText, nameFont, nameSize, columns).length;
    const headlineLines = headlineText ? w.wrap(headlineText, headlineFont, headlineSize, columns).length : 0;
    const contactLines = contact ? w.wrap(contact, contactFont, contactSize, columns).length : 0;
    const height = pad * 2
      + nameLines * nameSize * 1.15
      + (headlineLines ? headlineLines * headlineSize * 1.35 + 5 : 0)
      + (contactLines ? contactLines * contactSize * 1.6 + 2 : 0);
    w.band(ink(theme.identityFill), height);
    // The texts sit back inside the band just drawn.
    w.y += height;
    w.text(nameText, { font: nameFont, size: nameSize, color: nameColor, upper: theme.nameUpper, align: nameAlign, indent: pad, after: 4 });
    if (headlineText) w.text(headlineText, { font: headlineFont, size: headlineSize, color: headlineColor, upper: theme.headlineUpper, align: headlineAlign, indent: pad, after: 3 });
    if (contact) w.text(contact, { font: contactFont, size: contactSize, color: contactColor, align: contactAlign, indent: pad, after: 0 });
    w.y = PAGE.height - margin.top - height;
  } else {
    // A style with a coloured bar down the left edge of its heading (editorial, emerald)
    // draws that bar and sets the heading clear of it, exactly as the preview does.
    const indent = theme.identityBar ? 16 : 0;
    const top = w.y;
    w.text(nameText, { font: nameFont, size: nameSize, color: nameColor, upper: theme.nameUpper, align: nameAlign, indent, after: 3 });
    if (headlineText) w.text(headlineText, { font: headlineFont, size: headlineSize, color: headlineColor, upper: theme.headlineUpper, align: headlineAlign, indent, after: 4 });
    if (contact) w.text(contact, { font: contactFont, size: contactSize, color: contactColor, align: contactAlign, indent, after: 2 });
    if (indent) {
      const bottom = w.y - 1;
      w.page.drawRectangle({
        x: w.margin.left,
        y: bottom,
        width: 5,
        height: Math.max(1, top - bottom),
        color: ink(theme.identityBar)
      });
    }
  }

  if (theme.identityRule) {
    w.rule(ink(theme.identityRule, MUTED), Math.max(0.8, twips(theme.identityRuleSize, 1)), w.width, align);
  } else if (!theme.identityBar) {
    w.y -= 6;
  }

  // --- sections ---
  const sectionFont = pick(theme.sectionFont)[theme.sectionBold === false ? 'regular' : 'bold'];
  const sectionSize = halfPoints(theme.sectionSize, 10);
  const sectionColor = ink(theme.sectionColor, INK);
  const sectionBefore = twips(theme.sectionBefore, 16);
  const sectionAfter = twips(theme.sectionAfter, 8);

  const heading = (id: string) => {
    const label = SECTION_LABELS[id] || id;
    const text = theme.sectionUpper === false ? label : label.toUpperCase();
    // The heading sits where the candidate placed it: the style's own alignment by default.
    const headingAlign: 'left' | 'center' | 'right' = theme.sectionAlign || 'left';
    w.y -= sectionBefore;
    if (theme.sectionFill) {
      const height = sectionSize * 1.9 + 8;
      w.band(ink(theme.sectionFill), height);
      const top = w.y + height;
      const textWidth = sectionFont.widthOfTextAtSize(safe(text), sectionSize);
      const x = headingAlign === 'center'
        ? (PAGE.width - textWidth) / 2
        : headingAlign === 'right'
          ? PAGE.width - w.margin.right - textWidth - 6
          : w.margin.left + 6;
      w.page.drawText(safe(text), {
        x,
        y: top - 4 - sectionSize,
        size: sectionSize,
        font: sectionFont,
        color: sectionColor
      });
      w.y -= sectionAfter;
    } else {
      w.text(text, { font: sectionFont, size: sectionSize, color: sectionColor, align: headingAlign, after: 1 });
      if (theme.sectionRule) {
        w.rule(ink(theme.sectionRule, MUTED), Math.max(0.6, twips(theme.sectionRuleSize, 0.6)), w.width, theme.sectionAlign || 'left');
      } else if (theme.sectionBar) {
        w.rule(ink(theme.sectionBar), Math.max(1, twips(theme.sectionBarSize, 1.6)), Math.min(64, w.width), theme.sectionAlign || 'left');
      }
      w.y -= sectionAfter;
    }
  };

  const bodyFont = pick(theme.bodyFont);
  const bodySize = halfPoints(theme.bodySize, 10.5);
  const bodyColor = ink(theme.bodyColor, INK);
  const bodyGap = theme.bodyLine ? theme.bodyLine / 240 : 1.35;
  const roleFont = pick(theme.roleFont).bold;
  const roleSize = halfPoints(theme.roleSize, 11);
  const roleColor = ink(theme.roleColor, INK);
  const metaFont = pick(theme.metaFont)[theme.metaItalic ? 'italic' : 'regular'];
  const metaSize = halfPoints(theme.metaSize, 9.5);
  const metaColor = ink(theme.metaColor, MUTED);
  // The keyword line follows the meta treatment unless it was restyled on its own.
  const keywordFont = theme.keywordFont ? pick(theme.keywordFont)[theme.metaItalic ? 'italic' : 'regular'] : metaFont;
  const keywordSize = halfPoints(theme.keywordSize ?? theme.metaSize, metaSize);
  const keywordColor = ink(theme.keywordColor ?? theme.metaColor, metaColor);
  const bulletSize = halfPoints(theme.bulletSize, bodySize);
  const bulletColor = ink(theme.bulletColor, bodyColor);
  const marker = theme.bulletMarker || '\u2022';

  const blocks: Record<string, () => void> = {
    summary: () => {
      if (!data.summary) return;
      // The preview keeps the candidate's own paragraph breaks, so the page keeps them too.
      const paragraphs = String(data.summary).split(/\n+/).map((line) => line.trim()).filter(Boolean);
      for (const paragraph of paragraphs) {
        w.text(paragraph, { font: bodyFont.regular, size: bodySize, color: bodyColor, lineGap: bodyGap, after: 2 });
      }
      w.y -= 2;
    },
    skills: () => {
      const skills = (Array.isArray(data.skills) ? data.skills : []).filter(Boolean).map((s: unknown) => safe(s));
      if (!skills.length) return;
      // Kept unsanitised: safe() trims the separator's own padding, and the preview's
      // bullets sit in a wide gap.
      const separator = String(theme.skillsSeparator || '   \u2022   ');
      const font = pick(theme.skillsFont)[theme.skillsBold ? 'bold' : 'regular'];
      const size = halfPoints(theme.skillsSize, bodySize);
      const color = ink(theme.skillsColor, bodyColor);
      // Each skill can sit on its own plate instead: a bubble carries an outline, a block a
      // heavier fill, and the plate tints the list's own colour.
      const shape = theme.skillsShape || 'none';
      if (shape !== 'none') {
        const plate = tintHex(theme.skillsColor || theme.bodyColor, shape === 'bubble' ? 0.12 : 0.2);
        const outline = shape === 'bubble' ? tintHex(theme.skillsColor || theme.bodyColor, 0.5) : undefined;
        w.chips(skills, {
          font,
          size,
          color,
          fill: ink(plate),
          border: outline ? ink(outline) : undefined,
          cols: theme.skillsLayout === 'columns' ? 2 : 1,
          stack: theme.skillsLayout === 'lines',
          after: 4
        });
        return;
      }
      // The list reads as one designed line, one skill per line, or two columns.
      if (theme.skillsLayout === 'lines') {
        for (const item of skills) w.text(item, { font, size, color, lineGap: bodyGap, after: 2 });
        w.y -= 3;
        return;
      }
      if (theme.skillsLayout === 'columns') {
        const half = Math.ceil(skills.length / 2);
        w.columns(skills.slice(0, half), skills.slice(half), { font, size, color, lineGap: bodyGap, after: 4 });
        return;
      }
      w.flow(skills, separator, { font, size, color, lineGap: bodyGap, after: 4 });
    },
    experience: () => {
      const roles = (Array.isArray(data.experience) ? data.experience : []).filter(
        (role: any) => role && (role.title || role.organization || (Array.isArray(role.bullets) && role.bullets.length))
      );
      for (const role of roles) {
        w.ensure(40);
        w.y -= 4;
        w.text([role.title, role.organization].filter(Boolean).join(', '), {
          font: roleFont,
          size: roleSize,
          color: roleColor,
          upper: theme.roleUpper,
          after: 1
        });
        const details = [role.dates, role.location].filter(Boolean).join('   \u2022   ');
        if (details) w.text(details, { font: metaFont, size: metaSize, color: metaColor, after: 3 });
        if (role.summary) {
          w.text(role.summary, { font: bodyFont.regular, size: bodySize, color: bodyColor, lineGap: bodyGap, after: 3 });
        }
        for (const item of Array.isArray(role.bullets) ? role.bullets : []) {
          w.bullet(item, {
            font: bodyFont.regular,
            size: bulletSize,
            color: bodyColor,
            lineGap: bodyGap,
            marker,
            markerColor: bulletColor
          });
        }
      }
    },
    education: () => {
      const items = (Array.isArray(data.education) ? data.education : []).filter(
        (item: any) => item && (item.degree || item.institution || item.detail)
      );
      for (const item of items) {
        w.ensure(30);
        w.y -= 3;
        const degree = [item.degree, item.institution].filter(Boolean).join(', ');
        const dates = item.dates ? safe(item.dates) : '';
        // The degree and its dates share one line, the dates in the smaller meta treatment,
        // exactly as the preview prints them.
        const inline = degree && dates
          && roleFont.widthOfTextAtSize(safe(degree), roleSize) + metaFont.widthOfTextAtSize('    ' + dates, metaSize) <= w.width;
        if (inline) {
          w.runs([
            { text: degree, font: roleFont, size: roleSize, color: roleColor },
            { text: '    ' + dates, font: metaFont, size: metaSize, color: metaColor }
          ], { size: roleSize, after: 1 });
        } else {
          if (degree) w.text(degree, { font: roleFont, size: roleSize, color: roleColor, after: dates ? 1 : 3 });
          if (dates) w.text(dates, { font: metaFont, size: metaSize, color: metaColor, after: 1 });
        }
        if (item.detail) w.text(item.detail, { font: bodyFont.regular, size: bodySize, color: bodyColor, lineGap: bodyGap, after: 3 });
      }
    },
    certifications: () => {
      for (const item of Array.isArray(data.certifications) ? data.certifications.filter(Boolean) : []) {
        w.bullet(item, {
          font: bodyFont.regular,
          size: bulletSize,
          color: bodyColor,
          lineGap: bodyGap,
          marker,
          markerColor: bulletColor
        });
      }
    },
    keywords: () => {
      const keywords = (Array.isArray(data.keywords) ? data.keywords : []).filter(Boolean).map((k: unknown) => safe(k));
      if (keywords.length) {
        w.text(keywords.join('   \u00B7   '), {
          font: keywordFont,
          size: keywordSize,
          color: keywordColor,
          lineGap: bodyGap,
          after: 4
        });
      }
    }
  };

  const has: Record<string, boolean> = {
    summary: Boolean(data.summary),
    skills: Array.isArray(data.skills) && data.skills.filter(Boolean).length > 0,
    experience: Array.isArray(data.experience) && data.experience.length > 0,
    education: Array.isArray(data.education) && data.education.length > 0,
    certifications: Array.isArray(data.certifications) && data.certifications.filter(Boolean).length > 0,
    keywords: Array.isArray(data.keywords) && data.keywords.filter(Boolean).length > 0
  };

  // A section heading is never left alone at the foot of a page. Before each heading is
  // drawn, the writer reserves the height of the heading plus the first line of the
  // section's own content; when the pair cannot both land, the whole group moves to the
  // top of the next page - the same keep-with-next the Word file carries.
  const headingHeight = () => {
    const body = theme.sectionFill
      ? sectionSize * 1.9 + 8
      : sectionSize * 1.35 + 1;
    const rule = theme.sectionFill
      ? 0
      : theme.sectionRule
        ? Math.max(0.6, twips(theme.sectionRuleSize, 0.6)) + 2
        : theme.sectionBar
          ? Math.max(1, twips(theme.sectionBarSize, 1.6)) + 2
          : 0;
    return sectionBefore + body + rule + sectionAfter;
  };

  const skillsFirstUnit = () => {
    const size = halfPoints(theme.skillsSize, bodySize);
    const chipRow = theme.skillsShape && theme.skillsShape !== 'none' && theme.skillsLayout !== 'lines'
      ? size * 2.2 + 10
      : 0;
    const line = size * 1.35 + 4;
    return Math.max(chipRow || 0, line);
  };

  const firstUnit: Record<string, number> = {
    summary: data.summary ? bodySize * bodyGap + 4 : 0,
    skills: skillsFirstUnit(),
    // The same guards the blocks apply to their own first lines.
    experience: 40,
    education: 30,
    certifications: bulletSize * bodyGap + 2,
    keywords: keywordSize * bodyGap + 4
  };

  for (const id of config.sections) {
    if (!has[id] || !blocks[id]) continue;
    w.ensure(headingHeight() + (firstUnit[id] || 0));
    heading(id);
    blocks[id]();
  }

  const bytes = await doc.save();
  return {
    bytes,
    filename: documentFile({ fullName: profile?.full_name, kind: 'resume', company, extension: 'pdf' }),
    pages: doc.getPageCount()
  };
}

export async function buildCoverLetterPdf({
  profile,
  cover_letter,
  recipient
}: {
  profile: any;
  cover_letter: string;
  recipient?: { company?: string; job_title?: string };
}) {
  const margin: Margins = { top: 54, right: 54, bottom: 54, left: 54 };
  const { doc, writer: w, families } = await open(margin);
  doc.setTitle(documentName({ fullName: profile?.full_name, kind: 'cover', company: recipient?.company }));
  doc.setProducer('Spokefolio');
  if (profile?.full_name) doc.setAuthor(String(profile.full_name));
  const fonts = families.sans;

  w.text(profile?.full_name || 'Your Name', { font: fonts.bold, size: 20, after: 2 });
  const contact = [profile?.email, profile?.phone, profile?.location, profile?.linkedin, profile?.website].filter(Boolean).join('   |   ');
  if (contact) w.text(contact, { size: 9.5, color: MUTED, after: 6 });
  w.y -= 10;

  const today = new Date().toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric' });
  w.text(today, { size: 10, color: MUTED, after: 12 });

  if (recipient?.company) w.text(recipient.company, { font: fonts.bold, size: 11, after: 1 });
  if (recipient?.job_title) w.text('Re: ' + recipient.job_title, { font: fonts.italic, size: 10, color: MUTED, after: 14 });

  const paragraphs = String(cover_letter || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (const paragraph of paragraphs) w.text(paragraph, { size: 10.5, after: 9, lineGap: 1.45 });

  const bytes = await doc.save();
  return {
    bytes,
    filename: documentFile({ fullName: profile?.full_name, kind: 'cover', company: recipient?.company, extension: 'pdf' }),
    pages: doc.getPageCount()
  };
}