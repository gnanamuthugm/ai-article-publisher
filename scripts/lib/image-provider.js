/**
 * AI illustration provider chain for devExplain social posts.
 *
 * Order (override with IMAGE_PROVIDER_ORDER env, comma separated):
 *   gemini       -> Nano Banana (Gemini image API)   GEMINI_IMAGE_API_KEY (or GEMINI_API_KEY) + GEMINI_IMAGE_MODEL
 *   cloudflare   -> Cloudflare Workers AI (FLUX)     CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN (+ CLOUDFLARE_IMAGE_MODEL)
 *   pollinations -> Pollinations.ai (free, optional POLLINATIONS_API_KEY)
 *   openrouter   -> OpenRouter image model           OPENROUTER_API_KEY (+ OPENROUTER_IMAGE_MODEL)
 *
 * Every provider returns: { buffer, mime, provider, model }.
 * generateIllustration() returns null when every provider fails (caller then
 * falls back to a canvas-only branded background).
 *
 * NOTE: AI is only asked for a TEXT-FREE illustration/background. All text is
 * drawn on top with node-canvas so it is always crisp and correct.
 */

'use strict';

const DEFAULT_ORDER = ['gemini', 'cloudflare', 'pollinations', 'openrouter'];

function env(name) {
  const value = (process.env[name] || '').trim();
  if (!value || /^(your-|placeholder|xxx)/i.test(value)) return '';
  return value;
}

function providerOrder() {
  const raw = env('IMAGE_PROVIDER_ORDER');
  if (!raw) return DEFAULT_ORDER;
  const list = raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.length ? list : DEFAULT_ORDER;
}

// ── Gemini (Nano Banana) ─────────────────────────────────────────────────────
let _genaiModule = null;
async function loadGenAI() {
  if (!_genaiModule) _genaiModule = await import('@google/genai');
  return _genaiModule;
}

async function generateWithGemini(prompt) {
  const apiKey = env('GEMINI_IMAGE_API_KEY') || env('GEMINI_API_KEY');
  if (!apiKey) throw new Error('not configured (GEMINI_IMAGE_API_KEY / GEMINI_API_KEY missing)');
  const { GoogleGenAI } = await loadGenAI();
  const ai = new GoogleGenAI({ apiKey });
  const model = env('GEMINI_IMAGE_MODEL') || 'gemini-2.5-flash-image';

  let response;
  try {
    response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: { responseModalities: ['TEXT', 'IMAGE'] },
    });
  } catch (err) {
    const msg = String((err && err.message) || err);
    // Some image models reject responseModalities — retry once without config.
    if (/responseModalit|INVALID_ARGUMENT|invalid|not supported|400/i.test(msg)) {
      response = await ai.models.generateContent({ model, contents: prompt });
    } else {
      throw err;
    }
  }

  const parts = response?.candidates?.[0]?.content?.parts || [];
  for (const part of parts) {
    const inline = part.inlineData || part.inline_data;
    if (inline && inline.data) {
      return {
        buffer: Buffer.from(inline.data, 'base64'),
        mime: inline.mimeType || inline.mime_type || 'image/png',
        provider: 'gemini',
        model,
      };
    }
  }
  const said = parts.map((p) => p.text).filter(Boolean).join(' ').slice(0, 160);
  throw new Error(`no image in Gemini response${said ? ` (model said: ${said})` : ''}`);
}

// ── Cloudflare Workers AI ────────────────────────────────────────────────────
async function generateWithCloudflare(prompt) {
  const accountId = env('CLOUDFLARE_ACCOUNT_ID');
  const token = env('CLOUDFLARE_API_TOKEN');
  if (!accountId || !token) {
    throw new Error('not configured (CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN missing)');
  }
  const model = env('CLOUDFLARE_IMAGE_MODEL') || '@cf/black-forest-labs/flux-1-schnell';
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ prompt }),
    signal: AbortSignal.timeout(120000),
  });
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  if (ct.startsWith('image/')) {
    return {
      buffer: Buffer.from(await res.arrayBuffer()),
      mime: ct.split(';')[0],
      provider: 'cloudflare',
      model,
    };
  }
  const data = await res.json().catch(() => ({}));
  const img = data?.result?.image;
  if (typeof img === 'string' && img.length > 0) {
    return { buffer: Buffer.from(img, 'base64'), mime: 'image/jpeg', provider: 'cloudflare', model };
  }
  throw new Error(`no image in Cloudflare response: ${JSON.stringify(data).slice(0, 200)}`);
}

// ── Pollinations (free, no key required) ─────────────────────────────────────
// Anonymous Pollinations allows 1 image per 45 seconds per IP. Serialize
// anonymous requests with a 46s gap so parallel slide generation doesn't get
// HTTP 402 FREE_LIMIT. (With POLLINATIONS_API_KEY there is no throttling.)
let pollinationsLastClaim = 0;
let pollinationsQueue = Promise.resolve();

