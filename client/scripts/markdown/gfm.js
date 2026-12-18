/* eslint-disable */
/**
 * GFM (GitHub Flavored Markdown) parser and HTML renderer.
 * Implements https://github.github.com/gfm/
 *
 * Exports:
 *   parse(src)         → { blocks, refs }
 *   render(src)        → HTML string
 */

import { highlight } from './highlighter.js';

const RENDER_CACHE_LIMIT = 250;
const renderCache = new Map();

function getCachedRender(source) {
  if (!renderCache.has(source)) return null;

  const cached = renderCache.get(source);
  renderCache.delete(source);
  renderCache.set(source, cached);
  return cached;
}

function setCachedRender(source, html) {
  if (renderCache.has(source)) renderCache.delete(source);

  renderCache.set(source, html);

  if (renderCache.size <= RENDER_CACHE_LIMIT) return;

  const oldestKey = renderCache.keys().next().value;
  if (oldestKey !== undefined) renderCache.delete(oldestKey);
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Reject dangerous URL schemes. */
// Only absolute http(s) and mailto URLs become links or images; anything else (other schemes, relative paths,
// `#` anchors) renders as plain text. The URL parser drops the tabs/newlines and control chars that could hide a
// scheme like "java\nscript:", and its normalized href is what lands in the attribute.
const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const IMAGE_PROTOCOLS = new Set(['http:', 'https:']);

function safeUrl(url, protocols = LINK_PROTOCOLS) {
  try {
    const parsed = new URL(String(url ?? '').trim());
    return protocols.has(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

// ─── Inline parser ────────────────────────────────────────────────────────────

/**
 * Find the matching `]` for a `[` at `pos`.
 * Returns the index of `]`, or -1 if not found.
 */
function findCloseBracket(src, open) {
  let depth = 1;
  let i = open + 1;
  while (i < src.length && depth > 0) {
    if (src[i] === '\\') {
      i += 2;
      continue;
    }
    if (src[i] === '[') depth++;
    else if (src[i] === ']') depth--;
    i++;
  }
  return depth === 0 ? i - 1 : -1;
}

/**
 * Find the matching `)` for a `(` at `open`.
 * Returns the index just after `)`, or -1.
 */
function findCloseParen(src, open) {
  let depth = 1;
  let i = open + 1;
  while (i < src.length && depth > 0) {
    if (src[i] === '\\') {
      i += 2;
      continue;
    }
    if (src[i] === '(') depth++;
    else if (src[i] === ')') depth--;
    i++;
  }
  return depth === 0 ? i : -1;
}

/** Parse `(href "title")` content */
function parseDestTitle(inner) {
  inner = inner.trim();
  // Angle-bracket href
  const angleM = inner.match(/^<([^>]*)>\s*(?:"([^"]*)"|'([^']*)'|\(([^)]*)\))?\s*$/);
  if (angleM) return { href: angleM[1], title: angleM[2] || angleM[3] || angleM[4] || null };
  // Normal href
  const normalM = inner.match(/^(\S*)\s*(?:"([^"]*)"|'([^']*)'|\(([^)]*)\))?\s*$/);
  if (normalM) return { href: normalM[1], title: normalM[2] || normalM[3] || normalM[4] || null };
  return { href: inner, title: null };
}

/**
 * Try to parse a link/image from `src` starting at `pos` (which points at `[`).
 * Returns { href, title, text, end } or null.
 * `end` is the index just past the closing `)` or `]`.
 */
function parseLinkOrImage(src, pos, refs) {
  const closeB = findCloseBracket(src, pos);
  if (closeB === -1) return null;

  const text = src.slice(pos + 1, closeB);
  const after = src[closeB + 1];

  // Inline link: [text](dest "title")
  if (after === '(') {
    const closeP = findCloseParen(src, closeB + 1);
    if (closeP !== -1) {
      const { href, title } = parseDestTitle(src.slice(closeB + 2, closeP - 1));
      return { href, title, text, end: closeP };
    }
  }

  // Full reference link: [text][label]
  if (after === '[') {
    const closeBRef = findCloseBracket(src, closeB + 1);
    if (closeBRef !== -1) {
      const refLabel = src.slice(closeB + 2, closeBRef) || text;
      const key = refLabel.toLowerCase().replace(/\s+/g, ' ');
      if (refs[key]) return { ...refs[key], text, end: closeBRef + 1 };
    }
  }

  // Shortcut / collapsed reference: [text] or [text][]
  if (after === '[' && src[closeB + 2] === ']') {
    const key = text.toLowerCase().replace(/\s+/g, ' ');
    if (refs[key]) return { ...refs[key], text, end: closeB + 3 };
  }
  const key = text.toLowerCase().replace(/\s+/g, ' ');
  if (refs[key]) return { ...refs[key], text, end: closeB + 1 };

  return null;
}

/**
 * Emphasis / strong parsing using a simple delimiter-stack approach.
 * Handles `*`, `**`, `***`, `_`, `__`, `___`, and `~~` (strikethrough).
 *
 * We build a run of delimiter chars then search for the matching closer.
 */
function tryDelimiter(src, pos, refs) {
  const ch = src[pos];
  if (ch !== '*' && ch !== '_' && ch !== '~') return null;

  // Count run length
  let runLen = 0;
  while (pos + runLen < src.length && src[pos + runLen] === ch) runLen++;

  // Strikethrough: exactly ~~
  if (ch === '~') {
    if (runLen !== 2) return null;
    const closeIdx = src.indexOf('~~', pos + 2);
    if (closeIdx === -1 || closeIdx === pos + 2) return null;
    const inner = src.slice(pos + 2, closeIdx);
    return { html: `<del>${parseInline(inner, refs)}</del>`, end: closeIdx + 2 };
  }

  // For * and _, use lengths 1–3
  const n = Math.min(runLen, 3);

  // Left-flanking: not followed by Unicode whitespace
  const afterOpen = src[pos + n] || '';
  if (afterOpen === ' ' || afterOpen === '\n' || afterOpen === '\t' || afterOpen === '') return null;

  // For _, also require not alphanumeric before
  if (ch === '_') {
    const before = pos > 0 ? src[pos - 1] : '';
    if (/\w/.test(before)) return null;
  }

  // Search for matching closer, scanning forward
  let i = pos + n;
  while (i < src.length) {
    // Skip over code spans
    if (src[i] === '`') {
      let ticks = 0;
      while (i + ticks < src.length && src[i + ticks] === '`') ticks++;
      const closeIdx = src.indexOf('`'.repeat(ticks), i + ticks);
      if (closeIdx === -1) break;
      i = closeIdx + ticks;
      continue;
    }
    // Skip escaped chars
    if (src[i] === '\\') {
      i += 2;
      continue;
    }

    // Look for matching close delimiter
    if (src[i] === ch) {
      let closeRun = 0;
      while (i + closeRun < src.length && src[i + closeRun] === ch) closeRun++;
      const closeN = Math.min(closeRun, 3);
      if (closeN < n) {
        i += closeRun;
        continue;
      }

      // Right-flanking: not preceded by whitespace
      const beforeClose = src[i - 1] || '';
      if (beforeClose === ' ' || beforeClose === '\n' || beforeClose === '\t') {
        i += closeRun;
        continue;
      }
      if (ch === '_' && /\w/.test(src[i + closeN] || '')) {
        i += closeRun;
        continue;
      }

      const content = src.slice(pos + n, i);
      const inner = parseInline(content, refs);
      let html;
      if (n === 1) html = `<em>${inner}</em>`;
      else if (n === 2) html = `<strong>${inner}</strong>`;
      else html = `<em><strong>${inner}</strong></em>`;

      return { html, end: i + n };
    }
    i++;
  }

  return null;
}

const BACKSLASH_ESC = /^\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/;
const ENTITY_REF = /^&(?:#(?:\d{1,7}|[xX][0-9a-fA-F]{1,6})|[A-Za-z][A-Za-z0-9]{0,31});/;
const AUTOLINK_URL = /^<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*)>/;
const AUTOLINK_EMAIL =
  /^<([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>/;
const EXT_AUTOLINK = /^(?:https?:\/\/|www\.)\S+/;

/** Strip trailing punctuation from a bare autolink URL */
function trimTrailingPunct(url) {
  return url.replace(/[.,;:!?'")\]]+$/, '').replace(/\)+$/, match => (match.length >= 2 ? match.slice(0, -1) : match));
}

/**
 * Parse inline markdown elements from `src`.
 * Returns an HTML string.
 */
function parseInline(src, refs) {
  let out = '';
  let i = 0;
  const len = src.length;

  while (i < len) {
    const ch = src[i];

    // ── HTML entity (pass through named / numeric) ───────────────────────────
    if (ch === '&') {
      const eM = src.slice(i).match(ENTITY_REF);
      if (eM) {
        out += eM[0];
        i += eM[0].length;
        continue;
      }
      out += '&amp;';
      i++;
      continue;
    }

    // ── Backslash escape ─────────────────────────────────────────────────────
    if (ch === '\\') {
      const bM = src.slice(i).match(BACKSLASH_ESC);
      if (bM) {
        out += esc(bM[1]);
        i += 2;
        continue;
      }
      if (src[i + 1] === '\n') {
        out += '<br>';
        i += 2;
        continue;
      }
    }

    // ── Code span ────────────────────────────────────────────────────────────
    if (ch === '`') {
      let ticks = 0;
      while (i + ticks < len && src[i + ticks] === '`') ticks++;
      const openTickStr = '`'.repeat(ticks);
      const rest = src.slice(i + ticks);

      // Find matching close (exact same number of backticks, not surrounded by more)
      let closeAt = -1;
      let searchFrom = 0;
      while (searchFrom < rest.length) {
        const idx = rest.indexOf(openTickStr, searchFrom);
        if (idx === -1) break;
        const before = idx > 0 ? rest[idx - 1] : '';
        const after = rest[idx + ticks];
        if (before !== '`' && after !== '`') {
          closeAt = idx;
          break;
        }
        searchFrom = idx + 1;
      }

      if (closeAt !== -1) {
        let code = rest.slice(0, closeAt);
        // Collapse newlines, strip single surrounding spaces
        code = code.replace(/\r?\n/g, ' ');
        if (code.length > 2 && code[0] === ' ' && code[code.length - 1] === ' ' && !/^\s+$/.test(code))
          code = code.slice(1, -1);
        out += `<code>${esc(code)}</code>`;
        i += ticks + closeAt + ticks;
        continue;
      }
    }

    // ── Autolinks and comments ────────────────────────────────────────────────
    if (ch === '<') {
      const rest = src.slice(i);
      const urlM = rest.match(AUTOLINK_URL);
      if (urlM) {
        const url = urlM[1];
        const href = safeUrl(url);
        out += href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>` : esc(url);
        i += urlM[0].length;
        continue;
      }
      const emailM = rest.match(AUTOLINK_EMAIL);
      if (emailM) {
        out += `<a href="mailto:${esc(emailM[1])}">${esc(emailM[1])}</a>`;
        i += emailM[0].length;
        continue;
      }
      // Drop HTML comments
      const commentM = rest.match(/^<!--(?!>|->)[\s\S]*?-->/);
      if (commentM) {
        i += commentM[0].length;
        continue;
      }
      out += '&lt;';
      i++;
      continue;
    }

    // ── Image ─────────────────────────────────────────────────────────────────
    if (ch === '!' && src[i + 1] === '[') {
      const result = parseLinkOrImage(src, i + 1, refs);
      if (result) {
        const titleAttr = result.title ? ` title="${esc(result.title)}"` : '';
        const imgSrc = safeUrl(result.href, IMAGE_PROTOCOLS);
        out += imgSrc ? `<img src="${esc(imgSrc)}" alt="${esc(result.text)}"${titleAttr}>` : esc(result.text);
        i = result.end;
        continue;
      }
      out += esc(ch);
      i++;
      continue;
    }

    // ── Link ──────────────────────────────────────────────────────────────────
    if (ch === '[') {
      const result = parseLinkOrImage(src, i, refs);
      if (result) {
        const titleAttr = result.title ? ` title="${esc(result.title)}"` : '';
        const inner = parseInline(result.text, refs);
        const href = safeUrl(result.href);
        out += href
          ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${inner}</a>`
          : inner;
        i = result.end;
        continue;
      }
      out += esc(ch);
      i++;
      continue;
    }

    // ── Emphasis / strong / strikethrough ─────────────────────────────────────
    if (ch === '*' || ch === '_' || ch === '~') {
      const em = tryDelimiter(src, i, refs);
      if (em) {
        out += em.html;
        i = em.end;
        continue;
      }
      out += esc(ch);
      i++;
      continue;
    }

    // ── Extended autolinks (bare URLs) ────────────────────────────────────────
    if ((ch === 'h' || ch === 'w' || ch === 'f') && (i === 0 || /\s|[([>]/.test(src[i - 1] || ' '))) {
      const extM = src.slice(i).match(EXT_AUTOLINK);
      if (extM) {
        const rawUrl = trimTrailingPunct(extM[0]);
        const href = rawUrl.startsWith('www.') ? 'https://' + rawUrl : rawUrl;
        const safe = safeUrl(href);
        out += safe
          ? `<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${esc(rawUrl)}</a>`
          : esc(rawUrl);
        i += rawUrl.length;
        continue;
      }
    }

    // ── Hard line break (two spaces or backslash before newline) ──────────────
    if (ch === '\n') {
      // Check what was last emitted: trailing '  ' = hard break
      if (out.endsWith('  ') || out.endsWith('\\ ')) out = out.replace(/[ \\]+$/, '') + '<br>';
      else out += '\n';

      i++;
      continue;
    }

    // ── Regular character ─────────────────────────────────────────────────────
    out += esc(ch);
    i++;
  }

  return out;
}

// ─── Block Parser ─────────────────────────────────────────────────────────────

const RE_ATX_HEADING = /^(#{1,6})(?:\s+|$)(.*?)(?:\s+#+\s*)?$/;
const RE_SETEXT_H1 = /^=+\s*$/;
const RE_SETEXT_H2 = /^-{2,}\s*$/;
const RE_THEMATIC_BREAK = /^(?:(?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/;
const RE_FENCED_OPEN = /^(`{3,}|~{3,})[ \t]*(\S*)/;
const RE_BLOCKQUOTE = /^> ?(.*)/;
const RE_OL_ITEM = /^( *)(\d{1,9})([.)]) +(.*)/;
const RE_UL_ITEM = /^( *)([-*+]) +(.*)/;
const RE_TASK = /^\[( |x|X)\] +(.*)/s;
const RE_LINK_DEF = /^\[([^\]]*)\]: *<?(\S+?)>?(?: +(?:"([^"]*)"| '([^']*)'|\(([^)]*)\)))? *$/;
const RE_TABLE_SEP = /^\|?(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*:?-+:?[ \t]*\|?$/;
const RE_HTML_BLOCK =
  /^<(?:address|article|aside|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|section|source|table|tbody|td|template|tfoot|th|thead|title|tr|track|ul)(?:[ \t>/]|$)/i;

/**
 * Parse a list block starting at `lines[startI]`.
 * Returns `{ items, tight, nextI }`.
 * Each item: `{ body: string[], task: null | boolean, subBlocks: null }`.
 */
function parseList(lines, startI) {
  const firstLine = lines[startI];
  const ulM = firstLine.match(RE_UL_ITEM);
  const olM = firstLine.match(RE_OL_ITEM);
  if (!ulM && !olM) return null;

  const isOrdered = !!olM;
  const markerIndent = isOrdered ? olM[1].length : ulM[1].length;
  const markerWidth = isOrdered
    ? olM[1].length + olM[2].length + 1 + 1 // indent + digits + punct + space
    : ulM[1].length + 1 + 1; // indent + bullet + space
  const startNum = isOrdered ? parseInt(olM[2], 10) : 1;
  // The content of list items is indented by markerWidth chars
  const contIndent = markerWidth;

  const items = [];
  let hasBlank = false;
  let i = startI;

  while (i < lines.length) {
    const line = lines[i];
    const uM = line.match(RE_UL_ITEM);
    const oM = line.match(RE_OL_ITEM);

    const isUlI = !isOrdered && uM && uM[1].length === markerIndent;
    const isOlI = isOrdered && oM && oM[1].length === markerIndent;
    if (!isUlI && !isOlI) break;

    const firstContent = isOrdered ? oM[4] : uM[3];
    const body = [firstContent];
    i++;
    // Collect continuation lines for this item
    while (i < lines.length) {
      const cLine = lines[i];

      if (cLine.trim() === '') {
        // A blank line is OK if the next non-blank continues the item
        if (i + 1 < lines.length) {
          const nextNonBlank = lines[i + 1];
          const indent = nextNonBlank.match(/^ */)[0].length;
          const nextUl = nextNonBlank.match(RE_UL_ITEM);
          const nextOl = nextNonBlank.match(RE_OL_ITEM);
          // Same-level item starts: end current item, mark list as loose
          if ((nextUl && nextUl[1].length === markerIndent) || (nextOl && nextOl[1].length === markerIndent)) {
            hasBlank = true;
            body.push('');
            i++;
            break;
          }
          // Continuation if indented sufficiently
          if (indent >= contIndent) {
            hasBlank = true;
            body.push('');
            i++;
            continue;
          }
        }
        // Blank line at end of list (nothing follows, or the next
        // block isn't part of this item): just ends the list, does
        // not make it loose.
        break;
      }

      const indent = cLine.match(/^ */)[0].length;
      if (indent >= contIndent) {
        body.push(cLine.slice(contIndent));
        i++;
        continue;
      }
      break;
    }

    // Parse task list marker
    const taskM = body[0].match(RE_TASK);
    let task = null;
    if (!isOrdered && taskM) {
      task = taskM[1].toLowerCase() === 'x';
      body[0] = taskM[2];
    }

    // Remove trailing blank lines from item body
    while (body.length > 0 && body[body.length - 1].trim() === '') body.pop();

    items.push({ body, task });
  }

  return { items, tight: !hasBlank, isOrdered, startNum, nextI: i };
}

/**
 * Main block parser.
 * Returns `{ blocks, refs }`.
 */
function parseBlocks(src) {
  // Normalize: convert \r\n and \r to \n, expand tabs (simplified: 4-space)
  src = src.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = src.split('\n');
  const blocks = [];
  const refs = {};
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const line = raw.trimEnd();

    // ── Blank line ─────────────────────────────────────────────────────────────
    if (line.trim() === '') {
      i++;
      continue;
    }

    // ── ATX heading ────────────────────────────────────────────────────────────
    const atxM = line.match(RE_ATX_HEADING);
    if (atxM && !line.startsWith('    ')) {
      const text = atxM[2].replace(/\s+#+\s*$/, '').trim();
      blocks.push({ type: 'heading', level: atxM[1].length, text });
      i++;
      continue;
    }

    // ── Thematic break ──────────────────────────────────────────────────────────
    if (RE_THEMATIC_BREAK.test(line.trim()) && !line.startsWith('    ')) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // ── Fenced code block ───────────────────────────────────────────────────────
    const fenceM = line.match(RE_FENCED_OPEN);
    if (fenceM) {
      const fence = fenceM[1];
      const lang = fenceM[2].split(/\s/)[0] || '';
      const fenceIndent = line.match(/^ */)[0].length;
      const codeLines = [];
      i++;
      while (i < lines.length) {
        const cl = lines[i];
        const clTrimmed = cl.trimEnd();
        const closingRe = new RegExp('^\\s{0,' + fenceIndent + '}' + fence[0] + '{' + fence.length + ',}\\s*$');
        if (closingRe.test(clTrimmed)) {
          i++;
          break;
        }
        // Strip up to fenceIndent leading spaces
        const stripped = cl.replace(new RegExp('^\\s{0,' + fenceIndent + '}'), '');
        codeLines.push(stripped);
        i++;
      }
      // Remove single trailing newline
      if (codeLines.length > 0 && codeLines[codeLines.length - 1] === '') codeLines.pop();
      blocks.push({ type: 'fenced_code', lang, code: codeLines.join('\n') });
      continue;
    }

    // ── Indented code block (4 spaces) ─────────────────────────────────────────
    if (line.startsWith('    ') && !RE_OL_ITEM.test(line) && !RE_UL_ITEM.test(line)) {
      const codeLines = [];
      while (i < lines.length && (lines[i].startsWith('    ') || lines[i].trim() === '')) {
        if (lines[i].startsWith('    ')) codeLines.push(lines[i].slice(4));
        else if (codeLines.length > 0) codeLines.push('');

        i++;
      }
      while (codeLines.length > 0 && codeLines[codeLines.length - 1] === '') codeLines.pop();
      blocks.push({ type: 'indented_code', code: codeLines.join('\n') });
      continue;
    }

    // ── Blockquote ──────────────────────────────────────────────────────────────
    if (RE_BLOCKQUOTE.test(line)) {
      const bqLines = [];
      while (i < lines.length) {
        const bl = lines[i].trimEnd();
        const bM = bl.match(RE_BLOCKQUOTE);
        if (bM) {
          bqLines.push(bM[1]);
          i++;
        } else if (bl === '') {
          i++;
          break;
        } else {
          // Lazy continuation line
          bqLines.push(bl);
          i++;
        }
      }
      blocks.push({ type: 'blockquote', content: bqLines.join('\n') });
      continue;
    }

    // ── List ────────────────────────────────────────────────────────────────────
    if (RE_UL_ITEM.test(line) || RE_OL_ITEM.test(line)) {
      const listResult = parseList(lines, i);
      if (listResult) {
        blocks.push({
          type: 'list',
          ordered: listResult.isOrdered,
          start: listResult.startNum,
          tight: listResult.tight,
          items: listResult.items,
        });
        i = listResult.nextI;
        continue;
      }
    }

    // ── HTML block (pass-through stripped for safety) ───────────────────────────
    if (RE_HTML_BLOCK.test(line.trim())) {
      const htmlLines = [];
      while (i < lines.length && lines[i].trim() !== '') {
        htmlLines.push(lines[i]);
        i++;
      }
      blocks.push({ type: 'html_block', html: htmlLines.join('\n') });
      continue;
    }

    // ── Link reference definition ───────────────────────────────────────────────
    const ldM = line.trim().match(RE_LINK_DEF);
    if (ldM) {
      const label = ldM[1].toLowerCase().replace(/\s+/g, ' ');
      refs[label] = {
        href: ldM[2],
        title: ldM[3] || ldM[4] || ldM[5] || null,
      };
      i++;
      continue;
    }

    // ── Paragraph (may become setext heading or table) ─────────────────────────
    const paraLines = [];
    while (i < lines.length) {
      const pl = lines[i].trimEnd();

      // Interrupted by blank line
      if (pl === '') break;

      // Interrupted by ATX heading
      if (RE_ATX_HEADING.test(pl) && !pl.startsWith('    ') && paraLines.length > 0) break;

      // Interrupted by thematic break (but --- used for setext takes priority below)
      if (RE_THEMATIC_BREAK.test(pl.trim()) && !pl.match(/^-+\s*$/) && paraLines.length > 0) break;

      // Setext heading underline?
      if (paraLines.length > 0 && RE_SETEXT_H1.test(pl) && pl.trim() !== '') {
        i++;
        blocks.push({ type: 'heading', level: 1, text: paraLines.join('\n').trim() });
        paraLines.length = 0;
        break;
      }
      if (paraLines.length > 0 && RE_SETEXT_H2.test(pl) && pl.trim() !== '' && !RE_THEMATIC_BREAK.test(pl.trim())) {
        i++;
        blocks.push({ type: 'heading', level: 2, text: paraLines.join('\n').trim() });
        paraLines.length = 0;
        break;
      }

      // Interrupted by fenced code
      if (RE_FENCED_OPEN.test(pl) && paraLines.length > 0) break;

      // Interrupted by blockquote
      if (RE_BLOCKQUOTE.test(pl) && paraLines.length > 0) break;

      // Interrupted by list
      if ((RE_UL_ITEM.test(pl) || RE_OL_ITEM.test(pl)) && paraLines.length > 0) break;

      paraLines.push(lines[i]);
      i++;
    }

    if (paraLines.length === 0) continue;

    // Table detection (GFM extension): line 1 = header, line 2 = separator
    if (paraLines.length >= 2 && RE_TABLE_SEP.test(paraLines[1].trim())) {
      const sepRow = paraLines[1]
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|');
      const aligns = sepRow.map(cell => {
        const c = cell.trim();
        const left = c.startsWith(':'),
          right = c.endsWith(':');
        if (left && right) return 'center';
        if (left) return 'left';
        if (right) return 'right';
        return null;
      });

      const header = paraLines[0]
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map(c => c.trim());
      const rows = [];
      for (let r = 2; r < paraLines.length; r++)
        rows.push(
          paraLines[r]
            .trim()
            .replace(/^\||\|$/g, '')
            .split('|')
            .map(c => c.trim())
        );

      // Consume additional table rows
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
        const tl = lines[i].trim();
        if (RE_TABLE_SEP.test(tl)) {
          i++;
          continue;
        } // extra separator
        rows.push(
          tl
            .replace(/^\||\|$/g, '')
            .split('|')
            .map(c => c.trim())
        );
        i++;
      }

      blocks.push({ type: 'table', aligns, header, rows });
      continue;
    }

    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return { blocks, refs };
}

// ─── Block Renderer ───────────────────────────────────────────────────────────

function renderBlocks(blocks, refs) {
  return blocks.map(b => renderBlock(b, refs)).join('');
}

function renderBlock(block, refs) {
  switch (block.type) {
    case 'heading': {
      const level = block.level;
      const id = block.text
        .toLowerCase()
        .replace(/[^\w\s-]/g, '')
        .replace(/\s+/g, '-')
        .replace(/^-+|-+$/g, '');
      return `<h${level} id="${esc(id)}">${parseInline(block.text, refs)}</h${level}>\n`;
    }

    case 'hr':
      return '<hr>\n';

    case 'fenced_code': {
      const lang = block.lang ? block.lang.toLowerCase() : '';
      const highlighted = block.lang ? highlight(block.code, lang) : esc(block.code);
      const langClass = lang ? ` class="hljs language-${esc(lang)}"` : ' class="hljs"';
      return `<pre class="hljs"><code${langClass}>${highlighted}</code></pre>\n`;
    }

    case 'indented_code':
      return `<pre class="hljs"><code class="hljs">${esc(block.code)}</code></pre>\n`;

    case 'blockquote': {
      const inner = render(block.content);
      return `<blockquote>\n${inner}</blockquote>\n`;
    }

    case 'list': {
      const tag = block.ordered ? 'ol' : 'ul';
      const startAttr = block.ordered && block.start !== 1 ? ` start="${block.start}"` : '';
      const itemsHtml = block.items.map(item => renderListItem(item, block.tight, refs)).join('');
      return `<${tag}${startAttr}>\n${itemsHtml}</${tag}>\n`;
    }

    case 'table': {
      const { aligns, header, rows } = block;
      const thRow = header
        .map((cell, ci) => {
          const align = aligns[ci];
          const alignAttr = align ? ` align="${align}"` : '';
          return `<th${alignAttr}>${parseInline(cell, refs)}</th>`;
        })
        .join('');
      const bodyRows = rows
        .map(
          row =>
            '<tr>' +
            row
              .map((cell, ci) => {
                const align = aligns[ci];
                const alignAttr = align ? ` align="${align}"` : '';
                return `<td${alignAttr}>${parseInline(cell, refs)}</td>`;
              })
              .join('') +
            '</tr>'
        )
        .join('\n');
      return `<table>\n<thead>\n<tr>${thRow}</tr>\n</thead>\n${bodyRows ? `<tbody>\n${bodyRows}\n</tbody>\n` : ''}</table>\n`;
    }

    case 'html_block':
      // We sanitize by NOT rendering raw HTML at block level — render content as escaped text
      // For safety: drop the block entirely. Users can always use fenced code to show HTML.
      return '';

    case 'paragraph': {
      // Check for GFM alerts (> [!NOTE], etc.)
      const alertM = block.text.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\n?([\s\S]*)/i);
      if (alertM) {
        const kind = alertM[1].toLowerCase();
        const title = alertM[1][0].toUpperCase() + alertM[1].slice(1).toLowerCase();
        const content = alertM[2].trim();
        return `<div class="markdown-alert markdown-alert-${kind}"><p class="markdown-alert-title">${title}</p>\n<p>${parseInline(content, refs)}</p></div>\n`;
      }
      // Normal paragraph — preserve newlines as hard line breaks
      const text = block.text;
      return `<p>${parseInline(text, refs).replace(/\n/g, '<br>')}</p>\n`;
    }

    default:
      return '';
  }
}

function renderListItem(item, tight, refs) {
  const { body, task } = item;

  const taskCheckbox =
    task !== null ? `<input type="checkbox" class="task-list-item-checkbox" ${task ? 'checked ' : ''}disabled>` : '';

  const liClass = task !== null ? ' class="task-list-item"' : '';

  // Parse the item body as blocks or inline
  const bodyText = body.join('\n');
  let contentHtml;
  if (tight && !bodyText.includes('\n\n')) {
    // Tight item: render inline
    const lines = body;
    const firstLine = lines[0];
    const rest = lines.slice(1).join('\n');
    const inner = parseInline(firstLine, refs) + (rest ? '\n' + render(rest) : '');
    contentHtml = inner;
  } else {
    // Loose item: render as blocks
    contentHtml = render(bodyText);
  }

  return `<li${liClass}>${taskCheckbox}${contentHtml}</li>\n`;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Render a GFM markdown string to an HTML string.
 * Output is safe by design: no raw HTML pass-through, URLs sanitized.
 *
 * @param {string} src
 * @returns {string} HTML
 */
export function render(src) {
  if (!src || typeof src !== 'string') return '';
  const cached = getCachedRender(src);
  if (cached !== null) return cached;

  const { blocks, refs } = parseBlocks(src);
  const html = renderBlocks(blocks, refs);
  setCachedRender(src, html);
  return html;
}
