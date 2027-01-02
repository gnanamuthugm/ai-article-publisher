/**
 * Instagram canvas renderers (1080x1350, 4:5 portrait).
 *
 * Types (from the content plan):
 *   - Carousel (slot 1): 5 slides
 *       1 Cover       2 The Concept     3 Real-World Example
 *       4 Key Takeaway                5 Follow CTA
 *   - Single Image (slot 2): one card with headline + concept + example + takeaway
 *   - Quiz (slot 3): question + 4 options (answer is NOT drawn / NOT captioned)
 *
 * Each slide/card can take an AI illustration buffer as background; text is
 * always drawn by node-canvas on top so it stays crisp and correctly spelled.
 */

'use strict';

const {
  createCanvas,
  getTheme,
  rgba,
  roundRectPath,
  layoutFittedText,
  drawTextLayout,
  drawPill,
  loadImageSafe,
  paintBackground,
  drawTopAccent,
  FONT_STACK,
} = require('./canvas-utils');

const W = 1080;
const H = 1350;
const PAD = 64;

// ── Shared chrome ────────────────────────────────────────────────────────────

function drawHeader(ctx, post, theme) {
  drawPill(ctx, 'devExplain', {
    x: PAD,
    y: 44,
    fontSize: 26,
    paddingX: 22,
    paddingY: 11,
    bg: 'rgba(255,255,255,0.14)',
    border: rgba(theme.accent, 0.7),
    color: '#ffffff',
  });
  const category = String(post.category || 'Tech').trim();
  const fontSize = category.length > 20 ? 20 : 24;
  drawPill(ctx, category, {
    x: W - PAD,
    y: 44,
    align: 'right',
    fontSize,
    paddingX: 20,
    paddingY: 11,
    bg: theme.accent,
    color: '#07111f',
  });
}

function drawFooter(ctx, post, theme, options) {
  const opts = options || {};
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, H - 96);
  ctx.lineTo(W - PAD, H - 96);
  ctx.stroke();

  ctx.font = `bold 25px ${FONT_STACK}`;
  ctx.fillStyle = 'rgba(255,255,255,0.82)';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText('@devexplain.tech', PAD, H - 56);

  ctx.font = `bold 24px ${FONT_STACK}`;
  ctx.fillStyle = rgba(theme.accent, 0.95);
  ctx.textAlign = 'right';
  const right =
    opts.page != null
      ? `${opts.page} / ${opts.total || 5}`
      : opts.rightText || (post.day ? `Day ${post.day}` : 'Save & Share');
  ctx.fillText(right, W - PAD, H - 56);
  ctx.restore();
}

function drawEyebrow(ctx, text, x, y, theme, options) {
  const opts = options || {};
  ctx.save();
  ctx.font = `bold 29px ${FONT_STACK}`;
  ctx.fillStyle = theme.accent;
  ctx.textAlign = opts.align || 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(String(text).toUpperCase(), x, y);
  ctx.restore();
}

function drawCard(ctx, x, y, w, h, options) {
  const opts = options || {};
  ctx.save();
  roundRectPath(ctx, x, y, w, h, opts.radius != null ? opts.radius : 36);
  ctx.fillStyle = opts.fill || 'rgba(7,12,24,0.58)';
  ctx.fill();
  if (opts.border) {
    ctx.strokeStyle = opts.border;
    ctx.lineWidth = opts.borderWidth || 2;
    ctx.stroke();
  }
  ctx.restore();
}

function stripExamplePrefix(text) {
  return String(text || '')
    .replace(/^\s*(real[- ]world\s+(example|context)|example)\s*:\s*/i, '')
    .trim();
}

