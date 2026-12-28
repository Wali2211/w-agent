'use strict';
/* Run: node reader-tests/reader.test.js  (no network: fetch is injected) */
const assert = require('assert');
const zlib = require('zlib');
const R = require('../lib/reader');

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('ok  ', name); }
  catch (e) { fail++; console.log('FAIL', name, '-', e.message); }
}
/* tiny stored-ZIP writer for DOCX/EPUB/XLSX fixtures */
const CRC_TABLE = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function makeZip(files, deflate = false) {
  const locals = [], centrals = []; let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const comp = deflate ? zlib.deflateRawSync(data) : data;
    const method = deflate ? 8 : 0;
    const nameBuf = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc32(data), 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc32(data), 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
function makePdf(lines) {
  const content = 'BT /F1 12 Tf 72 720 Td ' + lines.map((l) => `(${l.replace(/[()\\]/g, '\\$&')}) Tj 0 -16 Td`).join(' ') + ' ET';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Title (Fixture PDF) >>',
  ];
  let pdf = '%PDF-1.4\n'; const offsets = [];
  objs.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, 'latin1');
}
const ARTICLE = `<!DOCTYPE html><html lang="en"><head><title>Deep Reading Wins</title>
<meta name="author" content="Wali"><meta property="og:site_name" content="W Blog">
<link rel="canonical" href="/posts/deep"></head><body>
<nav>Home About Login</nav><article><h1>Deep Reading Wins</h1>
<p>${'The agent reads the whole web carefully and cites every claim it makes from the source. '.repeat(6)}</p>
<p>Second paragraph with a <a href="/more">useful link</a> and enough words to pass readability thresholds for extraction testing purposes here today.</p>
<table><caption>Prices</caption><tr><th>Item</th><th>Price</th></tr>
<tr><td>Book</td><td>12.5</td></tr><tr><td>Pen, blue</td><td>2</td></tr></table>
</article><footer>copyright</footer></body></html>`;

