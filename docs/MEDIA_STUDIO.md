# W Agent — Media Studio

Image generation, image editing, inpainting, upscaling, background removal,
video generation and ffmpeg video editing for W Agent v5.
Code: [`lib/media.js`](../lib/media.js) (zero npm dependencies, Node ≥ 18) ·
Tests: `node --test "media-tests/*.test.js"` (mock providers, no network).

**The honest headline:** there is no truly free, unlimited, uncensored hosted
image/video API. What exists is a stack of (a) free-but-filtered hosted APIs,
(b) free volunteer compute with an honest NSFW flag (AI Horde), (c) paid
uncensored-positioned APIs (Venice, NanoGPT), and (d) open-source engines you
run yourself — the only route that is both free at the margin and free of a
provider's content filter. Media Studio routes across all four with fallback,
so the agent always has *some* working path. Free allowances below are from
`catalog.json` (verified 2026-12-29); re-check before relying on them.

## Policy boundaries (enforced in code, not just here)

- **Never minors, never non-consensual imagery.** Prompts indicating a minor,
  CSAM, or nudify/undress/deepfake-of-a-real-person requests are refused in
  `assertPromptAllowed()` before any provider is contacted.
- **Adult content only where provider terms + law allow.** `adult: true`
  routes *only* to providers that permit it: your own local engines, AI Horde
  (honest `nsfw: true, censor_nsfw: false` flags — workers opt in), Venice
  (`safe_mode: false`), NanoGPT. Filtered free APIs (Pollinations, Cloudflare)
  are **skipped** for adult requests — never smuggled past their filters with
  euphemisms or encoding tricks.
- **Adult editing of a supplied image** requires `consentAttested: true`
  (every person depicted is an adult and consents).
- AI Horde prompts are visible to volunteer workers — never send private
  material there. Local engines keep everything on your box.

## Hosted providers compared