function pollinationsThrottle() {
  if (env('POLLINATIONS_API_KEY')) return Promise.resolve();
  const MIN_GAP_MS = 46000;
  const slot = pollinationsQueue.then(async () => {
    const wait = Math.max(0, pollinationsLastClaim + MIN_GAP_MS - Date.now());
    if (wait > 0) {
      console.log(`[image] pollinations anonymous throttle: waiting ${Math.ceil(wait / 1000)}s`);
      await new Promise((r) => setTimeout(r, wait));
    }
    pollinationsLastClaim = Date.now();
  });
  pollinationsQueue = slot.catch(() => {});
  return slot;
}

async function generateWithPollinations(prompt, opts) {
  const key = env('POLLINATIONS_API_KEY');
  await pollinationsThrottle();
  const base = env('POLLINATIONS_BASE_URL') || 'https://image.pollinations.ai/prompt';
  const model = env('POLLINATIONS_IMAGE_MODEL') || 'flux';
  const width = Math.min(Math.max(Number(opts.width) || 1080, 256), 1536);
  const height = Math.min(Math.max(Number(opts.height) || 1350, 256), 1536);
  const seed = opts.seed !== undefined && opts.seed !== null
    ? opts.seed
    : Math.floor(Math.random() * 1000000000);
  const qs = new URLSearchParams({
    width: String(width),
    height: String(height),
    model,
    nologo: 'true',
    enhance: 'false',
    seed: String(seed),
  });
  const url = `${base.replace(/\/+$/, '')}/${encodeURIComponent(prompt)}?${qs.toString()}`;
  const headers = {};
  if (key) headers.Authorization = `Bearer ${key}`;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(120000) });
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!ct.startsWith('image/')) {
    const text = await res.text().catch(() => '');
    throw new Error(`unexpected response (${ct || 'no content-type'}): ${text.slice(0, 120)}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 1000) throw new Error('image too small');
  return { buffer, mime: ct.split(';')[0], provider: 'pollinations', model };
}

// ── OpenRouter (image-output chat models) ────────────────────────────────────
function decodeDataUrl(value) {
  const match = /^data:([^;,]+)?(?:;base64)?,(.*)$/s.exec(value);
  if (!match) return null;
  const mime = match[1] || 'image/png';
  const payload = match[2];
  const buffer = /;base64/i.test(value.slice(0, value.indexOf(',')))
    ? Buffer.from(payload, 'base64')
    : Buffer.from(decodeURIComponent(payload), 'binary');
  return { buffer, mime };
}

async function generateWithOpenRouter(prompt) {
  const key = env('OPENROUTER_API_KEY');
  if (!key) throw new Error('not configured (OPENROUTER_API_KEY missing)');
  const model = env('OPENROUTER_IMAGE_MODEL') || 'google/gemini-2.5-flash-image-preview';
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'X-Title': 'devExplain Publisher',
    },
    body: JSON.stringify({
      model,
      modalities: ['image', 'text'],
      messages: [{ role: 'user', content: prompt }],
    }),
    signal: AbortSignal.timeout(150000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const msg = (data.error && data.error.message) || JSON.stringify(data).slice(0, 200);
    throw new Error(`HTTP ${res.status}: ${String(msg).slice(0, 200)}`);
  }
  const msg = (data.choices && data.choices[0] && data.choices[0].message) || {};
  const urls = [];
  if (Array.isArray(msg.images)) {
    for (const item of msg.images) {
      if (typeof item === 'string') urls.push(item);
      else if (item && item.image_url) {
        urls.push(typeof item.image_url === 'string' ? item.image_url : item.image_url.url);
      } else if (item && item.url) urls.push(item.url);
    }
  }
  if (Array.isArray(msg.content)) {
    for (const item of msg.content) {
      if (!item) continue;
      if (item.type === 'image_url') {
        urls.push(typeof item.image_url === 'string' ? item.image_url : item.image_url && item.image_url.url);
      } else if (typeof item === 'string' && item.startsWith('data:image')) {
        urls.push(item);
      }
    }
  }
  if (typeof msg.content === 'string' && msg.content.startsWith('data:image')) urls.push(msg.content);

  const first = urls.find((u) => typeof u === 'string' && u.length > 32);
  if (!first) throw new Error('no image in OpenRouter response');

  if (first.startsWith('data:')) {
    const decoded = decodeDataUrl(first);
    if (!decoded || decoded.buffer.length < 500) throw new Error('invalid data URL image');
    return { buffer: decoded.buffer, mime: decoded.mime, provider: 'openrouter', model };
  }
  const imgRes = await fetch(first, { signal: AbortSignal.timeout(60000) });
  if (!imgRes.ok) throw new Error(`image download HTTP ${imgRes.status}`);
  return {
    buffer: Buffer.from(await imgRes.arrayBuffer()),
    mime: (imgRes.headers.get('content-type') || 'image/png').split(';')[0],
    provider: 'openrouter',
    model,
  };
}

const PROVIDERS = {
  gemini: generateWithGemini,
  cloudflare: generateWithCloudflare,
  pollinations: generateWithPollinations,
  openrouter: generateWithOpenRouter,
};

/**
 * Try every configured provider in order.
 * @param {{ prompt: string, width?: number, height?: number, seed?: number, label?: string }} options
 * @returns {Promise<{buffer: Buffer, mime: string, provider: string, model: string} | null>}
 */
async function generateIllustration(options) {
  const opts = options || {};
  const prompt = String(opts.prompt || '').trim();
  if (!prompt) return null;
  const label = opts.label ? `${opts.label} -> ` : '';
  const failures = [];

  for (const name of providerOrder()) {
    const fn = PROVIDERS[name];
    if (!fn) {
      failures.push(`${name}: unknown provider`);
      continue;
    }
    const started = Date.now();
    try {
      const out = await fn(prompt, opts);
      if (!out || !out.buffer || out.buffer.length < 500) throw new Error('empty image');
      console.log(
        `[image] ${label}${out.provider} (${out.model}) ok in ${Date.now() - started}ms, ` +
          `${(out.buffer.length / 1024).toFixed(0)} KB`
      );
      return out;
    } catch (err) {
      const msg = String((err && err.message) || err);
      failures.push(`${name}: ${msg.slice(0, 140)}`);
      console.warn(`[image] ${label}${name} failed: ${msg.slice(0, 200)}`);
    }
  }
  console.warn(`[image] ${label}all providers failed (${failures.join(' | ')}) — using canvas-only fallback`);
  return null;
}

// ── Prompt builder ───────────────────────────────────────────────────────────
const CATEGORY_PALETTES = {
  'IT Fundamentals': 'deep blue and cyan',
  'Networking': 'teal and emerald',
  'Programming': 'violet and indigo',
  'Databases': 'amber and deep orange',
  'Cloud Computing': 'sky blue and soft white',
  'DevOps': 'green and lime',
  'APIs': 'indigo and pink',
  'Cybersecurity': 'crimson red and dark navy',
  'System Design': 'blue and purple',
  'AI & ML': 'purple and magenta',
  'Automation': 'cyan and warm orange',
  'Software Architecture': 'slate blue and gold',
  'Real-World Engineering': 'teal and amber',
  'CCAIP': 'blue and teal',
  'Contact Center AI': 'blue and teal',
};

/**
 * Build a text-free editorial illustration prompt for a social post.
 * @param {{ title: string, category?: string, kind?: 'carousel'|'single'|'quiz'|'linkedin', extra?: string }} input
 */
function buildIllustrationPrompt(input) {
  const title = String(input.title || '').replace(/\s+/g, ' ').trim();
  const category = String(input.category || '').trim();
  const palette = CATEGORY_PALETTES[category] || 'deep navy, cyan and violet';
  const kind = input.kind || 'single';
  let scene;
  if (kind === 'quiz') {
    scene =
      'Conceptual tech scene with glowing abstract question-mark shapes and interconnected idea nodes floating in space.';
  } else if (kind === 'carousel') {
    scene =
      'One strong central visual metaphor for the concept, hero composition with clear focal point.';
  } else if (kind === 'linkedin') {
    scene = 'Clean editorial hero illustration symbolizing the topic, wide composition.';
  } else {
    scene = 'One clear central visual metaphor for the concept, balanced editorial composition.';
  }
  const extra = input.extra ? ` ${String(input.extra).trim()}` : '';
  return (
    `Abstract conceptual editorial illustration for a developer-education social media post about "${title}"` +
    (category ? ` (topic area: ${category})` : '') +
    `. ${scene}${extra} Modern minimal abstract vector style with soft gradients, subtle glow and depth. ` +
    `No people, no human faces, no characters. Color palette: ${palette}. ` +
    `Dark background with clean composition and dark negative space for text overlay. ` +
    `Strictly NO text, no words, no letters, no numbers, no logos, no watermarks, no screenshots, no UI mockups.`
  );
}

/**
 * Try a single named provider (used by scripts/test-image-providers.js).
 * @returns {Promise<{buffer: Buffer, mime: string, provider: string, model: string}>}
 */
async function generateWithProvider(name, prompt, options) {
  const key = String(name || '').trim().toLowerCase();
  const fn = PROVIDERS[key];
  if (!fn) throw new Error(`Unknown image provider "${name}" (available: ${Object.keys(PROVIDERS).join(', ')})`);
  const out = await fn(String(prompt || ''), options || {});
  if (!out || !out.buffer || out.buffer.length < 500) throw new Error('empty image returned');
  return out;
}

module.exports = {
  generateIllustration,
  generateWithProvider,
  buildIllustrationPrompt,
  providerOrder,
  PROVIDERS,
  CATEGORY_PALETTES,
};
