/**
 * Instagram Graph API + Supabase helpers shared by the slot publisher.
 *
 * Credentials: Supabase `instagram_tokens` row (System User token) first,
 * INSTAGRAM_ACCESS_TOKEN + INSTAGRAM_USER_ID env vars as fallback.
 */

'use strict';

const { uploadBufferToImgBB } = require('./imgbb');

const INSTAGRAM_GRAPH_BASE = 'https://graph.facebook.com';
const INSTAGRAM_API_VERSION = (process.env.INSTAGRAM_API_VERSION || 'v27.0').trim();

function env(name) {
  const v = process.env[name];
  return v == null ? '' : String(v).trim();
}

function supabaseConfig() {
  const url = env('NEXT_PUBLIC_SUPABASE_URL');
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
  const anonKey = env('NEXT_PUBLIC_SUPABASE_ANON_KEY');
  return { url, serviceKey, anonKey, writeKey: serviceKey || anonKey };
}

async function supabaseInsert(table, record, retries = 3) {
  const { url, writeKey } = supabaseConfig();
  if (!url || !writeKey) {
    console.warn(`[supabase] not configured — ${table} insert skipped`);
    return false;
  }
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(`${url}/rest/v1/${table}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: writeKey,
          Authorization: `Bearer ${writeKey}`,
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(record),
        signal: AbortSignal.timeout(30000),
      });
      if (res.ok) {
        console.log(`✅ Supabase [${table}] saved`);
        return true;
      }
      const detail = await res.text().catch(() => '');
      console.warn(`⚠️  Supabase [${table}] attempt ${attempt} failed (${res.status}): ${detail.slice(0, 200)}`);
    } catch (err) {
      console.warn(`⚠️  Supabase [${table}] attempt ${attempt} error: ${err.message}`);
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, attempt * 2000));
  }
  console.error(`❌ Supabase [${table}] FAILED after ${retries} attempts`);
  return false;
}

async function getInstagramCredentials() {
  const url = env('NEXT_PUBLIC_SUPABASE_URL');
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');

  // 1) Preferred: System User token stored by the OAuth callback.
  if (url && serviceKey) {
    const res = await fetch(`${url}/rest/v1/instagram_tokens?id=eq.1&select=*`, {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(30000),
    });
    if (res.ok) {
      const rows = await res.json().catch(() => []);
      const row = Array.isArray(rows) ? rows[0] : null;
      if (row && row.access_token && row.ig_user_id) {
        if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
          throw new Error('Instagram token expired. Reconnect at /api/auth/instagram, then re-run.');
        }
        return { accessToken: row.access_token, igUserId: String(row.ig_user_id) };
      }
    } else {
      console.warn(`[instagram] could not read instagram_tokens (HTTP ${res.status}) — trying env fallback`);
    }
  }

  // 2) Static env fallback
  const token = env('INSTAGRAM_ACCESS_TOKEN');
  const igUserId = env('INSTAGRAM_USER_ID');
  if (token && igUserId) return { accessToken: token, igUserId };

  throw new Error(
    'Instagram credentials not configured. Connect Instagram via /api/auth/instagram (stores token in Supabase) ' +
      'or set INSTAGRAM_ACCESS_TOKEN + INSTAGRAM_USER_ID.'
  );
}

function igGraphUrl(pathname) {
  return `${INSTAGRAM_GRAPH_BASE}/${INSTAGRAM_API_VERSION}/${String(pathname).replace(/^\//, '')}`;
}

function instagramErrorMessage(data, fallback) {
  if (data && data.error && data.error.message) return data.error.message;
  if (data && data.error_message) return data.error_message;
  return fallback;
}

async function instagramRequest(url, options) {
  const opts = options || {};
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers: {
      Authorization: `Bearer ${opts.accessToken}`,
      Accept: 'application/json',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
    signal: AbortSignal.timeout(opts.timeoutMs || 120000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    throw new Error(`${opts.fallbackError}: ${instagramErrorMessage(data, `HTTP ${res.status}`)}`);
  }
  return data;
}

async function createImageContainer(accessToken, igUserId, imageUrl, caption) {
  const data = await instagramRequest(igGraphUrl(`${igUserId}/media`), {
    method: 'POST',
    accessToken,
    body: { image_url: imageUrl, caption },
    fallbackError: 'Instagram image container error',
  });
  if (!data.id) throw new Error('Instagram image container error: no container id returned');
  return data.id;
}

async function createCarouselChildContainer(accessToken, igUserId, imageUrl) {
  const data = await instagramRequest(igGraphUrl(`${igUserId}/media`), {
    method: 'POST',
    accessToken,
    body: { image_url: imageUrl, is_carousel_item: true },
    fallbackError: 'Instagram child container error',
  });
  if (!data.id) throw new Error('Instagram child container error: no container id returned');
  return data.id;
}

async function createCarouselContainer(accessToken, igUserId, childrenIds, caption) {
  const data = await instagramRequest(igGraphUrl(`${igUserId}/media`), {
    method: 'POST',
    accessToken,
    body: {
      media_type: 'CAROUSEL',
      children: childrenIds.join(','),
      caption,
    },
    fallbackError: 'Instagram carousel container error',
  });
  if (!data.id) throw new Error('Instagram carousel container error: no container id returned');
  return data.id;
}

async function publishInstagramContainer(accessToken, igUserId, containerId) {
  const data = await instagramRequest(igGraphUrl(`${igUserId}/media_publish`), {
    method: 'POST',
    accessToken,
    body: { creation_id: containerId },
    fallbackError: 'Instagram publish error',
  });
  if (!data.id) throw new Error('Instagram publish error: no media id returned');
  return data.id;
}

async function waitForContainer(accessToken, containerId, maxWaitMs = 180000) {
  const started = Date.now();
  let lastStatus = null;
  while (Date.now() - started < maxWaitMs) {
    const data = await instagramRequest(
      `${igGraphUrl(containerId)}?fields=status_code,status`,
      { accessToken, fallbackError: 'Instagram container status error' }
    );
    const status = data.status_code;
    lastStatus = status;
    if (status === 'FINISHED') return true;
    if (status === 'ERROR' || status === 'EXPIRED') {
      throw new Error(
        `Instagram container processing failed: ${status}${data.status ? ` (${data.status})` : ''}`
      );
    }
    console.log(`⏳ Container status: ${status || 'unknown'}, waiting...`);
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error(`Instagram container processing timeout (last status: ${lastStatus || 'unknown'})`);
}

/**
 * Publish a single image or carousel post.
 * @returns {Promise<string>} Instagram media id
 */
async function publishInstagramPost(params) {
  const { accessToken, igUserId, kind, imageUrls, caption } = params;
  if (!Array.isArray(imageUrls) || imageUrls.length === 0) {
    throw new Error('publishInstagramPost: imageUrls is empty');
  }

  if (kind === 'carousel') {
    if (imageUrls.length < 2) throw new Error('Carousel needs at least 2 images');
    const childIds = [];
    for (let i = 0; i < imageUrls.length; i++) {
      const id = await createCarouselChildContainer(accessToken, igUserId, imageUrls[i]);
      console.log(`✅ Slide ${i + 1} container: ${id}`);
      childIds.push(id);
      if (i < imageUrls.length - 1) await new Promise((r) => setTimeout(r, 1500));
    }
    const carouselId = await createCarouselContainer(accessToken, igUserId, childIds, caption);
    console.log(`✅ Carousel container: ${carouselId}`);
    await waitForContainer(accessToken, carouselId);
    const mediaId = await publishInstagramContainer(accessToken, igUserId, carouselId);
    console.log(`🎉 Instagram carousel posted! ID: ${mediaId}`);
    return mediaId;
  }

  const containerId = await createImageContainer(accessToken, igUserId, imageUrls[0], caption);
  console.log(`✅ Image container: ${containerId}`);
  await waitForContainer(accessToken, containerId);
  const mediaId = await publishInstagramContainer(accessToken, igUserId, containerId);
  console.log(`🎉 Instagram image posted! ID: ${mediaId}`);
  return mediaId;
}

module.exports = {
  getInstagramCredentials,
  supabaseInsert,
  uploadBufferToImgBB,
  publishInstagramPost,
  createImageContainer,
  createCarouselChildContainer,
  createCarouselContainer,
  publishInstagramContainer,
  waitForContainer,
  INSTAGRAM_API_VERSION,
};
