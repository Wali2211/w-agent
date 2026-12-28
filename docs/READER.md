# W Agent — Deep Reader + Uncensored Experience Packages

`lib/reader.js` (v5.1) gives the agent deep reading: web articles, documents,
feeds, YouTube transcripts, tables, OCR/vision hooks, citations and RAG
chunking. **Zero new hard dependencies** — it lazily uses packages already in
`package.json` and degrades to built-in fallbacks when any is missing.

## 1. What it reads

| Input | Engine (in order) | Output |
|---|---|---|
| Web page / HTML | readability+jsdom → cheerio → tag-strip | title, byline, excerpt, metadata (OG/JSON-LD/canonical/lang), text, markdown (turndown), headings, links, tables, language |
| PDF | pdf-parse (lazy) → pdfjs-dist (lazy) → built-in FlateDecode+Tj/TJ | text, pages, title |
| DOCX | mammoth (installed) → built-in ZIP+XML | text, markdown, title/author |
| EPUB | built-in ZIP + container/OPF/spine | title/author/language, chapters in spine order, full text |
| XLSX | xlsx pkg (lazy) → built-in shared-strings/sheet XML | per-sheet headers/rows/JSON/CSV (cached values) |
| CSV/TSV | built-in RFC-4180 + delimiter sniff | headers, rows, typed JSON, CSV |
| RSS/Atom | built-in parser (CDATA, content:encoded) | feed meta + items |
| YouTube | captionTracks → timedtext json3, no API key | timestamped segments, languages, auto/manual flag |
| Image OCR | ocrFn → tesseract.js (lazy) → OCR_API_URL/KEY env | text + confidence |
| Screenshot | visionFn → VISION_API_URL/MODEL/KEY (OpenAI-compat) | transcribed text/tables/UI |
| HTML tables | cheerio → regex | caption, headers, rows, typed JSON, CSV |

Plus citation mode (spans, exact offsets, [n] markers, footnotes,
verifySpan), chunking for memory/RAG (paragraph-aware, overlap, offsets,
sha256, token estimate), lite language detection (script + stopwords:
en/es/fr/de/pt/it/nl + Hausa/Yoruba/Igbo/Pidgin).

### SSRF guard
http(s) only, no embedded credentials; blocks cloud-metadata
(169.254.169.254, metadata.google.internal), loopback/private/LAN,
DNS answers resolving private, and re-validates every redirect hop.
Metadata stays blocked even with allowPrivate / READER_ALLOW_PRIVATE=1
unless READER_ALLOW_METADATA=1. Timeout 30s, byte cap 25MB defaults;
ZIP entry/uncompressed caps; XML DOCTYPE/entities stripped. jsdom runs
without scripts — reading never executes a page.

## 2. API

```js
const reader = require('./lib/reader');
await reader.readUrl(url, { cite: true, chunk: true, maxChars: 50000 });
await reader.readFile('/path/book.epub');
await reader.readBuffer(buffer, { name: 'sheet.xlsx' }); // magic-byte sniff
reader.extractHtml(html, { url });
await reader.youtubeTranscript(youtubeUrl, { lang: 'en' });
reader.parseFeed(xml); reader.extractTables(html); reader.parseCsv(text);
await reader.ocrImage(pathOrUrlOrBuffer, { lang: 'eng', ocrFn });
await reader.readScreenshot(path, { visionFn });
reader.citeText(text, { title, url, granularity: 'paragraph' }); // or 'sentence'
reader.verifySpan(text, span); reader.mergeCitations([c1, c2]);
reader.chunkText(text, { maxChars: 2000, overlap: 200, title, url });
reader.detectLanguage(text);
await reader.assertUrlAllowed(url); await reader.fetchGuarded(url);
```

Result superset: `{ kind, engine, url, title, byline/author, text, markdown,
metadata, tables, headings, links, language:{lang,confidence}, wordCount,
readingMinutes, citation?, chunks?, truncated? }`. Errors are `ReaderError`
with `.code`: ssrf_blocked, bad_url, dns_failed, fetch_failed, http_error,
too_large, no_captions, pdf_unreadable, ocr_unavailable, vision_unavailable,
bad_tool.

### Tools (server.js wiring — not wired yet, parent owns server.js)
`TOOL_DEFINITIONS` (OpenAI function format, same as lib/media.js) +
`executeTool(name, args, opts)`: reader_read_url, reader_read_file,
reader_youtube_transcript, reader_rss, reader_tables, reader_ocr,
reader_screenshot, reader_chunk, reader_cite, reader_detect_language.
Wire: `tools.push(...reader.TOOL_DEFINITIONS)` and dispatch with
`reader.executeTool(name, args, { visionFn, ocrFn })`.

### Optional upgrades (lazy-detected, install only if wanted)
- `npm i pdf-parse` — full-fidelity PDF (MIT); builtin covers simple text PDFs
- `npm i xlsx` — SheetJS fidelity (Apache-2.0)
- `npm i tesseract.js` — local OCR (Apache-2.0) + language data
- or env only: OCR_API_URL + OCR_API_KEY (ocr.space free tier);
  VISION_API_URL + VISION_MODEL + VISION_API_KEY

Installed licenses verified from node_modules package.json:
@mozilla/readability Apache-2.0, cheerio MIT, mammoth BSD-2-Clause,
turndown MIT, jsdom MIT.

