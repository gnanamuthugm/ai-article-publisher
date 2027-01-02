async function bootstrap() {
const { default: fs } = await import('node:fs');
const { default: path } = await import('node:path');
const { GoogleGenAI } = await import('@google/genai');
const { default: dotenv } = await import('dotenv');
dotenv.config({ path: '.env.local' });
const { isLinkedInDay } = require('../lib/publish-schedule.js');
const { generateIllustration, buildIllustrationPrompt } = require('./lib/image-provider.js');
const { renderLinkedInCard } = require('./lib/linkedin-image.js');

// Old preview model 'gemini-2.5-flash-preview-04-17' was retired, so every post
// silently fell back to the template teaser. Use the stable GA model.
const MODEL = (process.env.LINKEDIN_GEMINI_MODEL || 'gemini-2.5-flash-lite').trim();

const ARTICLES_PATH = path.join(process.cwd(), 'data', 'articles.json');
const LINKEDIN_LOG_PATH = path.join(process.cwd(), 'data', 'linkedin-posts.json');
const LINKEDIN_IMAGES_DIR = path.join(process.cwd(), 'data', 'linkedin-images');

const BLOG_BASE_URL = (process.env.BLOG_BASE_URL || 'https://ai-article-publisher.vercel.app').replace(/\/+$/, '');
const LINKEDIN_ACCESS_TOKEN = process.env.LINKEDIN_ACCESS_TOKEN;
const LINKEDIN_PERSON_URN = process.env.LINKEDIN_PERSON_URN;
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

async function supabaseInsert(table, record, retries = 3) {
  if (!SUPABASE_URL || !SUPABASE_KEY) return false;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey':        SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Prefer':        'resolution=ignore-duplicates,return=minimal',
        },
        body: JSON.stringify(record),
      });
      if (res.ok) { console.log(`✅ Supabase [${table}] saved`); return true; }
      const errText = await res.text();
      console.warn(`⚠️  Supabase [${table}] attempt ${attempt} failed (${res.status}): ${errText}`);
      if (attempt < retries) await new Promise(r => setTimeout(r, attempt * 2000));
    } catch (e) {
      console.warn(`⚠️  Supabase [${table}] attempt ${attempt} error: ${e.message}`);
      if (attempt < retries) await new Promise(r => setTimeout(r, attempt * 2000));
    }
  }
  console.error(`❌  Supabase [${table}] FAILED after ${retries} attempts — data NOT stored in DB!`);
  return false;
}

function buildFallbackTeaser(article) {
  const hook = `Do you really understand ${article.title}?`;
  const insight = article.summary || 'A key concept every Contact Center & AI practitioner should know.';
  const keyPoint = article.keyPoints?.[0] ? `\n💡 ${article.keyPoints[0]}` : '';
  return `${hook}\n\n${insight}${keyPoint}\n\nRead today's article 👇`;
}

function buildHashtags(article) {
  const tags = (article.tags || ['CCAIP', 'DialogflowCX', 'ConversationalAI'])
    .slice(0, 4).map(t => `#${t.replace(/\s+/g, '')}`);
  return tags.join(' ');
}

async function generateLinkedInTeaser(article) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY missing');
  const client = new GoogleGenAI({ apiKey });

  const prompt = `Write a LinkedIn post for this article:
Title: "${article.title}"
Summary: "${article.summary}"

RULES:
- 3 to 5 lines total
- Line 1: Powerful hook (surprising fact or bold question)
- Lines 2-3: 1-2 specific insights from the topic
- Last line: Call-to-action like "Read today's article 👇"
- Max 2 emojis
- NO hashtags — they will be added separately
- NO signatures, NO portfolio links, NO "— Name"

Return ONLY the post text (no hashtags).`;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      console.log(`Attempt ${attempt}/2`);
      const response = await client.models.generateContent({ model: MODEL, contents: prompt });
      return response.text.trim();
    } catch (err) {
      const msg = err.message || '';
      const is429or503 = msg.includes('429') || msg.includes('503');
      if (attempt === 1 && is429or503) {
        console.log(`Waiting 65 seconds before retry...`);
        await new Promise(r => setTimeout(r, 65000));
        continue;
      }
      throw err;
    }
  }
}

// IST date helper — GitHub Actions UTC-ல் run ஆகுது, IST use பண்ணணும்
function getISTDate() {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().split('T')[0];
}

function getTodaysArticle() {
  const today = getISTDate();
  try {
    const articles = JSON.parse(fs.readFileSync(ARTICLES_PATH, 'utf8'));
    // First try exact today match, fallback to most recent article
    return articles.find(a => a.date === today) || articles[0];
  } catch { return null; }
}

function loadPostLog() {
  try { return JSON.parse(fs.readFileSync(LINKEDIN_LOG_PATH, 'utf8')); } catch { return []; }
}