function drawOptionCard(ctx, text, letter, x, y, w, h, theme) {
  drawCard(ctx, x, y, w, h, {
    radius: 26,
    fill: 'rgba(255,255,255,0.10)',
    border: 'rgba(255,255,255,0.18)',
  });
  // Letter badge
  const badge = 58;
  ctx.save();
  roundRectPath(ctx, x + 24, y + (h - badge) / 2, badge, badge, 16);
  ctx.fillStyle = theme.accent;
  ctx.fill();
  ctx.fillStyle = '#07111f';
  ctx.font = `bold 32px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(letter, x + 24 + badge / 2, y + h / 2 + 1);
  ctx.restore();

  const textX = x + 104;
  const maxWidth = w - 104 - 28;
  const layout = layoutFittedText(ctx, text, {
    maxWidth,
    maxHeight: 88,
    maxLines: 2,
    startSize: 32,
    minSize: 21,
    weight: 'bold',
    lineHeightRatio: 1.2,
  });
  const totalH = layout.lines.length * layout.lineHeight;
  drawTextLayout(ctx, layout, textX, y + (h - totalH) / 2, {
    color: '#ffffff',
    weight: 'bold',
  });
}

// ── Carousel slides ──────────────────────────────────────────────────────────

async function renderCarouselCover(post, aiBuffer) {
  const theme = getTheme(post.category);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const aiImage = await loadImageSafe(aiBuffer);

  paintBackground(ctx, W, H, theme, aiImage, { overlayTop: 0.4, overlayBottom: 0.92 });
  drawTopAccent(ctx, W, theme);
  drawHeader(ctx, post, theme);

  drawEyebrow(ctx, 'Explained Simply', PAD, 232, theme);

  const layout = layoutFittedText(ctx, post.headline, {
    maxWidth: W - PAD * 2,
    maxHeight: 560,
    maxLines: 4,
    startSize: 92,
    minSize: 54,
    weight: 'bold',
    lineHeightRatio: 1.16,
  });
  const endY = drawTextLayout(ctx, layout, PAD, 290, { color: '#ffffff' });

  // Accent underline
  ctx.save();
  ctx.fillStyle = theme.accent;
  roundRectPath(ctx, PAD, endY + 26, 150, 10, 5);
  ctx.fill();
  ctx.restore();

  // Swipe hint
  drawPill(ctx, 'Swipe to learn  →', {
    x: PAD,
    y: H - 206,
    fontSize: 30,
    paddingX: 30,
    paddingY: 16,
    bg: 'rgba(255,255,255,0.94)',
    color: '#0b1220',
  });

  drawFooter(ctx, post, theme, { page: 1, total: 5 });
  return canvas.toBuffer('image/jpeg', { quality: 0.92 });
}

async function renderCarouselTextSlide(post, aiBuffer, options) {
  const opts = options || {};
  const theme = getTheme(post.category);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const aiImage = await loadImageSafe(aiBuffer);

  paintBackground(ctx, W, H, theme, aiImage, { overlayTop: 0.72, overlayBottom: 0.94 });
  drawTopAccent(ctx, W, theme);
  drawHeader(ctx, post, theme);
  drawEyebrow(ctx, opts.eyebrow, PAD, 202, theme);

  const cardX = PAD;
  const cardY = 266;
  const cardW = W - PAD * 2;
  const cardH = 860;
  const isTakeaway = !!opts.takeaway;
  const body = String(opts.body || '').trim();

  if (isTakeaway) {
    drawCard(ctx, cardX, cardY, cardW, cardH, {
      radius: 44,
      fill: rgba(theme.accent, 0.15),
      border: rgba(theme.accent, 0.55),
      borderWidth: 3,
    });
    // Accent top bar inside card
    ctx.save();
    ctx.fillStyle = theme.accent;
    roundRectPath(ctx, cardX + 52, cardY + 56, 96, 10, 5);
    ctx.fill();
    ctx.font = `bold 26px ${FONT_STACK}`;
    ctx.fillStyle = rgba(theme.accent, 0.95);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('REMEMBER THIS', cardX + 52, cardY + 86);
    ctx.restore();

    const layout = layoutFittedText(ctx, body, {
      maxWidth: cardW - 104,
      maxHeight: 560,
      maxLines: 6,
      startSize: 68,
      minSize: 36,
      weight: 'bold',
      lineHeightRatio: 1.22,
    });
    drawTextLayout(ctx, layout, cardX + 52, cardY + 152, {
      color: '#ffffff',
      weight: 'bold',
    });

    drawPill(ctx, 'Save this for later', {
      x: cardX + cardW / 2,
      y: cardY + cardH - 112,
      align: 'center',
      fontSize: 28,
      paddingX: 30,
      paddingY: 14,
      bg: theme.accent,
      color: '#07111f',
    });
  } else if (opts.bodyPrefix) {
    // Example slide: accent bar on the left + body text
    drawCard(ctx, cardX, cardY, cardW, cardH, {
      radius: 40,
      fill: 'rgba(7,12,24,0.6)',
      border: 'rgba(255,255,255,0.14)',
      borderWidth: 2,
    });
    ctx.save();
    ctx.fillStyle = theme.accent;
    roundRectPath(ctx, cardX + 40, cardY + 80, 12, cardH - 160, 6);
    ctx.fill();
    ctx.restore();

    const cleanBody = stripExamplePrefix(body);
    const layout = layoutFittedText(ctx, cleanBody, {
      maxWidth: cardW - 40 - 12 - 40 - 64,
      maxHeight: cardH - 160,
      maxLines: 12,
      startSize: 48,
      minSize: 28,
      weight: 'bold',
      lineHeightRatio: 1.34,
    });
    const totalH = layout.lines.length * layout.lineHeight;
    const areaTop = cardY + 60;
    const areaBottom = cardY + cardH - 60;
    const textY = areaTop + Math.max(0, (areaBottom - areaTop - totalH) / 2);
    drawTextLayout(ctx, layout, cardX + 40 + 12 + 44, textY, {
      color: '#ffffff',
      weight: 'bold',
    });
  } else {
    // Concept slide: centered text card
    drawCard(ctx, cardX, cardY, cardW, cardH, {
      radius: 40,
      fill: 'rgba(7,12,24,0.6)',
      border: 'rgba(255,255,255,0.14)',
      borderWidth: 2,
    });
    // Accent quote mark
    ctx.save();
    ctx.font = `bold 150px ${FONT_STACK}`;
    ctx.fillStyle = rgba(theme.accent, 0.55);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('“', cardX + 40, cardY + 12);
    ctx.restore();

    const layout = layoutFittedText(ctx, body, {
      maxWidth: cardW - 112,
      maxHeight: cardH - 220,
      maxLines: 10,
      startSize: 56,
      minSize: 30,
      weight: 'bold',
      lineHeightRatio: 1.32,
    });
    const totalH = layout.lines.length * layout.lineHeight;
    const areaTop = cardY + 130;
    const areaBottom = cardY + cardH - 40;
    const textY = areaTop + Math.max(0, (areaBottom - areaTop - totalH) / 2);
    drawTextLayout(ctx, layout, cardX + 56, textY, {
      color: '#ffffff',
      weight: 'bold',
    });
  }

  drawFooter(ctx, post, theme, { page: opts.page, total: 5 });
  return canvas.toBuffer('image/jpeg', { quality: 0.92 });
}

async function renderCarouselCta(post, aiBuffer) {
  const theme = getTheme(post.category);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const aiImage = await loadImageSafe(aiBuffer);

  paintBackground(ctx, W, H, theme, aiImage, { overlayTop: 0.68, overlayBottom: 0.93 });
  drawTopAccent(ctx, W, theme);
  drawHeader(ctx, post, theme);
  drawEyebrow(ctx, 'Keep Learning', PAD, 220, theme);

  const heading = layoutFittedText(ctx, 'Want more IT concepts explained simply?', {
    maxWidth: W - PAD * 2,
    maxHeight: 300,
    maxLines: 3,
    startSize: 72,
    minSize: 46,
    weight: 'bold',
    lineHeightRatio: 1.16,
  });
  drawTextLayout(ctx, heading, PAD, 284, { color: '#ffffff', weight: 'bold' });

  const rows = [
    'Save this post for later',
    'Share it with a dev friend',
    'Follow @devexplain.tech for daily concepts',
  ];
  const rowX = PAD;
  const rowW = W - PAD * 2;
  const rowH = 108;
  const gap = 20;
  let rowY = 640;

  for (const row of rows) {
    drawCard(ctx, rowX, rowY, rowW, rowH, {
      radius: 28,
      fill: 'rgba(255,255,255,0.10)',
      border: 'rgba(255,255,255,0.17)',
    });
    // Check circle
    ctx.save();
    ctx.beginPath();
    ctx.arc(rowX + 58, rowY + rowH / 2, 28, 0, Math.PI * 2);
    ctx.fillStyle = theme.accent;
    ctx.fill();
    ctx.fillStyle = '#07111f';
    ctx.font = `bold 34px ${FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('✓', rowX + 58, rowY + rowH / 2 + 2);
    ctx.restore();

    const layout = layoutFittedText(ctx, row, {
      maxWidth: rowW - 130,
      maxHeight: 74,
      maxLines: 2,
      startSize: 33,
      minSize: 24,
      weight: 'bold',
      lineHeightRatio: 1.2,
    });
    const totalH = layout.lines.length * layout.lineHeight;
    drawTextLayout(ctx, layout, rowX + 106, rowY + (rowH - totalH) / 2, {
      color: '#ffffff',
      weight: 'bold',
    });
    rowY += rowH + gap;
  }

  drawPill(ctx, 'Follow @devexplain.tech', {
    x: W / 2,
    y: Math.max(rowY + 24, H - 262),
    align: 'center',
    fontSize: 32,
    paddingX: 36,
    paddingY: 18,
    bg: theme.accent,
    color: '#07111f',
  });

  drawFooter(ctx, post, theme, { page: 5, total: 5 });
  return canvas.toBuffer('image/jpeg', { quality: 0.92 });
}