| Provider | Ops | Free allowance (catalog, 2026-12-29) | Adult? | Env |
|---|---|---|---|---|
| Cloudflare Workers AI (FLUX.1 schnell) | image_gen | 10,000 Neurons/day shared across Workers AI ≈ 95–170 FLUX images/day, no card | No — filtered | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` |
| Pollinations (classic) | image_gen | Keyless: 1 image/45s per IP, ≤768×768, watermarked | No — filtered | none (optional `POLLINATIONS_API_KEY`) |
| Pollinations (gen.*) | image_gen, video_gen | Key + Pollen balance; $0.25 first-key Quest credit; video credit-bound, no guaranteed free quota | No | `POLLINATIONS_API_KEY`, `POLLINATIONS_VIDEO_MODEL` |
| AI Horde | image_gen, image_edit, inpaint, upscale | Free volunteer GPU queue; anonymous key `0000000000` (cap ~576×576, waits can exceed 25 min); registered key + kudos = priority | **Yes**, via `nsfw` flag | optional `AIHORDE_API_KEY` |
| Venice AI | image_gen/edit, upscale, bg_remove, video_gen | API is paid credits (free web chat ≈15 image prompts/day ≠ API) | **Yes**, `safe_mode:false` | `VENICE_API_KEY`, `VENICE_VIDEO_MODEL` |
| NanoGPT | image_gen, video_gen | API paid (crypto from ~$0.10); one free web model only | **Yes** (uncensored positioning, own terms apply) | `NANOGPT_API_KEY`, `NANOGPT_IMAGE_MODEL`, `NANOGPT_VIDEO_MODEL` |

Web-only free playgrounds (Krea 100 units/day, Leonardo 150 tokens/day,
PixVerse/Kling/Hailuo credits, etc.) are in `catalog.json` but have no free
API, so Media Studio does not route to them — use them manually via the
browser if wanted. fal/Replicate/Runware/Stability have no renewable free
tier (one-time credits only) and are not wired in.

**Default routing order** (`MEDIA_ORDER` to override):
`comfyui → sdwebui → cloudflare → pollinations → aihorde → venice → nanogpt
→ rembg → realesrgan → ffmpeg`, filtered by op, configuration, and the adult
rule. Local first (free + private), then fast free hosted, then the slow free
queue, paid last. Every result carries `attempts[]` so fallbacks are visible.

## Open-source stack (GitHub) — licenses & hardware

Code license ≠ model license. Check both before commercial use.

### Engines / UIs

| Project | License | Role | Hardware reality |
|---|---|---|---|
| [ComfyUI](https://github.com/comfyanonymous/ComfyUI) | GPL-3.0 | Node-graph engine + API (`/prompt`, `/history`, `/view`) — **Media Studio's primary local backend**; runs SD1.5/SDXL/SD3.5/FLUX/Qwen-Image/Z-Image, Wan/LTX/Hunyuan video | Engine is light; models decide. README: large models on 4GB VRAM + 8GB RAM with offloading |
| [AUTOMATIC1111 SD WebUI](https://github.com/AUTOMATIC1111/stable-diffusion-webui) / [Forge](https://github.com/lllyasviel/stable-diffusion-webui-forge) | AGPL-3.0 | Classic UI + `/sdapi/v1` REST (txt2img/img2img/extra-single-image) — second local backend | SD1.5 on 4GB VRAM; SDXL wants 8GB+ |
| [InvokeAI](https://github.com/invoke-ai/InvokeAI) | Apache-2.0 | Polished canvas UI for SD/FLUX | ~4GB VRAM SD1.5, 8GB SDXL, 10GB+ FLUX |
| [Fooocus](https://github.com/lllyasviel/Fooocus) | GPL-3.0 | Beginner-friendly SDXL | 4GB VRAM minimum-ish |
| [IOPaint](https://github.com/Sanster/IOPaint) | Apache-2.0 | Inpaint/outpaint editor (LaMa/MAT/MIGAN + SD), plugins for rembg/Real-ESRGAN/GFPGAN | LaMa runs well on **CPU**; diffusion inpaint needs GPU. (Upstream quiet since 2025 — pin versions.) |

### Image models

| Model | License | Size / VRAM | Notes |
|---|---|---|---|
| SD 1.5 | CreativeML OpenRAIL-M | ~4GB ckpt; 4GB VRAM, CPU possible (slow) | Deepest LoRA ecosystem; weakest quality. The 4GB-box option |
| SDXL 1.0 | CreativeML OpenRAIL++-M | ~7GB fp16; 8GB VRAM | Best all-round local default |
| SD 3.5 Large | Stability Community License (free < $1M revenue) | ~16GB fp16; 12–24GB VRAM practical | Check revenue terms |
| FLUX.1 schnell | **Apache-2.0** | 12B; fp8 ~12GB, bf16 ~24GB + T5 encoder | 1–4 steps, commercial OK. Same weights Cloudflare serves free |
| FLUX.1 dev / Kontext dev | FLUX Non-Commercial | as above | Better quality/editing, **non-commercial** |
| FLUX.2 klein 4B | Apache-2.0 | ~8.4GB VRAM class | Newer, editing-capable, commercial OK |
| Z-Image-Turbo | Apache-2.0 | 6B; fits 16GB VRAM comfortably | Few-step, strong text rendering |
| Qwen-Image | Apache-2.0 (base) | 20B; heavy | Editing variants have separate terms — check |

### Video models (all need a real GPU; none fit the 4GB VPS)

| Model | License | VRAM | Notes |
|---|---|---|---|
| Wan 2.2 TI2V-5B | Apache-2.0 | Fits 8GB VRAM with ComfyUI offloading (720p24) | **Best free video starting point** |
| Wan 2.2 T2V/I2V-A14B | Apache-2.0 | fp8 experts ~7GB×2 (swapped); official single-GPU cmd wants 80GB | Top open quality, heavy |
| LTX-Video 0.9.x (2B/13B) | LTXV Open Weights | ~10–14.5GB | Fast; check license conditions |
| LTX-2.x (19–22B) | LTX Community (free < $10M revenue) | ~20–24GB+ | Video+audio |
| HunyuanVideo 1.5 (8.3B) | Tencent Community — **excludes EU/UK/Korea** | ≥14GB with offloading | Geography restriction matters |
| CogVideoX / Mochi / FramePack | Apache-2.0 | 6–12GB class (FramePack: 6GB laptop GPUs) | Older/lighter alternatives |

### Editing tools

| Tool | License | Role | Hardware |
|---|---|---|---|
| [rembg](https://github.com/danielgatis/rembg) | MIT | Background removal (U²-Net/IS-Net/BiRefNet models); CLI + HTTP server + Docker | **CPU fine**, ~1–2GB RAM |
| BiRefNet | MIT | Best-in-class matting model (via rembg) | CPU slow, GPU fast |
| RMBG-2.0 | CC BY-NC 4.0 | Strong bg removal, **non-commercial** | — |
| [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) | BSD-3-Clause | 2×/4× upscale (ncnn-vulkan binary or Python) | CPU works slowly; any GPU fast |
| LaMa (via IOPaint / simple-lama) | Apache-2.0 | Object removal inpainting, ~200MB model | **CPU fine** (~seconds at 1280px) |
| GFPGAN | Apache-2.0 | Face restoration | CPU/GPU |
| SAM 2 | Apache-2.0 | Click-to-segment masks (feeds inpaint/bg_remove) | CPU OK for stills (~1GB RAM) |
| ffmpeg | LGPL/GPL (build-dependent) | All `video_edit` ops: trim/concat/frames/gif/scale/crop/fps/speed/mute/audio/slideshow | CPU; already the pipeline glue |

## RAM / GPU tiers — what actually runs where

**Tier 0 — Altare 4GB CPU VPS (current W Agent host).** No diffusion
generation worth using (SD1.5 CPU = minutes/image and would starve the agent).
Run: ffmpeg video_edit ✅, rembg (u2net, small) ✅, LaMa inpaint via IOPaint
CPU ✅ (one job at a time), Real-ESRGAN ncnn CPU ⚠️ (slow, small images).
Generation routes to hosted: Cloudflare FLUX → Pollinations → AI Horde.
This is the intended default deployment.

**Tier 1 — 8GB RAM CPU box.** Everything in Tier 0 comfortably + bigger rembg
models (BiRefNet), SAM 2 masks, batch ffmpeg. Still no practical diffusion
generation; hosted routing unchanged.

**Tier 2 — GPU 8–12GB VRAM (e.g. RTX 3060/4060, or a rented hour).**
ComfyUI + SDXL / FLUX.1 schnell fp8 / FLUX.2 klein 4B, Wan 2.2 TI2V-5B video,
Real-ESRGAN/BiRefNet fast. This is where "free + uncensored + private"
actually happens: set `COMFYUI_BASE_URL` and local wins routing.

**Tier 3 — GPU 24GB+ (4090 class).** FLUX bf16, SD3.5, Wan A14B fp8,
LTX-2, HunyuanVideo 1.5, batch/parallel jobs (`MEDIA_CONCURRENCY` up).

Free GPU sessions (Kaggle ~30 GPU-h/week, Colab T4, HF ZeroGPU Spaces) can
host ComfyUI behind a tunnel for your own use — session/idle limits mean
**not production**; respect platform ToS (see `docs/GPU.md`).

## Install guides

### A. Hosted only (zero install — works on the 4GB VPS today)

```bash
# Cloudflare: dash.cloudflare.com -> Workers AI -> create API token
export CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=...
# Optional priority/adult routes:
export AIHORDE_API_KEY=...        # register free at aihorde.net (anon works without)
export VENICE_API_KEY=...         # paid
export NANOGPT_API_KEY=... NANOGPT_IMAGE_MODEL=...   # paid
```

### B. CPU editing tools on the VPS (rembg + ffmpeg)

```bash
apt-get install -y ffmpeg
pip install "rembg[cpu,cli]"        # ~onnxruntime CPU
rembg s --port 7000                 # HTTP server -> REMBG_BASE_URL=http://localhost:7000
# or CLI mode:  export REMBG_CMD=rembg
export REMBG_BASE_URL=http://localhost:7000
# Real-ESRGAN ncnn-vulkan binary from github.com/xinntao/Real-ESRGAN releases:
export REALESRGAN_CMD=/opt/realesrgan/realesrgan-ncnn-vulkan
```

### C. ComfyUI on a GPU box (the full studio)

```bash
git clone https://github.com/comfyanonymous/ComfyUI && cd ComfyUI
python3 -m venv venv && venv/bin/pip install -r requirements.txt
# models -> models/checkpoints (SDXL), models/diffusion_models (FLUX/Wan), etc.
venv/bin/python main.py --listen 0.0.0.0 --port 8188   # keep behind VPN/auth!
```
Then on W Agent: `COMFYUI_BASE_URL=http://<gpu-box>:8188`,
`COMFYUI_CHECKPOINT=<your-sdxl>.safetensors`.
⚠️ ComfyUI has **no built-in auth** — never expose 8188 to the public
internet; use Tailscale/WireGuard or a reverse proxy with auth. Same for
SD WebUI (`--api --listen` + `--api-auth user:pass` → `SDWEBUI_API_KEY` is
sent as Bearer; for basic-auth setups put a proxy in front).

