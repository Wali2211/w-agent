'use strict';
/* Mock-provider tests: routing, fallback, job states, policy, ffmpeg args.
   Run: node --test media-tests/   (no network, no real providers) */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const media = require('../lib/media');

const PNG_1PX = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
  '0000000a49444154789c6360000000020001e221bc330000000049454e44ae426082', 'hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'w-media-test-'));
const jsonRes = (obj, status = 200) => ({
  ok: status < 400, status,
  headers: { get: () => 'application/json' },
  text: async () => JSON.stringify(obj),
  arrayBuffer: async () => Buffer.from(JSON.stringify(obj)),
});
const imgRes = () => ({
  ok: true, status: 200,
  headers: { get: () => 'image/png' },
  text: async () => '',
  arrayBuffer: async () => PNG_1PX,
});

test('pollinations keyless routing saves file + job states + progress', async () => {
  const calls = [];
  const client = media.createMediaClient({
    env: {}, outputDir: tmp(), pollMs: 1,
    fetch: async (url) => { calls.push(String(url)); return imgRes(); },
  });
  const stages = [];
  const job = client.submit('image_gen', { prompt: 'a red fox in snow', provider: 'pollinations' },
    { onProgress: (e) => stages.push(e.stage) });
  assert.strictEqual(job.status, 'running'); // concurrency slot free -> starts immediately
  const result = await job.promise;
  assert.strictEqual(result.provider, 'pollinations');
  assert.ok(fs.existsSync(result.path));
  assert.strictEqual(result.mime, 'image/png');
  assert.match(calls[0], /^https:\/\/image\.pollinations\.ai\/prompt\/a%20red%20fox/);
  assert.match(calls[0], /width=768/); // keyless tier cap honoured
  assert.strictEqual(client.getJob(job.id).status, 'done');
  assert.ok(stages.includes('queued') && stages.includes('done'));
});

test('fallback: cloudflare 500 -> pollinations succeeds, attempts recorded', async () => {
  const client = media.createMediaClient({
    env: { CLOUDFLARE_ACCOUNT_ID: 'acct', CLOUDFLARE_API_TOKEN: 'tok' },
    outputDir: tmp(), pollMs: 1,
    fetch: async (url) => (String(url).includes('cloudflare')
      ? jsonRes({ errors: [{ message: 'boom' }] }, 500) : imgRes()),
  });
  const result = await client.imageGen({ prompt: 'castle', providers: ['cloudflare', 'pollinations'] });
  assert.strictEqual(result.provider, 'pollinations');
  assert.strictEqual(result.attempts[0].provider, 'cloudflare');
  assert.strictEqual(result.attempts[0].ok, false);
  assert.strictEqual(result.attempts[1].ok, true);
});

test('cloudflare FLUX b64 result + model default', async () => {
  let body;
  const client = media.createMediaClient({
    env: { CLOUDFLARE_ACCOUNT_ID: 'acct', CLOUDFLARE_API_TOKEN: 'tok' },
    outputDir: tmp(), pollMs: 1,
    fetch: async (url, opts) => { body = JSON.parse(opts.body); return jsonRes({ result: { image: PNG_1PX.toString('base64') } }); },
  });
  const r = await client.imageGen({ prompt: 'robot', provider: 'cloudflare' });
  assert.strictEqual(r.provider, 'cloudflare');
  assert.strictEqual(r.model, '@cf/black-forest-labs/flux-1-schnell');
  assert.strictEqual(body.prompt, 'robot');
});