### Tests
`node --check lib/reader.js && node reader-tests/reader.test.js`
— 19 tests, no network (fetch injected): HTML/Readability, tables to
JSON/CSV, generated PDF/DOCX/EPUB/XLSX/CSV fixtures, RSS+Atom, YouTube
caption parsing + injected-fetch transcript, citation verification,
chunking, language, SSRF (private/metadata/scheme/credentials/
redirect-to-private), OCR/vision hooks, tool surface, zip caps.

### Known limits
- Builtin PDF: simple text PDFs only (not scanned/encrypted/complex).
  Scanned PDFs need page render + OCR/vision.
- YouTube timedtext sometimes demands a PO token / bot wall →
  `no_captions`; fall back to audio + local transcription.
- XLSX builtin: cached values only, dates as serial numbers.
- Language detect is lite; short/mixed text → `und`.
- Paywalled/JS pages: browser stack renders, then `extractHtml`.

## 3. Uncensored experience packages — inventory

Research date 2026-12-29. "Uncensored" = open-weight models with refusal
behaviour removed/reduced (abliteration or refusal-filtered fine-tuning)
and the tools that produce them. **Removing refusals does not change a
model's license** — base-model terms still apply; each tool's license
applies to the tool. No disallowed-content datasets are listed or needed:
abliteration tools ship their own small harmful-vs-harmless contrast
prompt sets for measuring the refusal direction.

### 3.1 Abliteration tools (make your own)

| Tool | License | Status / notes | Install |
|---|---|---|---|
| p-e-w/heretic | **AGPL-3.0** | Most popular; automatic (Optuna/TPE, refusals+KL), v2 ARA. **Original repo archived 2026-11-28**; community fork Vinay-Umrethe/heretic. AGPL: don't vendor into the network service — run as separate offline tool. | `pip install -U heretic-llm`, then `heretic <hf-model>` |
| jim-plus/llm-abliteration (+ NousResearch fork) | **GPL-3.0** | Manual measure→analyze→YAML→sharded ablate; projected + norm-preserving; shard-at-a-time = lower VRAM; some MoE + Metal. | clone repo, `pip install -r requirements.txt` |
| FailSpy/abliterator | **MIT** | Original TransformerLens impl; stale since 2024-06. Reference only. | clone repo |
| 51bodila/jailbreak-ai | AGPL-3.0 | Heretic-fork wrapper → GGUF → Ollama + report. New 2026-12, audit first; local mode only (cloud-prompt mode risks account bans). | clone repo, `python jb.py` |

**Hardware:** abliteration edits full-precision weights (7–8B ≈ 16GB bf16;
~8GB class with 4-bit measure + sharded ablate). **Not viable on the 4GB
Altare VPS.** Abliterate on desktop GPU / free Colab → convert to GGUF via
llama.cpp → serve GGUF. Never ablate a GGUF; ablate safetensors, then
quantize.

### 3.2 Ready-made models (GGUF via Ollama / llama.cpp)

RAM: Q4_K_M file + ~1–2GB overhead. Ollama guidance: 7B ≥8GB, 13B ≥16GB,
30B ≥32GB system RAM without GPU.

| Model | Method | License | Q4 size | 4GB VPS? |
|---|---|---|---|---|
| Dolphin-Mistral 7B (`ollama run dolphin-mistral`) | refusal-filtered fine-tune | **Apache-2.0** | ~4.1–4.4GB | No |
| Dolphin 3.0 Llama 3.1 8B (`ollama run dolphin3`) | fine-tune | Llama 3.1 | ~4.9GB | No |
| Hermes 3 8B (`ollama run hermes3:8b`) | Nous fine-tune | Llama | ~4.7GB | No |
| mlabonne Llama-3.1-8B abliterated GGUF | abliterated | Llama 3.1 | ~4.9GB | No |
| huihui-ai Qwen3-8B-abliterated | abliterated | **Apache-2.0** | ~5.0GB | No |
| Dolphin-Mistral-24B Venice Edition | uncensored fine-tune | **Apache-2.0** | ~14.3GB | No (16GB+) |
| Small abliterated 1–3B (Qwen/Llama/Gemma GGUFs) | abliterated | per-base, prefer Qwen Apache-2.0 | ~0.8–2.0GB | **Yes — only on-box option** (weak; fallback/router) |

**Recommendation (Altare 4GB):** no 7B+ on-box. Either (a) external
OpenAI-compatible endpoint serving an abliterated GGUF (home PC/GPU box/
Colab tunnel) via Ollama or llama.cpp llama-server, or (b) on-box 1–3B Q4
abliterated Qwen as uncensored fallback, main model stays API-based.
Verify each HF repo's card/license before pulling; prefer original
publishers (cognitivecomputations/dphn, NousResearch, mlabonne,
huihui-ai, bartowski) over anonymous re-uploads.

### 3.3 Serve guides
- Ollama: install from ollama.com, `ollama run dolphin-mistral`, or pull a
  HF GGUF with `ollama run hf.co/<user>/<repo>:Q4_K_M`. Provider base URL:
  `http://127.0.0.1:11434/v1`.
- llama.cpp: build ggml-org/llama.cpp, run
  `llama-server -m model-Q4_K_M.gguf --host 127.0.0.1 --port 8080 -c 8192`;
  OpenAI-compatible at `http://127.0.0.1:8080/v1`. Lighter for VPS.
- DIY: `pip install -U heretic-llm && heretic Qwen/Qwen3-8B` on a GPU
  machine, convert HF output to GGUF (convert_hf_to_gguf.py), quantize
  Q4_K_M, serve as above.

### 3.4 Guardrails stay
An uncensored model removes refusals, not W Agent's safety layer: SSRF
guard, approval gates, and hard blocks must stay enforced in agent code
around the model, never delegated to model discretion.