**Workflow templates** for edit/inpaint/upscale/bg_remove/video_gen: build the
graph in ComfyUI, export *API format* JSON, save as
`$COMFYUI_WORKFLOW_DIR/<op>.json` (e.g. `video_gen.json` with a Wan 2.2
graph). Placeholders substituted before submit: `{{prompt}}`, `{{negative}}`,
`{{width}}`, `{{height}}`, `{{seed}}`, `{{steps}}`, `{{cfg}}`,
`{{checkpoint}}`, `{{strength}}`, `{{scale}}`, `{{image}}` / `{{mask}}`
(uploaded filename). Whole-string `"{{seed}}"` keeps its numeric type.
`image_gen` works without a template (built-in txt2img graph).

### D. Docker profiles (proposed — compose owned by parallel worker)

Add beside the existing services; GPU profile needs NVIDIA Container Toolkit:

```yaml
  rembg:                      # CPU, fits 4GB VPS
    image: danielgatis/rembg:latest
    command: s --host 0.0.0.0 --port 7000
    profiles: ["media-cpu"]
    mem_limit: 1536m
  comfyui:                    # GPU box only
    image: yanwk/comfyui-boot:cu128-slim   # or build from ComfyUI repo
    profiles: ["media-gpu"]
    ports: ["127.0.0.1:8188:8188"]         # localhost only; tunnel/proxy it
    volumes: ["./comfyui-models:/root/ComfyUI/models", "./comfyui-output:/root/ComfyUI/output"]
    deploy:
      resources:
        reservations:
          devices: [{ driver: nvidia, count: 1, capabilities: [gpu] }]
```
`docker compose --profile media-cpu up -d rembg` ·
`docker compose --profile media-gpu up -d comfyui` (GPU host).
Pin image tags/digests before production; verify the rembg image tag exists
for your arch (arm64 support varies).