/**
 * Render all 5 carousel slides.
 * @param {object} post plan post (slot 1)
 * @param {Array<Buffer|null>} aiBuffers up to 5 AI background buffers
 * @returns {Promise<Buffer[]>}
 */
async function renderCarouselSlides(post, aiBuffers) {
  const ai = Array.isArray(aiBuffers) ? aiBuffers : [];
  return [
    await renderCarouselCover(post, ai[0]),
    await renderCarouselTextSlide(post, ai[1], {
      page: 2,
      eyebrow: 'The Concept',
      body: post.explanation,
    }),
    await renderCarouselTextSlide(post, ai[2], {
      page: 3,
      eyebrow: 'Real-World Example',
      body: stripExamplePrefix(post.realWorldExample),
      bodyPrefix: true,
    }),
    await renderCarouselTextSlide(post, ai[3], {
      page: 4,
      eyebrow: 'Key Takeaway',
      body: post.keyTakeaway,
      takeaway: true,
    }),
    await renderCarouselCta(post, ai[4]),
  ];
}

// ── Single image card ────────────────────────────────────────────────────────

async function renderSingleImage(post, aiBuffer) {
  const theme = getTheme(post.category);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const aiImage = await loadImageSafe(aiBuffer);

  paintBackground(ctx, W, H, theme, aiImage, { overlayTop: 0.62, overlayBottom: 0.93 });
  drawTopAccent(ctx, W, theme);
  drawHeader(ctx, post, theme);

  const titleLayout = layoutFittedText(ctx, post.headline, {
    maxWidth: W - PAD * 2,
    maxHeight: 246,
    maxLines: 3,
    startSize: 60,
    minSize: 38,
    weight: 'bold',
    lineHeightRatio: 1.16,
  });
  const titleEndY = drawTextLayout(ctx, titleLayout, PAD, 180, {
    color: '#ffffff',
    weight: 'bold',
  });

  // Small accent line under the headline
  ctx.save();
  ctx.fillStyle = theme.accent;
  roundRectPath(ctx, PAD, titleEndY + 16, 110, 8, 4);
  ctx.fill();
  ctx.restore();

  const blocksTop = titleEndY + 50;
  const blocksBottom = 1206;
  const gap = 20;
  const blockH = Math.floor((blocksBottom - blocksTop - gap * 2) / 3);
  const blocks = [
    { label: 'THE CONCEPT', body: post.explanation, accent: false },
    { label: 'REAL-WORLD EXAMPLE', body: stripExamplePrefix(post.realWorldExample), accent: false },
    { label: 'KEY TAKEAWAY', body: post.keyTakeaway, accent: true },
  ];

  let y = blocksTop;
  for (const block of blocks) {
    drawCard(ctx, PAD, y, W - PAD * 2, blockH, {
      radius: 30,
      fill: block.accent ? rgba(theme.accent, 0.15) : 'rgba(7,12,24,0.62)',
      border: block.accent ? rgba(theme.accent, 0.5) : 'rgba(255,255,255,0.14)',
      borderWidth: 2,
    });
    ctx.save();
    ctx.font = `bold 23px ${FONT_STACK}`;
    ctx.fillStyle = theme.accent;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(block.label, PAD + 34, y + 24);
    ctx.restore();

    const bodyLayout = layoutFittedText(ctx, block.body, {
      maxWidth: W - PAD * 2 - 68,
      maxHeight: blockH - 86,
      maxLines: 8,
      startSize: 33,
      minSize: 21,
      weight: 'bold',
      lineHeightRatio: 1.28,
    });
    drawTextLayout(ctx, bodyLayout, PAD + 34, y + 62, {
      color: '#ffffff',
      weight: 'bold',
    });
    y += blockH + gap;
  }

  drawFooter(ctx, post, theme, { rightText: 'Save & Share' });
  return canvas.toBuffer('image/jpeg', { quality: 0.92 });
}

