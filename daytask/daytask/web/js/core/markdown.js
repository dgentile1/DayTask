// Small Markdown renderer for Granola's enhanced notes. Pure: text in, HTML out.
// Everything is HTML-escaped first, so nothing in a note can add markup or script.
// Covers what Granola writes: headings, nested bullet and numbered lists, checkboxes,
// bold, italic, inline code, links (http/https only), quotes and rules.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const LIST_RE = /^(\s*)([-*+•]|\d+[.)])\s+(.*)$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE_RE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const indentOf = (ws) => ws.replace(/\t/g, '    ').length;

/** Inline formatting on one line of text. */
export function renderInline(text) {
  const tokens = [];
  const keep = (html) => `\u0000${tokens.push(html) - 1}\u0000`;
  let s = String(text ?? '');
  s = s.replace(/`([^`]+)`/g, (_, code) => keep(`<code>${esc(code)}</code>`));
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi, (_, label, url) =>
    keep(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${renderInline(label)}</a>`));
  s = s.replace(/\bhttps?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/gi, (url) =>
    keep(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`));
  s = esc(s);
  s = s.replace(/^\[ \]\s*/, '<span class="md-box" aria-label="Not done">☐</span> ')
    .replace(/^\[[xX]\]\s*/, '<span class="md-box done" aria-label="Done">☑</span> ');
  s = s.replace(/\*\*(?=\S)(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(?=\S)(.+?)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/(^|[^*\w])\*(?=[^\s*])([^*]*?[^\s*])?\*(?!\*)/g, (m, pre, body) => (body === undefined ? m : `${pre}<em>${body}</em>`))
    .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)(.+?)~~/g, '<del>$1</del>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => tokens[Number(i)]);
}

/** A whole note to HTML. Headings are shifted down one level so a note's # sits under the page's title. */
export function renderMarkdown(md) {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  const stack = []; // open lists: { indent, tag }
  let para = [];

  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(renderInline).join('<br>')}</p>`);
    para = [];
  };
  const closeLists = () => { while (stack.length) out.push(`</li></${stack.pop().tag}>`); };

  for (const line of lines) {
    if (!line.trim()) { flushPara(); continue; }

    const h = line.match(HEADING_RE);
    if (h) {
      flushPara(); closeLists();
      const level = Math.min(6, h[1].length + 1);
      out.push(`<h${level}>${renderInline(h[2])}</h${level}>`);
      continue;
    }
    if (RULE_RE.test(line)) {
      flushPara(); closeLists();
      out.push('<hr>');
      continue;
    }
    const item = line.match(LIST_RE);
    if (item) {
      flushPara();
      const indent = indentOf(item[1]);
      const tag = /\d/.test(item[2]) ? 'ol' : 'ul';
      if (!stack.length || indent > stack.at(-1).indent) {
        out.push(`<${tag}><li>`);
        stack.push({ indent, tag });
      } else {
        while (stack.length > 1 && indent < stack.at(-1).indent) out.push(`</li></${stack.pop().tag}>`);
        if (stack.at(-1).tag === tag) out.push('</li><li>');
        else { // bullets turned into numbers (or back) at this level: a new list
          const top = stack.pop();
          out.push(`</li></${top.tag}><${tag}><li>`);
          stack.push({ indent: top.indent, tag });
        }
      }
      out.push(renderInline(item[3]));
      continue;
    }
    const q = line.match(QUOTE_RE);
    if (q) {
      flushPara(); closeLists();
      out.push(`<blockquote>${renderInline(q[1])}</blockquote>`);
      continue;
    }
    if (stack.length && /^\s+/.test(line)) { out.push(` ${renderInline(line.trim())}`); continue; } // wrapped list item
    closeLists();
    para.push(line.trim());
  }
  flushPara(); closeLists();
  return out.join('');
}