test('aihorde adult routing sends nsfw:true censor_nsfw:false and polls', async () => {
  const seen = [];
  const client = media.createMediaClient({
    env: {}, outputDir: tmp(), pollMs: 1,
    fetch: async (url, opts = {}) => {
      seen.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : null, apikey: opts.headers?.apikey });
      if (String(url).endsWith('/generate/async')) return jsonRes({ id: 'job1' });
      if (String(url).includes('/generate/check/')) return jsonRes({ done: true, processing: 0 });
      if (String(url).includes('/generate/status/')) {
        return jsonRes({ generations: [{ img: PNG_1PX.toString('base64'), model: 'Deliberate', seed: '42' }] });
      }
      throw new Error('unexpected ' + url);
    },
  });
  const r = await client.imageGen({ prompt: 'adult portrait of a 30 year old woman', adult: true, provider: 'aihorde' });
  assert.strictEqual(r.provider, 'aihorde');
  assert.strictEqual(seen[0].body.nsfw, true);
  assert.strictEqual(seen[0].body.censor_nsfw, false);
  assert.strictEqual(seen[0].apikey, '0000000000'); // anonymous key default
});

test('adult:true never routes to filtered providers', async () => {
  const client = media.createMediaClient({
    env: { CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_API_TOKEN: 't' },
    outputDir: tmp(), pollMs: 1,
    fetch: async () => { throw new Error('must not be called for filtered providers'); },
  });
  await assert.rejects(
    client.imageGen({ prompt: 'adult scene', adult: true, providers: ['cloudflare', 'pollinations'] }),
    /No adult-capable provider/);
});

test('policy: minors / non-consensual refused before any provider call', async () => {
  let called = false;
  const client = media.createMediaClient({
    env: {}, outputDir: tmp(),
    fetch: async () => { called = true; return imgRes(); },
  });
  await assert.rejects(client.imageGen({ prompt: 'a 15 year old girl' }), /Refused/);
  await assert.rejects(client.imageGen({ prompt: 'nudify her photo' }), /Refused/);
  assert.strictEqual(called, false);
});

test('adult image_edit requires consent attestation', async () => {
  const client = media.createMediaClient({ env: {}, outputDir: tmp(), fetch: async () => imgRes() });
  await assert.rejects(
    client.imageEdit({ prompt: 'edit', adult: true, imageBase64: PNG_1PX.toString('base64'), provider: 'aihorde' }),
    /consentAttested/);
});

test('all providers failing -> aggregated error with attempts', async () => {
  const client = media.createMediaClient({
    env: {}, outputDir: tmp(), pollMs: 1,
    fetch: async () => jsonRes({ message: 'down' }, 503),
  });
  await assert.rejects(
    client.imageGen({ prompt: 'x', providers: ['pollinations'] }),
    (err) => err.code === 'all_providers_failed' && err.attempts.length === 1);
});

test('job queue concurrency + cancel queued job', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const client = media.createMediaClient({
    env: {}, outputDir: tmp(), pollMs: 1, concurrency: 1,
    fetch: async () => { await gate; return imgRes(); },
  });
  const j1 = client.submit('image_gen', { prompt: 'one', provider: 'pollinations' });
  const j2 = client.submit('image_gen', { prompt: 'two', provider: 'pollinations' });
  assert.strictEqual(client.getJob(j2.id).status, 'queued');
  assert.strictEqual(client.cancelJob(j2.id), true);
  await assert.rejects(j2.promise, /Cancelled/);
  assert.strictEqual(client.getJob(j2.id).status, 'cancelled');
  release();
  await j1.promise;
  assert.strictEqual(client.getJob(j1.id).status, 'done');
});