// ── Quiz card ────────────────────────────────────────────────────────────────

async function renderQuizImage(post, aiBuffer) {
  const theme = getTheme(post.category);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const aiImage = await loadImageSafe(aiBuffer);

  paintBackground(ctx, W, H, theme, aiImage, { overlayTop: 0.74, overlayBottom: 0.95 });
  drawTopAccent(ctx, W, theme);
  drawHeader(ctx, post, theme);

  drawEyebrow(ctx, `Daily Quiz  •  Day ${post.day || ''}`, PAD, 196, theme);

  const quiz = post.quiz || {};
  const question = String(quiz.question || `Quick quiz: ${post.headline}`).trim();
  const options = Array.isArray(quiz.options) ? quiz.options.slice(0, 4) : [];

  const qLayout = layoutFittedText(ctx, question, {
    maxWidth: W - PAD * 2,
    maxHeight: 330,
    maxLines: 5,
    startSize: 58,
    minSize: 34,
    weight: 'bold',
    lineHeightRatio: 1.22,
  });
  const qEndY = drawTextLayout(ctx, qLayout, PAD, 256, {
    color: '#ffffff',
    weight: 'bold',
  });

  const optW = W - PAD * 2;
  const optH = 106;
  const optGap = 16;
  let optY = Math.min(Math.max(qEndY + 34, 598), 634);
  const letters = ['A', 'B', 'C', 'D'];
  for (let i = 0; i < 4; i++) {
    drawOptionCard(
      ctx,
      String(options[i] || '—'),
      letters[i],
      PAD,
      optY,
      optW,
      optH,
      theme
    );
    optY += optH + optGap;
  }

  drawPill(ctx, 'Comment your answer below', {
    x: W / 2,
    y: Math.min(optY + 34, H - 196),
    align: 'center',
    fontSize: 29,
    paddingX: 34,
    paddingY: 16,
    bg: theme.accent,
    color: '#07111f',
  });

  drawFooter(ctx, post, theme, { rightText: 'A / B / C / D' });
  return canvas.toBuffer('image/jpeg', { quality: 0.92 });
}

/**
 * Render the images for a plan post.
 * @param {object} post plan post
 * @param {Array<Buffer|null>} aiBuffers AI backgrounds (5 for carousel, 1 otherwise)
 * @returns {Promise<{ kind: 'carousel'|'single'|'quiz', images: Buffer[] }>}
 */
async function renderPost(post, aiBuffers) {
  const slot = Number(post.slot);
  const type = String(post.postType || '').toLowerCase();
  if (slot === 1 || type.includes('carousel')) {
    return { kind: 'carousel', images: await renderCarouselSlides(post, aiBuffers) };
  }
  if (slot === 3 || type.includes('quiz')) {
    return { kind: 'quiz', images: [await renderQuizImage(post, aiBuffers && aiBuffers[0])] };
  }
  return { kind: 'single', images: [await renderSingleImage(post, aiBuffers && aiBuffers[0])] };
}

module.exports = {
  renderCarouselSlides,
  renderSingleImage,
  renderQuizImage,
  renderPost,
  INSTAGRAM_IMAGE_SIZE: { width: W, height: H },
};