function savePostLog(log) {
  const dir = path.dirname(LINKEDIN_LOG_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(LINKEDIN_LOG_PATH, JSON.stringify(log, null, 2), 'utf8');
}

// ── Upload an image buffer to LinkedIn and get the image URN ──
async function uploadImageBufferToLinkedIn(imageBuffer) {
  if (!LINKEDIN_ACCESS_TOKEN || !LINKEDIN_PERSON_URN) return null;
  if (!imageBuffer || !imageBuffer.length) return null;

  try {
    // Step 1: Register image upload
    const registerRes = await fetch('https://api.linkedin.com/v2/assets?action=registerUpload', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${LINKEDIN_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
        'X-Restli-Protocol-Version': '2.0.0',
      },
      body: JSON.stringify({
        registerUploadRequest: {
          recipes: ['urn:li:digitalmediaRecipe:feedshare-image'],
          owner: LINKEDIN_PERSON_URN,
          serviceRelationships: [{
            relationshipType: 'OWNER',
            identifier: 'urn:li:userGeneratedContent',
          }],
        },
      }),
    });

    if (!registerRes.ok) {
      console.log(`⚠️  Image register failed (HTTP ${registerRes.status}) — posting without image`);
      return null;
    }

    const registerData = await registerRes.json();
    const uploadUrl = registerData.value?.uploadMechanism?.['com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest']?.uploadUrl;
    const assetUrn = registerData.value?.asset;

    if (!uploadUrl || !assetUrn) return null;

    // Step 2: Upload image buffer to LinkedIn
    const uploadRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${LINKEDIN_ACCESS_TOKEN}`,
        'Content-Type': 'image/jpeg',
      },
      body: imageBuffer,
    });

    if (!uploadRes.ok) {
      const detail = await uploadRes.text().catch(() => '');
      console.log(`⚠️  Image upload failed (HTTP ${uploadRes.status}): ${detail.slice(0, 160)} — posting without image`);
      return null;
    }

    console.log(`✅ Image uploaded to LinkedIn: ${assetUrn}`);
    return assetUrn;
  } catch (e) {
    console.log(`⚠️  Image upload error: ${e.message} — posting without image`);
    return null;
  }
}

/**
 * Build a unique branded LinkedIn card: AI editorial background (provider
 * chain) + crisp canvas overlay with title / insight / category.
 * Saves the JPEG under data/linkedin-images/ for audit.
 */
async function generateLinkedInImage(article, today) {
  let art = null;
  try {
    const prompt = buildIllustrationPrompt({
      title: article.title,
      category: article.categoryName || article.category,
      kind: 'linkedin',
      extra:
        `Article hook: ${article.summary || ''}. Wide landscape hero illustration with dark negative space on the left for the headline.`,
    });
    art = await generateIllustration({
      prompt,
      width: 1200,
      height: 630,
      label: 'linkedin',
    });
  } catch (err) {
    console.log(`⚠️  AI background failed (${String(err.message || err).slice(0, 120)}) — canvas-only card.`);
    art = null;
  }

  const cardBuffer = await renderLinkedInCard({
    article,
    aiBuffer: art && art.buffer ? art.buffer : null,
  });

  let imagePath = null;
  try {
    if (!fs.existsSync(LINKEDIN_IMAGES_DIR)) fs.mkdirSync(LINKEDIN_IMAGES_DIR, { recursive: true });
    const filePath = path.join(LINKEDIN_IMAGES_DIR, `${today}.jpg`);
    fs.writeFileSync(filePath, cardBuffer);
    imagePath = path.relative(process.cwd(), filePath).replace(/\\/g, '/');
  } catch (err) {
    console.log(`⚠️  Could not save LinkedIn image locally: ${err.message}`);
  }

  return {
    buffer: cardBuffer,
    imagePath,
    background: art ? `${art.provider}:${art.model}` : 'canvas-only',
  };
}

async function postToLinkedIn(teaserText, articleUrl, imageUrn, article) {
  if (!LINKEDIN_ACCESS_TOKEN || !LINKEDIN_PERSON_URN) {
    console.log('\n⚠️  No LinkedIn credentials — simulated post:\n');
    console.log(teaserText);
    console.log(`\n🔗 ${articleUrl}`);
    return { simulated: true };
  }

  // Strip any hashtags Gemini accidentally included (we add our own)
  const cleanTeaser = teaserText.split('\n').filter(l => !l.trim().startsWith('#')).join('\n').trim();

  // Format: body text (image மேல் தெரியும்) → image → link + hashtags (image கீழ் தெரியும்)
  const fullText = `${cleanTeaser}\n\n🔗 Read more: ${articleUrl}\n\n${buildHashtags(article)}`;

  // commentary = 1 line hook only (truncated "...more" effect)
  const hookLine = cleanTeaser.split('\n')[0].trim();

  // description below image = link + hashtags
  const imageCaption = `🔗 Read more: ${articleUrl}\n\n${buildHashtags(article)}`;

  // Post with image if available, else text only
  const shareContent = imageUrn ? {
    shareCommentary: { text: fullText },
    shareMediaCategory: 'IMAGE',
    media: [{
      status: 'READY',
      description: { text: imageCaption },
      media: imageUrn,
      title: { text: hookLine },
    }],
  } : {
    shareCommentary: { text: fullText },
    shareMediaCategory: 'NONE',
  };

  const res = await fetch('https://api.linkedin.com/v2/ugcPosts', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${LINKEDIN_ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
      'X-Restli-Protocol-Version': '2.0.0',
    },
    body: JSON.stringify({
      author: LINKEDIN_PERSON_URN,
      lifecycleState: 'PUBLISHED',
      specificContent: { 'com.linkedin.ugc.ShareContent': shareContent },
      visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
    }),
  });

  const responseText = await res.text();
  if (!res.ok) throw new Error(`LinkedIn ${res.status}: ${responseText}`);
  return JSON.parse(responseText);
}

// Every 4 days anchored on 2027-01-01 IST (shared helper — month boundary safe)
function isPublishDay() {
  return isLinkedInDay(getISTDate());
}

async function main() {
  console.log('\n📣 LinkedIn Auto-Post\n');

  const today = getISTDate();

  // ── Publish day gate (must match generate-daily-blog.js) ──
  if (!isPublishDay()) {
    console.log(`📅 ${today} is not a LinkedIn publish day (every 4 days, Jan 1 anchor) — skipping.`);
    return;
  }

  const article = getTodaysArticle();
  if (!article) {
    console.log('⚠️  No article found — skipping LinkedIn post.');
    return;
  }

  // ── Guard: only post today's article, not fallback to articles[0] ──
  if (article.date !== today) {
    console.log(`⚠️  No article published today (${today}) — latest is ${article.date}. Skipping.`);
    return;
  }

  console.log(`📅 ${today} | 📌 "${article.title}"`);

  const log = loadPostLog();
  if (log.find(p => p.date === today)) {
    console.log('✅ Already posted today. Skipping.');
    return;
  }

  let teaserText;
  try {
    teaserText = await generateLinkedInTeaser(article);
    console.log('\n✅ Teaser (Gemini):\n' + teaserText);
  } catch (err) {
    console.log(`⚠️  Gemini teaser failed: ${err.message.substring(0, 100)}`);
    console.log('🔄 Using fallback teaser from article summary...');
    teaserText = buildFallbackTeaser(article);
    console.log('\n✅ Teaser (fallback):\n' + teaserText);
  }

  const articleUrl = `${BLOG_BASE_URL}/en/blog/${article.slug}`;

  // ── Unique AI + canvas branded card (never repeats stock photos) ──
  let imageUrn = null;
  let imageInfo = null;
  try {
    console.log('\n🎨 Generating branded LinkedIn image...');
    imageInfo = await generateLinkedInImage(article, today);
    if (imageInfo.imagePath) console.log(`🖼️  Branded card saved: ${imageInfo.imagePath} (background: ${imageInfo.background})`);
    if (LINKEDIN_ACCESS_TOKEN && LINKEDIN_PERSON_URN) {
      imageUrn = await uploadImageBufferToLinkedIn(imageInfo.buffer);
    } else {
      console.log('⚠️  No LinkedIn credentials — skipping image upload (simulated).');
    }
  } catch (err) {
    console.log(`⚠️  LinkedIn image generation failed: ${String(err.message || err).slice(0, 140)} — posting text only.`);
  }

  let result;
  try {
    result = await postToLinkedIn(teaserText, articleUrl, imageUrn, article);
  } catch (err) {
    console.log(`⚠️  LinkedIn post failed: ${err.message.substring(0, 100)}`);
    // Try once more without image
    if (imageUrn) {
      console.log('🔄 Retrying without image...');
      try {
        result = await postToLinkedIn(teaserText, articleUrl, null, article);
      } catch (e) {
        console.log(`⚠️  Retry also failed: ${e.message.substring(0, 100)}`);
        return;
      }
    } else {
      return;
    }
  }

  const logEntry = {
    date: today,
    articleSlug: article.slug,
    articleTitle: article.title,
    postText: teaserText,
    teaserModel: MODEL,
    articleUrl,
    linkedinPostId: result.id || 'simulated',
    hasImage: !!imageUrn,
    imagePath: imageInfo ? imageInfo.imagePath : null,
    imageBackground: imageInfo ? imageInfo.background : null,
    imageKey: `ai-branded-${today}`,
    postedAt: new Date().toISOString(),
  };

  log.unshift(logEntry);
  savePostLog(log);

  await supabaseInsert('linkedin_posts', {
    article_id:       article.slug,
    article_title:    article.title,
    post_text:        teaserText,
    article_url:      articleUrl,
    linkedin_post_id: result.id || null,
    has_image:        !!imageUrn,
    posted_at:        new Date().toISOString(),
  });

  if (result.simulated) {
    console.log('\n⚠️  Simulated post.');
  } else {
    console.log(`\n🎉 Posted to LinkedIn! ID: ${result.id} ${imageUrn ? '(with image)' : '(text only)'}`);
  }
}

main().catch(err => {
  console.log(`⚠️  LinkedIn script error: ${err.message}`);
  console.log('⏭️  Workflow continuing safely.');
  process.exit(0);
});
}

bootstrap().catch((error) => {
  console.error('Failed to initialize LinkedIn publisher:', error);
  process.exitCode = 1;
});
