/**
 * Build a tester-facing PDF from its markdown source.
 *
 * A generator rather than a one-off export: the quickstart will change as
 * known gaps get fixed, and a PDF that silently drifts from the markdown is
 * worse than no PDF - testers would be following stale instructions.
 *
 * Renders via headless Chrome, which is already on this machine, so no new
 * dependency is introduced for a document build.
 *
 * Usage:  node scripts/build-quickstart-pdf.js [TESTER_QUICKSTART|SOLO_TEST_GUIDE]
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
// Which document to build. Defaults to the tester quickstart.
const DOC = process.argv[2] || 'TESTER_QUICKSTART';
const SRC = path.join(ROOT, DOC + '.md');
const OUT = path.join(ROOT, DOC + '.pdf');

const TITLES = {
  TESTER_QUICKSTART: ['ProofMeet &mdash; Tester Quickstart', 'From sign-up to a downloadable court card in about 20 minutes.'],
  SOLO_TEST_GUIDE:   ['ProofMeet &mdash; Solo Test Guide', 'Create a meeting, attend it, and get a court card &mdash; on your own.'],
};
const [DOC_TITLE, DOC_SUB] = TITLES[DOC] || ['ProofMeet', ''];

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

function findChrome() {
  for (const p of CHROME_CANDIDATES) if (fs.existsSync(p)) return p;
  throw new Error('No Chrome or Edge found. Checked:\n  ' + CHROME_CANDIDATES.join('\n  '));
}

const esc = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The source is plain text with `---` rules and ALL-CAPS headings rather
 * than markdown syntax, so parse it on those conventions instead of pulling
 * in a markdown library.
 */
function toHtml(src) {
  const lines = src.split(/\r?\n/);
  const out = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  // Drop the leading title block; it is rendered as the cover header instead.
  let i = 0;
  while (i < lines.length && !/^-{3,}$/.test(lines[i])) i++;
  i++;

  for (; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^-{3,}$/.test(trimmed)) {
      closeList();
      out.push('<hr/>');
      continue;
    }
    if (trimmed === '') {
      closeList();
      continue;
    }

    // ALL-CAPS line (allowing punctuation) is a section heading.
    if (/^[A-Z0-9][A-Z0-9 ()\-'"/,.:&]*$/.test(trimmed) && trimmed.length > 3 && !/^STEP/.test(trimmed)) {
      closeList();
      out.push(`<h2>${esc(trimmed)}</h2>`);
      continue;
    }
    if (/^STEP \d+/.test(trimmed)) {
      closeList();
      out.push(`<h2 class="step">${esc(trimmed)}</h2>`);
      continue;
    }

    // Bulleted or dashed list item.
    const bullet = /^[-*]\s+(.*)$/.exec(trimmed);
    if (bullet) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${esc(bullet[1])}</li>`);
      continue;
    }

    // Indented block (URLs, examples) rendered monospace.
    if (/^\s{2,}/.test(line) && !inList) {
      out.push(`<pre>${esc(line.replace(/^\s{2}/, ''))}</pre>`);
      continue;
    }

    closeList();
    out.push(`<p>${esc(trimmed)}</p>`);
  }
  closeList();

  // Merge adjacent <pre> blocks so multi-line examples read as one block.
  return out
    .join('\n')
    .replace(/<\/pre>\s*<pre>/g, '\n');
}

const md = fs.readFileSync(SRC, 'utf8');
const body = toHtml(md);

const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${DOC_TITLE.replace(/&mdash;/g, '-')}</title>
<style>
  @page { size: A4; margin: 18mm 16mm; }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 10.5pt; line-height: 1.55; color: #1a1a1a; margin: 0;
  }
  .cover { border-bottom: 3px solid #1565c0; padding-bottom: 10px; margin-bottom: 18px; }
  .cover h1 { font-size: 22pt; margin: 0 0 4px; color: #1565c0; letter-spacing: -0.3px; }
  .cover .sub { font-size: 10pt; color: #555; margin: 0; }
  .cover .site { font-size: 10pt; margin: 8px 0 0; }
  .cover .site a { color: #1565c0; text-decoration: none; font-weight: 600; }
  h2 {
    font-size: 11.5pt; text-transform: uppercase; letter-spacing: 0.6px;
    color: #1565c0; margin: 20px 0 6px; page-break-after: avoid;
  }
  h2.step {
    background: #1565c0; color: #fff; padding: 5px 10px;
    border-radius: 3px; letter-spacing: 0.4px;
  }
  p { margin: 0 0 8px; }
  ul { margin: 4px 0 10px; padding-left: 20px; }
  li { margin-bottom: 3px; }
  pre {
    font-family: "Cascadia Mono", Consolas, "Courier New", monospace;
    font-size: 9pt; background: #f4f6f8; border-left: 3px solid #90a4ae;
    padding: 7px 10px; margin: 6px 0 10px; white-space: pre-wrap;
    word-break: break-all; border-radius: 2px;
  }
  hr { border: 0; border-top: 1px solid #e0e0e0; margin: 16px 0; }
  h2 + p, h2 + ul { page-break-before: avoid; }
</style></head>
<body>
  <div class="cover">
    <h1>${DOC_TITLE}</h1>
    <p class="sub">${DOC_SUB}</p>
    <p class="site"><a href="https://proof-meet-frontend.vercel.app">proof-meet-frontend.vercel.app</a></p>
  </div>
  ${body}
</body></html>`;

const tmpHtml = path.join(os.tmpdir(), `proofmeet-${DOC}-${Date.now()}.html`);
fs.writeFileSync(tmpHtml, html, 'utf8');

const chrome = findChrome();
console.log('Rendering with:', chrome);

execFileSync(
  chrome,
  [
    '--headless',
    '--disable-gpu',
    '--no-sandbox',
    '--no-pdf-header-footer',
    `--print-to-pdf=${OUT}`,
    'file:///' + tmpHtml.replace(/\\/g, '/'),
  ],
  { stdio: 'pipe', timeout: 120000 }
);

fs.unlinkSync(tmpHtml);

const kb = Math.round(fs.statSync(OUT).size / 1024);
console.log(`✅ ${OUT}  (${kb} KB)`);
