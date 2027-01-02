/**
 * Shared node-canvas helpers for devExplain social images (LinkedIn + Instagram).
 *
 * Canvas is only used for crisp text/layout; AI illustrations (if any) are
 * drawn underneath as a cover-cropped background.
 */

'use strict';

const canvasModule = require('canvas');
const { createCanvas, loadImage } = canvasModule.default ?? canvasModule;

const FONT_STACK = '"DejaVu Sans", "Noto Sans", Arial, Helvetica, sans-serif';
const FONT_STACK_MONO = '"DejaVu Sans Mono", Consolas, monospace';

/** Category palettes shared by Instagram + LinkedIn renderers. */
const CATEGORY_THEMES = {
  'IT Fundamentals': { from: '#0b1f3a', to: '#123a6b', accent: '#38bdf8', accent2: '#818cf8' },
  'Networking': { from: '#042f2e', to: '#0f5f56', accent: '#2dd4bf', accent2: '#34d399' },
  'Programming': { from: '#1e1b4b', to: '#3b1d7a', accent: '#a78bfa', accent2: '#f472b6' },
  'Databases': { from: '#3b1a05', to: '#7c2d12', accent: '#fb923c', accent2: '#fbbf24' },
  'Cloud Computing': { from: '#0c2a4a', to: '#164e63', accent: '#38bdf8', accent2: '#e0f2fe' },
  'DevOps': { from: '#052e16', to: '#14532d', accent: '#4ade80', accent2: '#a3e635' },
  'APIs': { from: '#2e1065', to: '#831843', accent: '#e879f9', accent2: '#fb7185' },
  'Cybersecurity': { from: '#1f0a0a', to: '#7f1d1d', accent: '#f87171', accent2: '#fca5a5' },
  'System Design': { from: '#1e1b4b', to: '#312e81', accent: '#818cf8', accent2: '#c084fc' },
  'AI & ML': { from: '#2e1065', to: '#581c87', accent: '#c084fc', accent2: '#f0abfc' },
  'AI & Data': { from: '#2e1065', to: '#581c87', accent: '#c084fc', accent2: '#f0abfc' },
  'Automation': { from: '#083344', to: '#0e7490', accent: '#22d3ee', accent2: '#fdba74' },
  'Software Architecture': { from: '#1e293b', to: '#334155', accent: '#facc15', accent2: '#93c5fd' },
  'Real-World Engineering': { from: '#134e4a', to: '#0f766e', accent: '#fbbf24', accent2: '#5eead4' },
  'CCAIP': { from: '#0b1f3a', to: '#0e4f5c', accent: '#38bdf8', accent2: '#2dd4bf' },
  'Contact Center AI': { from: '#0b1f3a', to: '#0e4f5c', accent: '#38bdf8', accent2: '#2dd4bf' },
  'Dialogflow CX': { from: '#1e1b4b', to: '#312e81', accent: '#818cf8', accent2: '#38bdf8' },
  'Conversational Agents Playbook': { from: '#2e1065', to: '#4c1d95', accent: '#c084fc', accent2: '#f0abfc' },
  'Customer Effort Score': { from: '#052e16', to: '#14532d', accent: '#4ade80', accent2: '#a3e635' },
};

const DEFAULT_THEME = { from: '#0b1220', to: '#1e293b', accent: '#38bdf8', accent2: '#a78bfa' };

function getTheme(category) {
  return CATEGORY_THEMES[String(category || '').trim()] || DEFAULT_THEME;
}