## API (`lib/media.js`)

```js
const media = require('./lib/media');
const client = media.defaultClient;            // env-configured singleton
// or: media.createMediaClient({ env, outputDir, order, concurrency, fetch, execFile })

await client.imageGen({ prompt: 'a lighthouse at dusk', width: 1024, height: 1024 });
// -> { op, path, bytes, mime, provider, model, attempts[] }  (file in MEDIA_OUTPUT_DIR)

await client.imageGen({ prompt: '...', adult: true });          // adult-capable routes only
await client.imageEdit({ prompt: 'make it winter', imagePath: 'in.png', strength: 0.6 });
await client.inpaint({ prompt: 'a wooden bench', imagePath: 'in.png', maskPath: 'mask.png' });
await client.upscale({ imagePath: 'in.png', scale: 4 });
await client.bgRemove({ imagePath: 'in.png' });
await client.videoGen({ prompt: 'waves crashing, slow motion', duration: 5 });
await client.videoEdit({ action: 'trim', inputPath: 'in.mp4', start: 2, duration: 5 });
await client.videoEdit({ action: 'gif', inputPath: 'in.mp4', duration: 3, width: 480 });
await client.videoEdit({ action: 'slideshow', inputPath: 'img.png', duration: 5 }); // image -> video

// Job queue with progress + cancellation:
const job = client.submit('image_gen', { prompt: '...' },
  { onProgress: (e) => console.log(e.jobId, e.status, e.stage, e.provider) });
client.getJob(job.id); client.listJobs(); client.cancelJob(job.id);
await job.promise;

client.providerStatus();   // configured? ops, adultAllowed, quota hint per provider
client.quotaHints();
```

