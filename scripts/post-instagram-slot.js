/**
 * Instagram slot publisher — daily 3 posts from data/instagram-plan.json.
 *
 *   slot 1  Carousel (5 slides)      slot 2  Single Image      slot 3  Quiz card
 *
 * Flow:
 *   1. Pick today's (IST) plan post for the slot
 *   2. Skip if already logged in data/instagram-posts.json (idempotent)
 *   3. Generate AI backgrounds (provider chain) — optional, falls back to canvas
 *   4. Render 1080x1350 JPEGs with node-canvas
 *   5. Upload to imgbb -> publish via Instagram Graph API
 *   6. Log to data/instagram-posts.json + Supabase `instagram_posts`
 *
 * No LinkedIn dependency, no approval call — fully automatic.
 *
 * Usage:
 *   node scripts/post-instagram-slot.js --slot 1
 *   node scripts/post-instagram-slot.js --slot 3 --date 2027-01-03 --dry-run
 *   node scripts/post-instagram-slot.js --slot 2 --no-ai
 */

'use strict';

async function bootstrap() {
  const fs = require('node:fs');
  const path = require('node:path');
  const { default: dotenv } = await import('dotenv');
  dotenv.config({ path: '.env.local' });

  const { getISTDate, isDateString } = require('../lib/publish-schedule.js');
  const { generateIllustration, buildIllustrationPrompt } = require('./lib/image-provider.js');
  const { renderPost, INSTAGRAM_IMAGE_SIZE } = require('./lib/instagram-canvas.js');
  const {
    getInstagramCredentials,
    supabaseInsert,
    uploadBufferToImgBB,
    publishInstagramPost,
  } = require('./lib/instagram-api.js');

  // ── Args ───────────────────────────────────────────────────────────────────
  function parseArgs(argv) {
    const args = {
      slot: null,
      date: null,
      dryRun: false,
      ai: true,
      plan: path.join(process.cwd(), 'data', 'instagram-plan.json'),
    };
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === '--slot') args.slot = Number(argv[++i]);
      else if (a === '--date') args.date = argv[++i];
      else if (a === '--dry-run') args.dryRun = true;
      else if (a === '--no-ai') args.ai = false;
      else if (a === '--plan') args.plan = path.resolve(argv[++i]);
      else if (a === '--help' || a === '-h') {
        console.log(
          'Usage: node scripts/post-instagram-slot.js --slot 1|2|3 [--date YYYY-MM-DD] [--dry-run] [--no-ai] [--plan file]'
        );
        process.exit(0);
      }
    }
    return args;
  }

  const args = parseArgs(process.argv.slice(2));
  const slot = args.slot;
  if (![1, 2, 3].includes(slot)) {
    console.error('❌ --slot is required: 1 (Carousel), 2 (Single Image) or 3 (Quiz)');
    process.exit(1);
  }
  const date = args.date || getISTDate();
  if (!isDateString(date)) {
    console.error(`❌ Invalid --date "${date}" (use YYYY-MM-DD)`);
    process.exit(1);
  }
  const dryRun = args.dryRun || /^(1|true)$/i.test(process.env.DRY_RUN || '');

  console.log(`\n📸 Instagram slot ${slot} — ${date}${dryRun ? ' (DRY RUN)' : ''}\n`);

  // ── Plan ───────────────────────────────────────────────────────────────────
  if (!fs.existsSync(args.plan)) {
    console.error(`❌ Plan file not found: ${args.plan}`);
    process.exit(1);
  }
  const plan = JSON.parse(fs.readFileSync(args.plan, 'utf8'));
  const post = (plan.posts || []).find(
    (p) => p && p.date === date && Number(p.slot) === slot
  );
  if (!post) {
    console.log(`⏭️  No plan post for ${date} slot ${slot} — skipping (rest day / after plan end).`);
    return;
  }
  if (slot === 3 && (!post.quiz || !Array.isArray(post.quiz.options))) {
    console.error(`❌ Quiz post ${post.postId} has no quiz data in the plan. Re-run scripts/import-instagram-plan.js.`);
    process.exit(1);
  }

  // ── Idempotency ────────────────────────────────────────────────────────────
  const LOG_PATH = path.join(process.cwd(), 'data', 'instagram-posts.json');
  const IMAGES_DIR = path.join(process.cwd(), 'data', 'instagram-images');
  const loadLog = () => {
    try {
      const log = JSON.parse(fs.readFileSync(LOG_PATH, 'utf8'));
      return Array.isArray(log) ? log : [];
    } catch {
      return [];
    }
  };
  const saveLog = (log) => {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    fs.writeFileSync(LOG_PATH, JSON.stringify(log, null, 2), 'utf8');
  };

  const log = loadLog();
  const already = log.find(
    (e) => e && (e.planPostId === post.postId || (e.date === date && Number(e.slot) === slot))
  );
  if (already) {
    console.log(
      `✅ Already posted ${date} slot ${slot} (${post.postId}) on ${already.postedAt || 'an earlier run'}. Skipping.`
    );
    return;
  }

  // ── Credentials check early (real runs) ────────────────────────────────────
  let credentials = null;
  if (!dryRun) {
    if (!(process.env.IMGBB_API_KEY || '').trim()) {
      console.error('❌ IMGBB_API_KEY missing — Instagram requires publicly hosted images.');
      process.exit(1);
    }
    try {
      credentials = await getInstagramCredentials();
    } catch (err) {
      console.error(`❌ ${err.message}`);
      process.exit(1);
    }
    console.log(`🔐 Instagram credentials loaded (IG user ${credentials.igUserId})`);
  }

  console.log(`📌 Plan post: ${post.postId} | ${post.postType} | ${post.category}`);
  console.log(`   Headline: ${post.headline}`);

  // ── AI backgrounds ─────────────────────────────────────────────────────────
  function buildSlidePrompts() {
    const kind = slot === 1 ? 'carousel' : slot === 3 ? 'quiz' : 'single';
    const category = post.category;
    if (slot === 1) {
      return [
        buildIllustrationPrompt({
          title: post.headline,
          category,
          kind,
          extra: 'Cover image: a bold hero visual metaphor for the topic. Leave dark negative space in the lower half for a large headline overlay.',
        }),
        buildIllustrationPrompt({
          title: `${post.headline} — core concept`,
          category,
          kind,
          extra: 'Abstract minimal visualization of the core concept; calm background with large dark negative space in the centre for a text card.',
        }),
        buildIllustrationPrompt({
          title: `${post.headline} — real world scenario`,
          category,
          kind,
          extra: 'A subtle modern tech scenario suggesting a real-world example; keep the background calm with dark negative space for a text card.',
        }),
        buildIllustrationPrompt({
          title: `${post.headline} — key insight`,
          category,
          kind,
          extra: 'A single glowing focal symbol representing an important insight; minimal composition with dark negative space for a big takeaway quote.',
        }),
        buildIllustrationPrompt({
          title: 'devExplain — daily developer education',
          category,
          kind,
          extra: 'Inviting abstract illustration about learning and following a tech education page; minimal, dark negative space for text.',
        }),
      ];
    }
    if (slot === 3) {
      return [
        buildIllustrationPrompt({
          title: post.headline,
          category,
          kind,
          extra: 'Playful but professional quiz background with glowing abstract question-mark shapes and floating geometric elements; dark negative space in the centre.',
        }),
      ];
    }
    return [
      buildIllustrationPrompt({
        title: post.headline,
        category,
        kind,
        extra: 'Background composition with dark negative space across the middle and lower areas for three text cards.',
      }),
    ];
  }

  const slideCount = slot === 1 ? 5 : 1;
  let backgrounds = new Array(slideCount).fill(null);
  let backgroundProviders = new Array(slideCount).fill('canvas-only');
  if (args.ai) {
    const prompts = buildSlidePrompts();
    const label = `ig-${date}-s${slot}`;
    console.log(`\n🎨 Generating ${prompts.length} AI background(s)...`);
    const results = await Promise.all(
      prompts.map((prompt, idx) =>
        generateIllustration({
          prompt,
          width: INSTAGRAM_IMAGE_SIZE.width,
          height: INSTAGRAM_IMAGE_SIZE.height,
          label: `${label}-bg${idx + 1}`,
        })
      )
    );
    // Keep positional nulls so a failed slide falls back to canvas only for that slide.
    backgrounds = results.map((r) => (r && r.buffer ? r.buffer : null));
    backgroundProviders = results.map((r, idx) =>
      r ? `${r.provider}:${r.model}` : `canvas-only(slide-${idx + 1})`
    );
  } else {
    console.log('\n🎨 AI backgrounds disabled (--no-ai) — canvas-only render.');
  }

  // ── Render with node-canvas ────────────────────────────────────────────────
  console.log('🖌️  Rendering slides...');
  const { kind, images } = await renderPost(post, backgrounds);
  console.log(`✅ Rendered ${images.length} image(s) as ${kind}`);

  // Save local copies (previews for dry runs; real runs do not commit these).
  fs.mkdirSync(IMAGES_DIR, { recursive: true });
  const filePaths = [];
  images.forEach((buf, idx) => {
    const name = dryRun
      ? `preview-${date}-s${slot}-slide${idx + 1}.jpg`
      : `${date}-s${slot}-slide${idx + 1}.jpg`;
    const filePath = path.join(IMAGES_DIR, name);
    fs.writeFileSync(filePath, buf);
    filePaths.push(filePath);
    console.log(`   saved ${path.relative(process.cwd(), filePath)} (${(buf.length / 1024).toFixed(0)} KB)`);
  });

  // ── Caption ────────────────────────────────────────────────────────────────
  const hashtags = String(post.hashtags || '').trim();
  let caption = String(post.caption || '').trim();
  const firstTag = hashtags.split(/\s+/)[0] || '';
  if (hashtags && (!firstTag || !caption.includes(firstTag))) {
    caption = `${caption}\n\n${hashtags}`;
  }
  console.log(`\n📝 Caption preview:\n${caption.slice(0, 400)}${caption.length > 400 ? '…' : ''}\n`);

  if (dryRun) {
    console.log('🧪 DRY RUN complete — nothing uploaded or posted.');
    return;
  }

  // ── Upload images to imgbb ─────────────────────────────────────────────────
  console.log('📤 Uploading images to imgbb...');
  const imageUrls = [];
  for (let i = 0; i < images.length; i++) {
    const url = await uploadBufferToImgBB(images[i], {
      name: `${post.postId.replace(/[^A-Za-z0-9]/g, '_')}_${i + 1}`,
    });
    if (!url) {
      console.error(`❌ imgbb upload failed for image ${i + 1} — aborting before publish.`);
      process.exit(1);
    }
    imageUrls.push(url);
    console.log(`✅ Uploaded ${i + 1}/${images.length}: ${url}`);
  }

  // ── Publish ────────────────────────────────────────────────────────────────
  let mediaId;
  try {
    mediaId = await publishInstagramPost({
      accessToken: credentials.accessToken,
      igUserId: credentials.igUserId,
      kind,
      imageUrls,
      caption,
    });
  } catch (err) {
    console.error(`❌ Instagram publish failed: ${err.message}`);
    process.exit(1);
  }

  // ── Log ────────────────────────────────────────────────────────────────────
  const logEntry = {
    date,
    slot,
    day: post.day,
    planPostId: post.postId,
    category: post.category,
    postType: post.postType,
    headline: post.headline,
    topic: slot === 3 && post.quiz ? post.quiz.question : post.headline,
    postId: mediaId,
    caption: caption.slice(0, 600),
    imageUrls,
    imageBackgrounds: backgroundProviders,
    ...(post.quiz
      ? {
          quiz: {
            question: post.quiz.question,
            options: post.quiz.options,
            answerIndex: post.quiz.answerIndex,
            answerText: post.quiz.answerText,
            explanation: post.quiz.explanation,
            source: post.quiz.source,
          },
        }
      : {}),
    postedAt: new Date().toISOString(),
  };
  log.unshift(logEntry);
  saveLog(log);
  console.log(`💾 Logged to data/instagram-posts.json (${log.length} entries)`);

  // ── Supabase ───────────────────────────────────────────────────────────────
  const record = {
    date,
    slot,
    plan_post_id: post.postId,
    post_type: post.postType,
    category: post.category,
    topic: logEntry.topic,
    post_id: mediaId,
    caption: caption.slice(0, 2000),
    image_url_1: imageUrls[0] || null,
    image_url_2: imageUrls[1] || null,
    image_urls: imageUrls,
    quiz_question: post.quiz ? post.quiz.question : null,
    quiz_correct: post.quiz ? post.quiz.answerText : null,
    quiz_answer_index: post.quiz ? post.quiz.answerIndex : null,
    quiz_explanation: post.quiz ? post.quiz.explanation : null,
    posted_at: new Date().toISOString(),
  };
  await supabaseInsert('instagram_posts', record);

  console.log(`\n🎉 Done: ${date} slot ${slot} (${post.postId}) → Instagram media ${mediaId}`);
}

bootstrap().catch((err) => {
  console.error(`❌ post-instagram-slot error: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
