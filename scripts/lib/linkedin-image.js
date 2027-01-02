/**
 * LinkedIn branded card renderer (1200x627).
 *
 * AI illustration (if available) is used as the background and the article
 * title/summary are drawn on top with node-canvas, so the image is unique per
 * article and the text is always crisp.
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

const W = 1200;
const H = 627;
const PAD = 54;

/**
 * @param {{ article: object, aiBuffer?: Buffer|null }} input
 * @returns {Promise<Buffer>} JPEG buffer
 */
async function renderLinkedInCard(input) {
  const { article, aiBuffer } = input || {};
  const theme = getTheme(article && article.categoryName);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  const aiImage = await loadImageSafe(aiBuffer);
  paintBackground(ctx, W, H, theme, aiImage, { overlayTop: 0.52, overlayBottom: 0.86 });

  // Extra left-to-right darkening so the text block on the left is readable.
  const horizontal = ctx.createLinearGradient(0, 0, W, 0);
  horizontal.addColorStop(0, rgba(theme.from, 0.9));
  horizontal.addColorStop(0.62, rgba(theme.from, 0.55));
  horizontal.addColorStop(1, rgba(theme.from, 0.18));
  ctx.fillStyle = horizontal;
  ctx.fillRect(0, 0, W, H);

  drawTopAccent(ctx, W, theme);

  // ── Top row: brand + category ────────────────────────────────────────────
  const brand = drawPill(ctx, 'devExplain', {
    x: PAD,
    y: 42,
    fontSize: 24,
    paddingX: 22,
    paddingY: 10,
    bg: 'rgba(255,255,255,0.14)',
    border: rgba(theme.accent, 0.65),
    color: '#ffffff',
  });
  const category = String((article && article.categoryName) || 'Tech').trim();
  drawPill(ctx, category, {
    x: W - PAD,
    y: 42,
    align: 'right',
    fontSize: 22,
    paddingX: 20,
    paddingY: 10,
    bg: theme.accent,
    color: '#07111f',
  });

  // Small kicker next to the brand pill.
  ctx.save();
  ctx.font = `bold 22px ${FONT_STACK}`;
  ctx.fillStyle = rgba(theme.accent, 0.95);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('NEW ARTICLE', PAD + brand.width + 22, 42 + brand.height / 2 + 1);
  ctx.restore();

  // ── Headline ─────────────────────────────────────────────────────────────
  const title = String((article && article.title) || 'Untitled article').trim();
  const titleLayout = layoutFittedText(ctx, title, {
    maxWidth: W - PAD * 2 - 60,
    maxHeight: 232,
    maxLines: 3,
    startSize: 58,
    minSize: 34,
    weight: 'bold',
    lineHeightRatio: 1.18,
  });
  const titleEndY = drawTextLayout(ctx, titleLayout, PAD, 122, { color: '#ffffff' });

  // Accent underline
  ctx.fillStyle = theme.accent;
  roundRectPath(ctx, PAD, titleEndY + 16, 120, 7, 4);
  ctx.fill();

  // ── Insight / summary ────────────────────────────────────────────────────
  const keyPoint =
    (article && Array.isArray(article.keyPoints) && article.keyPoints[0]) ||
    (article && article.summary) ||
    'A key concept explained simply.';
  const summaryLayout = layoutFittedText(ctx, keyPoint, {
    maxWidth: W - PAD * 2 - 160,
    maxHeight: 84,
    maxLines: 2,
    startSize: 27,
    minSize: 20,
    weight: 'normal',
    lineHeightRatio: 1.35,
  });
  drawTextLayout(ctx, summaryLayout, PAD, titleEndY + 40, {
    color: 'rgba(255,255,255,0.9)',
    weight: 'normal',
  });

  // ── Bottom row ───────────────────────────────────────────────────────────
  drawPill(ctx, 'Read the full article  →', {
    x: PAD,
    y: H - 78,
    fontSize: 23,
    paddingX: 24,
    paddingY: 12,
    bg: 'rgba(255,255,255,0.94)',
    color: '#0b1220',
  });
  ctx.save();
  ctx.font = `normal 20px ${FONT_STACK}`;
  ctx.fillStyle = 'rgba(255,255,255,0.62)';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText('ai-article-publisher.vercel.app', W - PAD, H - 78 + 24);
  ctx.restore();

  return canvas.toBuffer('image/jpeg', { quality: 0.92 });
}

module.exports = { renderLinkedInCard, LINKEDIN_IMAGE_SIZE: { width: W, height: H } };