Agent tools (OpenAI function format): `media_image_gen`, `media_image_edit`,
`media_inpaint`, `media_upscale`, `media_bg_remove`, `media_video_gen`,
`media_video_edit`, `media_providers` — `media.TOOL_DEFINITIONS` +
`media.executeTool(client, name, args)`. **Server wiring is the parallel
worker's job** — register these beside the existing tools; results are file
paths under `MEDIA_OUTPUT_DIR` (default `./media-output`), so serve/attach
from there.

### Env reference

| Env | Purpose |
|---|---|
| `MEDIA_OUTPUT_DIR` | Output folder (default `./media-output`) |
| `MEDIA_ORDER` | CSV provider order override |
| `MEDIA_CONCURRENCY` | Parallel jobs (default 2; keep 1–2 on 4GB) |
| `MEDIA_TIMEOUT_MS` | Per-provider attempt incl. polling (default 300000; raise for AI Horde anon) |
| `MEDIA_POLL_MS` | Queue poll interval (default 3000) |
| `MEDIA_ALLOW_URL_INPUT=1` | Allow `imageUrl` input (off by default, SSRF guard) |
| `COMFYUI_BASE_URL`, `COMFYUI_CHECKPOINT`, `COMFYUI_WORKFLOW_DIR`, `COMFYUI_API_KEY` | Local ComfyUI |
| `SDWEBUI_BASE_URL`, `SDWEBUI_UPSCALER`, `SDWEBUI_API_KEY` | Local A1111/Forge |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_IMAGE_MODEL` | Workers AI |
| `POLLINATIONS_API_KEY`, `POLLINATIONS_VIDEO_MODEL`, `POLLINATIONS_VIDEO_PATH` | Pollinations gen.* |
| `AIHORDE_API_KEY`, `AIHORDE_BASE_URL` | AI Horde (key optional) |
| `VENICE_API_KEY`, `VENICE_IMAGE_MODEL`, `VENICE_EDIT_MODEL`, `VENICE_VIDEO_MODEL` | Venice |
| `NANOGPT_API_KEY`, `NANOGPT_IMAGE_MODEL`, `NANOGPT_VIDEO_MODEL`, `NANOGPT_VIDEO_PATH` | NanoGPT |
| `REMBG_BASE_URL` / `REMBG_CMD` | Local bg removal |
| `REALESRGAN_CMD`, `REALESRGAN_STYLE=python` | Local upscale |
| `FFMPEG_CMD` | ffmpeg binary (default `ffmpeg`) |

Video model ids on Venice/NanoGPT/Pollinations change often and are
credit-priced, so they are env-configured rather than hardcoded — pick
current ids from each provider's docs; if a video route 404s, adjust
`*_VIDEO_PATH` first. Image routes above are stable/documented shapes.

## Verification

- `node --check lib/media.js` ✅
- `node --test "media-tests/*.test.js"` — 14 mock-provider tests: Pollinations
  keyless routing + 768px cap, Cloudflare→Pollinations fallback with
  attempts, FLUX b64, AI Horde `nsfw` flags + polling + anon key, adult
  routing exclusion, policy refusals (no provider contacted), consent gate,
  aggregated failure, queue concurrency + cancel, ComfyUI workflow/history/
  view, Venice `safe_mode`, ffmpeg arg builder, injected ffmpeg run, tool
  definitions/status/quota hints ✅
- Real ffmpeg smoke (this VM, ffmpeg 9.1): trim/gif/thumbnail/slideshow
  produced valid files ✅
- **Not live-verified:** hosted provider calls (no keys in this environment)
  and ComfyUI/SD WebUI against a real GPU box. First live run should be
  Cloudflare FLUX (free) + AI Horde anon, then Venice/NanoGPT only if Wali
  funds them.

## Limits, honestly

- Free hosted generation is filtered (Cloudflare/Pollinations) or slow
  (AI Horde anon queue). "Top free uncensored" = AI Horde with a registered
  key for images today; local ComfyUI on a GPU for everything incl. video.
- No free hosted video API worth routing to; video_gen = local Wan/LTX or
  paid credits. ffmpeg slideshow/gif covers cheap motion meanwhile.
- 4GB VPS: editing tools yes, generation no. Don't run diffusion beside the
  agent — OOM will take both down.
- Model licenses (FLUX dev non-commercial, Hunyuan geography, RMBG-2 NC,
  SD OpenRAIL use restrictions) bind outputs/commercial use — table above.