function hexToRgb(hex) {
  let h = String(hex || '#000000').replace('#', '').trim();
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (h.length !== 6) return { r: 0, g: 0, b: 0 };
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

/** hex + alpha -> rgba() string */
function rgba(hex, alpha) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Mix two hex colours (t 0..1 towards second). */
function mixHex(a, b, t) {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const c = (x, y) => Math.round(x + (y - x) * t);
  return `rgb(${c(ca.r, cb.r)}, ${c(ca.g, cb.g)}, ${c(ca.b, cb.b)})`;
}

/** Rounded-rectangle path (works on every canvas version). */
function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(Number(r) || 0, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

/** Wrap `text` into lines that fit `maxWidth` with the ctx's current font. */
function wrapLines(ctx, text, maxWidth) {
  const paragraphs = String(text == null ? '' : text).replace(/\r/g, '').split('\n');
  const lines = [];
  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      if (paragraphs.length > 1) lines.push('');
      continue;
    }
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width <= maxWidth || !line) {
        // Break a single word that is wider than maxWidth.
        if (!line && ctx.measureText(word).width > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          line = chunk;
        } else {
          line = test;
        }
      } else {
        lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

/**
 * Find the largest font size (startSize -> minSize) so the text fits within
 * maxLines and maxHeight. Returns { fontSize, lineHeight, lines }.
 * At minSize the lines are truncated with an ellipsis if still too long.
 */
function layoutFittedText(ctx, text, options) {
  const opts = options || {};
  const maxWidth = opts.maxWidth;
  const maxHeight = opts.maxHeight || Infinity;
  const maxLines = opts.maxLines || 99;
  const startSize = opts.startSize || 56;
  const minSize = Math.min(opts.minSize || 20, startSize);
  const weight = opts.weight || 'bold';
  const family = opts.family || FONT_STACK;
  const ratio = opts.lineHeightRatio || 1.22;

  for (let size = startSize; size >= minSize; size -= 2) {
    ctx.font = `${weight} ${size}px ${family}`;
    const lines = wrapLines(ctx, text, maxWidth);
    const lineHeight = Math.round(size * ratio);
    if (lines.length <= maxLines && lines.length * lineHeight <= maxHeight) {
      return { fontSize: size, lineHeight, lines };
    }
  }

  ctx.font = `${weight} ${minSize}px ${family}`;
  const lineHeight = Math.round(minSize * ratio);
  const allowed = Math.max(1, Math.min(maxLines, Math.floor(maxHeight / lineHeight)));
  let lines = wrapLines(ctx, text, maxWidth);
  if (lines.length > allowed) {
    lines = lines.slice(0, allowed);
    let last = lines[allowed - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
      last = last.slice(0, -1);
    }
    lines[allowed - 1] = `${last.replace(/[\s,.;:]+$/g, '')}…`;
  }
  if (lines.length === 0) lines = [''];
  return { fontSize: minSize, lineHeight, lines };
}

/** Draw a layout from layoutFittedText. `y` is the top edge. */
function drawTextLayout(ctx, layout, x, y, options) {
  const opts = options || {};
  const align = opts.align || 'left';
  const color = opts.color || '#ffffff';
  ctx.save();
  ctx.font = `${opts.weight || 'bold'} ${layout.fontSize}px ${opts.family || FONT_STACK}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'top';
  layout.lines.forEach((line, i) => {
    ctx.fillText(line, x, y + i * layout.lineHeight);
  });
  ctx.restore();
  return y + layout.lines.length * layout.lineHeight;
}

/** Draw a rounded label/pill. Returns { width, height }. */
function drawPill(ctx, text, options) {
  const opts = options || {};
  const fontSize = opts.fontSize || 26;
  const weight = opts.weight || 'bold';
  const family = opts.family || FONT_STACK;
  const padX = opts.paddingX != null ? opts.paddingX : 24;
  const padY = opts.paddingY != null ? opts.paddingY : 12;
  ctx.save();
  ctx.font = `${weight} ${fontSize}px ${family}`;
  const textWidth = ctx.measureText(text).width;
  const width = Math.ceil(textWidth + padX * 2);
  const height = Math.ceil(fontSize + padY * 2);
  let x = opts.x != null ? opts.x : 0;
  const y = opts.y != null ? opts.y : 0;
  if (opts.align === 'right') x -= width;
  if (opts.align === 'center') x -= width / 2;
  if (opts.bg) {
    ctx.fillStyle = opts.bg;
    roundRectPath(ctx, x, y, width, height, opts.radius != null ? opts.radius : height / 2);
    ctx.fill();
  }
  if (opts.border) {
    ctx.strokeStyle = opts.border;
    ctx.lineWidth = opts.borderWidth || 2;
    roundRectPath(ctx, x, y, width, height, opts.radius != null ? opts.radius : height / 2);
    ctx.stroke();
  }
  ctx.fillStyle = opts.color || '#ffffff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + padX, y + height / 2 + 1);
  ctx.restore();
  return { width, height, x, y };
}

/** Load a Buffer/Uint8Array into a canvas Image. Returns null on failure. */
async function loadImageSafe(buffer) {
  if (!buffer || buffer.length < 100) return null;
  try {
    return await loadImage(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer));
  } catch (err) {
    console.warn('[canvas] could not decode AI background:', String((err && err.message) || err).slice(0, 120));
    return null;
  }
}

/**
 * Draw image covering the whole canvas (center-cropped).
 * `zoom` > 1 crops a small border (also removes edge watermarks from free
 * image providers).
 */
function drawCoverImage(ctx, img, x, y, w, h, zoom) {
  if (!img || !img.width || !img.height) return false;
  const z = Math.max(1, Number(zoom) || 1.1);
  const scale = Math.max(w / img.width, h / img.height) * z;
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  return true;
}

/**
 * Paint the base background: AI illustration (cover, dimmed) if provided,
 * otherwise a category gradient with subtle grid + glow circles.
 */
function paintBackground(ctx, W, H, theme, aiImage, options) {
  const opts = options || {};
  const overlayTop = opts.overlayTop != null ? opts.overlayTop : 0.55;
  const overlayBottom = opts.overlayBottom != null ? opts.overlayBottom : 0.88;

  if (aiImage) {
    ctx.fillStyle = theme.from;
    ctx.fillRect(0, 0, W, H);
    drawCoverImage(ctx, aiImage, 0, 0, W, H, 1.12);
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, rgba(theme.from, overlayTop));
    grad.addColorStop(0.45, rgba(theme.from, Math.min(0.95, overlayBottom - 0.08)));
    grad.addColorStop(1, rgba(theme.to, overlayBottom));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
  } else {
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, theme.from);
    grad.addColorStop(1, theme.to);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
  }

  // Subtle grid (always, very light)
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.035)';
  ctx.lineWidth = 1;
  const step = Math.round(W / 18);
  for (let x = 0; x <= W; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let y = 0; y <= H; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  ctx.restore();

  // Soft glow circles (stronger when there is no AI image)
  const glowAlpha = aiImage ? 0.1 : 0.16;
  ctx.save();
  const glow1 = ctx.createRadialGradient(W * 0.88, H * 0.08, 10, W * 0.88, H * 0.08, W * 0.75);
  glow1.addColorStop(0, rgba(theme.accent, glowAlpha + 0.1));
  glow1.addColorStop(1, rgba(theme.accent, 0));
  ctx.fillStyle = glow1;
  ctx.fillRect(0, 0, W, H);
  const glow2 = ctx.createRadialGradient(W * 0.05, H * 0.96, 10, W * 0.05, H * 0.96, W * 0.7);
  glow2.addColorStop(0, rgba(theme.accent2, glowAlpha));
  glow2.addColorStop(1, rgba(theme.accent2, 0));
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

/** Top accent bar (gradient from accent to accent2). */
function drawTopAccent(ctx, W, theme) {
  const bar = ctx.createLinearGradient(0, 0, W, 0);
  bar.addColorStop(0, theme.accent);
  bar.addColorStop(1, theme.accent2);
  ctx.fillStyle = bar;
  ctx.fillRect(0, 0, W, 10);
}

module.exports = {
  createCanvas,
  loadImage,
  FONT_STACK,
  FONT_STACK_MONO,
  CATEGORY_THEMES,
  DEFAULT_THEME,
  getTheme,
  hexToRgb,
  rgba,
  mixHex,
  roundRectPath,
  wrapLines,
  layoutFittedText,
  drawTextLayout,
  drawPill,
  loadImageSafe,
  drawCoverImage,
  paintBackground,
  drawTopAccent,
};