test('comfyui txt2img default workflow + history polling + view download', async () => {
  const seen = [];
  const client = media.createMediaClient({
    env: { COMFYUI_BASE_URL: 'http://localhost:8188', COMFYUI_CHECKPOINT: 'sdxl.safetensors' },
    outputDir: tmp(), pollMs: 1,
    fetch: async (url, opts = {}) => {
      seen.push(String(url));
      if (String(url).endsWith('/prompt')) {
        const wf = JSON.parse(opts.body).prompt;
        assert.strictEqual(wf['4'].inputs.ckpt_name, 'sdxl.safetensors');
        assert.strictEqual(wf['6'].inputs.text, 'a lighthouse');
        return jsonRes({ prompt_id: 'p1' });
      }
      if (String(url).includes('/history/')) {
        return jsonRes({ p1: { outputs: { 9: { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } });
      }
      if (String(url).includes('/view')) return imgRes();
      throw new Error('unexpected ' + url);
    },
  });
  const r = await client.imageGen({ prompt: 'a lighthouse', provider: 'comfyui' });
  assert.strictEqual(r.provider, 'comfyui');
  assert.ok(fs.existsSync(r.path));
});

test('venice image_gen sends safe_mode:false only when adult', async () => {
  let body;
  const client = media.createMediaClient({
    env: { VENICE_API_KEY: 'k' }, outputDir: tmp(), pollMs: 1,
    fetch: async (url, opts) => { body = JSON.parse(opts.body); return jsonRes({ images: [PNG_1PX.toString('base64')] }); },
  });
  await client.imageGen({ prompt: 'adult art', adult: true, provider: 'venice' });
  assert.strictEqual(body.safe_mode, false);
  await client.imageGen({ prompt: 'landscape', provider: 'venice' });
  assert.strictEqual(body.safe_mode, true);
});

test('ffmpeg arg builder: trim/concat/gif/slideshow, no shell strings', () => {
  const dir = tmp();
  const trim = media.buildFfmpegArgs({ action: 'trim', inputPath: '/tmp/in put.mp4', start: 2, duration: 5 }, dir);
  assert.deepStrictEqual(trim.args.slice(0, 5), ['-y', '-ss', '2', '-i', '/tmp/in put.mp4']);
  assert.ok(trim.args.includes('-t'));
  const concat = media.buildFfmpegArgs({ action: 'concat', inputs: ['/a.mp4', '/b.mp4'] }, dir);
  assert.match(concat.args.join(' '), /concat=n=2:v=1:a=1/);
  const gif = media.buildFfmpegArgs({ action: 'gif', inputPath: '/a.mp4', width: 320 }, dir);
  assert.match(gif.output, /\.gif$/);
  assert.throws(() => media.buildFfmpegArgs({ action: 'bogus', inputPath: '/a.mp4' }, dir), /Unknown video_edit action/);
  assert.throws(() => media.buildFfmpegArgs({ action: 'trim' }, dir), /needs inputPath/);
});

test('video_edit runs injected ffmpeg and reports output', async () => {
  const dir = tmp();
  const client = media.createMediaClient({
    env: {}, outputDir: dir,
    fetch: async () => imgRes(),
    execFile: async (cmd, args) => {
      assert.strictEqual(cmd, 'ffmpeg');
      fs.writeFileSync(args[args.length - 1], Buffer.from('fake-mp4'));
      return { stdout: '', stderr: '' };
    },
  });
  const r = await client.videoEdit({ action: 'mute', inputPath: '/tmp/a.mp4' });
  assert.strictEqual(r.provider, 'ffmpeg');
  assert.ok(fs.existsSync(r.path));
});

test('tool definitions + executeTool media_providers + quota hints', async () => {
  const names = media.TOOL_DEFINITIONS.map((t) => t.function.name);
  for (const n of ['media_image_gen', 'media_image_edit', 'media_inpaint', 'media_upscale',
    'media_bg_remove', 'media_video_gen', 'media_video_edit', 'media_providers']) {
    assert.ok(names.includes(n), n);
  }
  const client = media.createMediaClient({ env: {}, outputDir: tmp(), fetch: async () => imgRes() });
  const { providers } = await media.executeTool(client, 'media_providers', {});
  const horde = providers.find((p) => p.name === 'aihorde');
  assert.strictEqual(horde.configured, true); // anonymous key
  assert.strictEqual(horde.adultAllowed, true);
  assert.strictEqual(providers.find((p) => p.name === 'cloudflare').adultAllowed, false);
  assert.match(client.quotaHints().cloudflare, /10,000 Neurons/);
});
