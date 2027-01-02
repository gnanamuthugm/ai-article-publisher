/**
 * Minimal imgbb upload helper (public image URL host required by Instagram
 * Graph API). Uses IMGBB_API_KEY from env.
 */

'use strict';

async function uploadBufferToImgBB(buffer, options) {
  const opts = options || {};
  const apiKey = (process.env.IMGBB_API_KEY || '').trim();
  if (!apiKey) {
    console.warn('[imgbb] IMGBB_API_KEY missing — cannot upload image');
    return null;
  }
  if (!buffer || !buffer.length) return null;

  try {
    const form = new URLSearchParams();
    form.append('key', apiKey);
    form.append('image', Buffer.from(buffer).toString('base64'));
    if (opts.name) form.append('name', String(opts.name).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60));

    const res = await fetch('https://api.imgbb.com/1/upload', {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(90000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.success && data.data && data.data.url) {
      return data.data.url;
    }
    console.warn(
      `[imgbb] upload failed (HTTP ${res.status}): ${JSON.stringify(data).slice(0, 200)}`
    );
    return null;
  } catch (err) {
    console.warn(`[imgbb] upload error: ${String((err && err.message) || err).slice(0, 160)}`);
    return null;
  }
}

module.exports = { uploadBufferToImgBB };