(async () => {
  await t('html readability extraction + metadata + links', () => {
    const r = R.extractHtml(ARTICLE, { url: 'https://example.com/posts/deep' });
    assert.match(r.text, /agent reads the whole web/);
    assert.strictEqual(r.title, 'Deep Reading Wins');
    assert.ok(r.markdown && r.markdown.length > 50);
    assert.ok(r.links.some((l) => l.href === 'https://example.com/more'));
    assert.strictEqual(r.language.lang, 'en');
    assert.ok(['readability', 'cheerio', 'strip'].includes(r.engine), r.engine);
    console.log('     engine:', r.engine);
  });
  await t('table extraction to JSON/CSV', () => {
    const tables = R.extractTables(ARTICLE);
    assert.strictEqual(tables.length, 1);
    assert.deepStrictEqual(tables[0].headers, ['Item', 'Price']);
    assert.strictEqual(tables[0].json[0].Price, 12.5);
    assert.match(tables[0].csv, /"Pen, blue",2/);
  });
  await t('pdf fixture (builtin or pdf-parse)', async () => {
    const r = await R.extractPdf(makePdf(['Hello deep reader', 'Second line here']));
    assert.match(r.text, /Hello deep reader/);
    assert.match(r.text, /Second line/);
    console.log('     engine:', r.engine, 'pages:', r.pages);
  });
  await t('docx fixture', async () => {
    const zip = makeZip({
      'word/document.xml': '<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Docx paragraph one.</w:t></w:r></w:p><w:p><w:r><w:t>Para two &amp; more.</w:t></w:r></w:p></w:body></w:document>',
      'docProps/core.xml': '<cp:coreProperties xmlns:dc="x"><dc:title>My Doc</dc:title><dc:creator>Wali</dc:creator></cp:coreProperties>',
    }, true);
    const r = await R.readBuffer(zip, { name: 'a.docx' });
    assert.strictEqual(r.kind, 'docx'); assert.match(r.text, /paragraph one/); assert.match(r.text, /Para two & more/);
  });
  await t('epub fixture (spine order + metadata)', async () => {
    const zip = makeZip({
      'mimetype': 'application/epub+zip',
      'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
      'OEBPS/content.opf': '<package><metadata><dc:title>Test Book</dc:title><dc:creator>Author A</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="c1" href="ch1.xhtml"/><item id="c2" href="ch2.xhtml"/></manifest><spine><itemref idref="c2"/><itemref idref="c1"/></spine></package>',
      'OEBPS/ch1.xhtml': '<html><body><h1>Chapter One</h1><p>First chapter body.</p></body></html>',
      'OEBPS/ch2.xhtml': '<html><body><h1>Chapter Two</h1><p>Second chapter body.</p></body></html>',
    });
    const r = await R.readBuffer(zip, { name: 'b.epub' });
    assert.strictEqual(r.kind, 'epub'); assert.strictEqual(r.title, 'Test Book');
    assert.strictEqual(r.chapters[0].title, 'Chapter Two'); // spine order respected
  });
  await t('xlsx fixture (shared strings + numbers)', async () => {
    const zip = makeZip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="Sales" sheetId="1"/></sheets></workbook>',
      'xl/sharedStrings.xml': '<sst><si><t>City</t></si><si><t>Total</t></si><si><t>Lagos</t></si></sst>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row><c r="A2" t="s"><v>2</v></c><c r="B2"><v>42</v></c></row></sheetData></worksheet>',
    });
    const r = await R.readBuffer(zip, { name: 's.xlsx' });
    assert.strictEqual(r.kind, 'xlsx'); assert.strictEqual(r.sheets[0].name, 'Sales');
    assert.strictEqual(r.sheets[0].json[0].City, 'Lagos'); assert.strictEqual(r.sheets[0].json[0].Total, 42);
  });
  await t('csv quoted + delimiter sniff', () => {
    const r = R.parseCsv('name;note\n"Wali";"a;b"\nAda;plain');
    assert.strictEqual(r.delimiter, ';'); assert.strictEqual(r.json[0].note, 'a;b');
  });
  await t('rss + atom parse', () => {
    const rss = R.parseFeed(`<?xml version="1.0"?><rss version="2.0"><channel><title>Feed T</title><link>https://x.example</link>
      <item><title>Post 1</title><link>https://x.example/1</link><pubDate>Mon, 01 Dec 2026 00:00:00 GMT</pubDate>
      <description><![CDATA[<p>Hello <b>world</b></p>]]></description><category>tech</category></item></channel></rss>`);
    assert.strictEqual(rss.title, 'Feed T'); assert.strictEqual(rss.items[0].summary, 'Hello world');
    assert.deepStrictEqual(rss.items[0].categories, ['tech']);
    const atom = R.parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom T</title><link rel="alternate" href="https://a.example"/>
      <entry><title>E1</title><link href="https://a.example/1"/><updated>2026-12-01T00:00:00Z</updated><summary>Sum</summary></entry></feed>`);
    assert.strictEqual(atom.kind, 'atom'); assert.strictEqual(atom.items[0].link, 'https://a.example/1');
  });
  await t('youtube id + caption parsers', () => {
    assert.strictEqual(R.youtubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=3'), 'dQw4w9WgXcQ');
    assert.strictEqual(R.youtubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    const segs = R.parseCaptionJson3({ events: [{ tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'Hello ' }, { utf8: 'world' }] }] });
    assert.strictEqual(segs[0].text, 'Hello world'); assert.strictEqual(segs[0].startSec, 1);
    const xmlSegs = R.parseCaptionXml('<transcript><text start="2.5" dur="1">Hi &amp;amp; bye</text></transcript>');
    assert.strictEqual(xmlSegs[0].text, 'Hi & bye');
  });
  await t('youtube transcript via injected fetch', async () => {
    const page = `<html><head><title>Vid Title - YouTube</title></head><body><script>var ytInitialPlayerResponse={"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=x&lang=en","languageCode":"en","kind":"asr","name":{"simpleText":"English (auto)"}}]}}};</script></body></html>`;
    const fetchFn = async (url) => url.includes('timedtext')
      ? new Response(JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'spoken words here' }] }] }), { headers: { 'content-type': 'application/json' } })
      : new Response(page, { headers: { 'content-type': 'text/html' } });
    const r = await R.youtubeTranscript('https://www.youtube.com/watch?v=dQw4w9WgXcQ', { fetchFn, skipDns: true });
    assert.strictEqual(r.title, 'Vid Title'); assert.match(r.text, /spoken words/); assert.strictEqual(r.autoGenerated, true);
  });
  await t('citation spans verify + footnotes', () => {
    const src = 'First claim here.\n\nSecond claim with evidence.\n\nThird.';
    const c = R.citeText(src, { title: 'Doc', url: 'https://example.com/d' });
    assert.strictEqual(c.spans.length, 3);
    for (const s of c.spans) assert.ok(R.verifySpan(src, s), 'span offset mismatch');
    assert.match(c.footnotes, /\[1\] Doc — https:\/\/example\.com\/d/);
    assert.match(c.citedText, /Second claim with evidence\. \[2\]/);
    const merged = R.mergeCitations([c, R.citeText('Other source text.', { title: 'B' })]);
    assert.strictEqual(merged.spans.length, 4); assert.strictEqual(merged.spans[3].marker, '[4]');
  });
  await t('chunking offsets/overlap/hash', () => {
    const src = Array.from({ length: 20 }, (_, i) => `Paragraph ${i} ` + 'word '.repeat(40)).join('\n\n');
    const chunks = R.chunkText(src, { maxChars: 500, overlap: 50, title: 'T' });
    assert.ok(chunks.length > 3);
    for (const c of chunks) { assert.ok(c.hash.length === 64); assert.ok(c.estTokens > 0); assert.ok(src.slice(c.start, c.end).length > 0); }
  });
  await t('language detect en/es/ar', () => {
    assert.strictEqual(R.detectLanguage('The quick brown fox and the dog are in the house with the people of the town').lang, 'en');
    assert.strictEqual(R.detectLanguage('El perro y el gato están en la casa con la gente del pueblo y de la ciudad').lang, 'es');
    assert.strictEqual(R.detectLanguage('هذا نص عربي طويل للاختبار مع كلمات كثيرة هنا اليوم').lang, 'ar');
  });
  await t('SSRF guard blocks private/metadata/bad schemes', async () => {
    for (const u of ['http://169.254.169.254/latest/meta-data/', 'http://127.0.0.1:8080/', 'http://localhost/admin',
      'http://10.0.0.5/', 'http://192.168.1.1/', 'http://[::1]/', 'http://metadata.google.internal/',
      'file:///etc/passwd', 'gopher://example.com/', 'http://user:pass@example.com/']) {
      await assert.rejects(() => R.assertUrlAllowed(u, { skipDns: true }), (e) => e.code === 'ssrf_blocked', u);
    }
    await R.assertUrlAllowed('https://example.com/page', { skipDns: true }); // public ok
    await R.assertUrlAllowed('http://127.0.0.1:3000/', { skipDns: true, allowPrivate: true }); // opt-in LAN
    await assert.rejects(() => R.assertUrlAllowed('http://169.254.169.254/', { skipDns: true, allowPrivate: true }),
      (e) => e.code === 'ssrf_blocked', 'metadata blocked even with allowPrivate');
  });
  await t('SSRF redirect to private is blocked', async () => {
    const fetchFn = async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:2375/version' } });
    await assert.rejects(() => R.fetchGuarded('https://example.com/redir', { fetchFn, skipDns: true }),
      (e) => e.code === 'ssrf_blocked');
  });
  await t('readUrl dispatch via injected fetch + cite/chunk', async () => {
    const fetchFn = async () => new Response(ARTICLE, { headers: { 'content-type': 'text/html' } });
    const r = await R.readUrl('https://example.com/posts/deep', { fetchFn, skipDns: true, cite: true, chunk: true });
    assert.strictEqual(r.kind, 'html'); assert.ok(r.citation.spans.length >= 1); assert.ok(r.chunks.length >= 1);
  });
  await t('OCR + vision hooks (injected) and unavailable errors', async () => {
    const ocr = await R.ocrImage(Buffer.from([0x89, 0x50]), { ocrFn: async () => ({ text: 'scanned text', confidence: 91 }) });
    assert.strictEqual(ocr.text, 'scanned text');
    const vis = await R.readScreenshot({ base64: Buffer.from('x').toString('base64') }, { visionFn: async ({ prompt }) => 'screen text: ' + prompt.slice(0, 4) });
    assert.match(vis.text, /screen text/);
    const saved = { ...process.env }; delete process.env.OCR_API_URL; delete process.env.VISION_API_URL;
    // tesseract.js not installed in this repo -> ocr_unavailable; if installed later, skip assertion
    try { await R.ocrImage(Buffer.from([1])); } catch (e) { assert.strictEqual(e.code, 'ocr_unavailable'); }
    await assert.rejects(() => R.readScreenshot(Buffer.from([1])), (e) => e.code === 'vision_unavailable');
    Object.assign(process.env, saved);
  });
  await t('tool definitions + executeTool', async () => {
    assert.ok(R.TOOL_DEFINITIONS.every((d) => d.type === 'function' && d.function.name.startsWith('reader_')));
    assert.strictEqual(R.TOOL_DEFINITIONS.length, 10);
    const c = await R.executeTool('reader_chunk', { text: 'hello world '.repeat(50), maxChars: 300 });
    assert.ok(c.chunks.length >= 2);
    await assert.rejects(() => R.executeTool('reader_nope', {}), (e) => e.code === 'bad_tool');
  });
  await t('zip-bomb / entry caps', () => {
    const zip = makeZip({ 'a.txt': 'x'.repeat(1000) });
    assert.throws(() => R.unzip(zip, { maxUncompressedBytes: 100 }), (e) => e.code === 'too_large');
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
