/**
 * Import the 90-day Instagram content CSV into data/instagram-plan.json.
 *
 *   CSV rows (2 per day: Carousel + Single Image)  ->  270 plan rows
 *   + 1 Quiz row per day (slot 3), generated from the day's topic.
 *
 * Cleanups applied from the CSV:
 *   - "??" in captions (lost emoji)        -> "💡"
 *   - invalid hashtag "#AI&Data"           -> "#AIData"
 *
 * Quiz rows:
 *   - If GEMINI_API_KEY is available (and --no-ai is not passed), quizzes are
 *     generated with Gemini in batches of 10 days.
 *   - Otherwise (or if AI fails) a deterministic quiz is built from the same
 *     category's key takeaways, so the plan is always complete.
 *
 * Usage:
 *   node scripts/import-instagram-plan.js
 *   node scripts/import-instagram-plan.js --no-ai
 *   node scripts/import-instagram-plan.js --csv <path> --out <path>
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
try {
  require('dotenv').config({ path: '.env.local' });
} catch {
  // dotenv is optional when env vars are already set
}

const ROOT = process.cwd();
const DEFAULT_CSV = path.join(ROOT, 'data', 'devExplain_90_Day_Instagram_Content.csv');
const DEFAULT_OUT = path.join(ROOT, 'data', 'instagram-plan.json');

const BASE_HASHTAGS = [
  '#devExplain',
  '#ITKnowledge',
  '#TechExplained',
  '#SoftwareEngineering',
  '#Technology',
  '#ITProfessionals',
];

const CATEGORY_TAG = {
  'IT Fundamentals': '#ITFundamentals',
  'Networking': '#Networking',
  'Programming': '#Programming',
  'Databases': '#Databases',
  'Cloud Computing': '#CloudComputing',
  'DevOps': '#DevOps',
  'Cybersecurity': '#Cybersecurity',
  'AI & Data': '#AIData',
};

function parseArgs(argv) {
  const args = { csv: DEFAULT_CSV, out: DEFAULT_OUT, ai: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--csv') args.csv = path.resolve(argv[++i]);
    else if (a === '--out') args.out = path.resolve(argv[++i]);
    else if (a === '--no-ai') args.ai = false;
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/import-instagram-plan.js [--csv file] [--out file] [--no-ai]');
      process.exit(0);
    }
  }
  return args;
}

/** Minimal RFC-4180-ish CSV parser (quoted fields, escaped quotes, CRLF). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const src = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    if (row.length > 1 || row[0] !== '') rows.push(row);
  }
  if (rows.length === 0) return [];
  const header = rows.shift().map((h) => h.trim());
  return rows.map((cols) => {
    const obj = {};
    header.forEach((key, idx) => {
      obj[key] = String(cols[idx] == null ? '' : cols[idx]).trim();
    });
    return obj;
  });
}

function cleanText(value) {
  return String(value == null ? '' : value)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+$/gm, '')
    .trim();
}

function cleanCaption(value) {
  return cleanText(value)
    .replace(/\?\?/g, '💡')
    .replace(/#AI&Data\b/g, '#AIData');
}

function cleanHashtags(value) {
  const seen = new Set();
  const tokens = cleanText(value)
    .split(/\s+/)
    .map((t) => t.replace(/[^#A-Za-z0-9_]/g, ''))
    .map((t) => (t && !t.startsWith('#') ? `#${t}` : t))
    .filter((t) => t.length > 1);
  const out = [];
  for (const token of tokens) {
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(token);
  }
  if (out.length === 0) return [...BASE_HASHTAGS].join(' ');
  return out.join(' ');
}

function quizPostIdFor(dayPost) {
  const base = String(dayPost.postId || '').replace(/-\d+$/, '');
  return `${base}-3`;
}

// ── Quiz builders ────────────────────────────────────────────────────────────

function buildQuizCaption(day, category, quiz) {
  const letters = ['A', 'B', 'C', 'D'];
  const options = quiz.options.map((opt, i) => `${letters[i]}. ${opt}`).join('\n');
  return [
    `🧠 Daily IT Quiz — Day ${day} (${category})`,
    '',
    quiz.question,
    '',
    options,
    '',
    '💬 Drop your answer (A/B/C/D) in the comments!',
    '🔁 Follow @devExplain for daily IT concepts, explained simply.',
  ].join('\n');
}

/**
 * Deterministic fallback quiz: "Which key takeaway belongs to today's topic?"
 * Correct = today's takeaway; distractors = other takeaways from the same category.
 */
function buildFallbackQuiz(dayPost, allSlot1) {
  const correct = cleanText(dayPost.keyTakeaway);
  const sameCategory = allSlot1.filter(
    (p) => p.category === dayPost.category && p.postId !== dayPost.postId
  );
  const others = sameCategory.length >= 3 ? sameCategory : allSlot1.filter((p) => p.postId !== dayPost.postId);
  const pool = [];
  const seen = new Set([correct.toLowerCase()]);
  for (const p of others) {
    const t = cleanText(p.keyTakeaway);
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      pool.push(t);
    }
  }
  const distractors = [];
  if (pool.length > 0) {
    const start = (Number(dayPost.day) * 7 + 3) % pool.length;
    for (let i = 0; i < pool.length && distractors.length < 3; i++) {
      distractors.push(pool[(start + i) % pool.length]);
    }
  }
  while (distractors.length < 3) {
    distractors.push(`None of the other options describes ${dayPost.headline}`);
  }
  const answerIndex = (Number(dayPost.day) * 3 + 1) % 4;
  const options = [];
  let d = 0;
  for (let i = 0; i < 4; i++) {
    if (i === answerIndex) options.push(correct);
    else options.push(distractors[d++]);
  }
  return {
    question: `Which of these is the key takeaway of "${dayPost.headline}"?`,
    options,
    answerIndex,
    answerText: options[answerIndex],
    explanation: `${dayPost.headline}: ${correct}`,
    source: 'fallback',
  };
}

function normalizeQuiz(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const question = cleanText(raw.question);
  if (!question) return null;
  let options = Array.isArray(raw.options) ? raw.options : [];
  options = options
    .map((o) => cleanText(typeof o === 'string' ? o : o && (o.text || o.label)))
    .map((o) => o.replace(/^[A-D][.)]\s*/i, '').trim())
    .filter(Boolean);
  if (options.length !== 4) return null;
  if (new Set(options.map((o) => o.toLowerCase())).size !== 4) return null;

  let answerIndex = raw.answerIndex;
  if (answerIndex == null && raw.answer != null) {
    if (typeof raw.answer === 'number') answerIndex = raw.answer;
    else {
      const letter = String(raw.answer).trim().toUpperCase().charAt(0);
      answerIndex = ['A', 'B', 'C', 'D'].indexOf(letter);
      if (answerIndex < 0 && raw.answerText) {
        answerIndex = options.findIndex(
          (o) => o.toLowerCase() === cleanText(raw.answerText).toLowerCase()
        );
      }
    }
  }
  answerIndex = Number(answerIndex);
  if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex > 3) return null;
  return {
    question,
    options,
    answerIndex,
    answerText: options[answerIndex],
    explanation: cleanText(raw.explanation) || `The correct answer is ${options[answerIndex]}.`,
    source: 'gemini',
  };
}

async function generateQuizzesWithGemini(days) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return new Map();
  let GoogleGenAI;
  try {
    ({ GoogleGenAI } = await import('@google/genai'));
  } catch (err) {
    console.warn(`[quiz-ai] @google/genai unavailable: ${err.message}`);
    return new Map();
  }
  const ai = new GoogleGenAI({ apiKey });
  const model =
    process.env.INSTAGRAM_QUIZ_MODEL ||
    process.env.INSTAGRAM_GEMINI_MODEL ||
    'gemini-2.5-flash-lite';
  const results = new Map();
  const CHUNK = 10;

  for (let start = 0; start < days.length; start += CHUNK) {
    const chunk = days.slice(start, start + CHUNK);
    const input = chunk.map((d) => ({
      postId: quizPostIdFor(d),
      category: d.category,
      headline: d.headline,
      explanation: d.explanation,
      realWorldExample: d.realWorldExample,
      keyTakeaway: d.keyTakeaway,
    }));
    const prompt = `You are an IT educator creating multiple-choice quiz questions for Instagram (audience: software developers, DevOps, cloud, QA, data, cybersecurity, AI/ML — freshers to experienced).

For EACH topic below, write ONE quiz question that tests understanding of the given explanation/takeaway.
Rules:
- Question must be answerable from the provided explanation/takeaway only.
- Exactly 4 options, short (max ~90 characters each), clearly one correct answer, 3 plausible but wrong distractors.
- Do NOT prefix options with A/B/C/D.
- Vary the correct answer position.
- "explanation" is a 1-2 sentence explanation of why the correct answer is right.
- Return ONLY valid JSON (no markdown fences) in this exact shape:
{"quizzes":[{"postId":"DE-001-3","question":"...","options":["...","...","...","..."],"answerIndex":0,"explanation":"..."}]}

Topics:
${JSON.stringify(input, null, 2)}`;

    try {
      const response = await ai.models.generateContent({ model, contents: prompt });
      const text = String(response.text || '')
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```\s*$/i, '')
        .trim();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        const match = text.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
        parsed = match ? JSON.parse(match[0]) : null;
      }
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray(parsed.quizzes)
          ? parsed.quizzes
          : [];
      const byId = new Map(list.map((q) => [String(q && q.postId), q]));
      chunk.forEach((d, idx) => {
        const id = quizPostIdFor(d);
        const raw = byId.get(id) || list[idx];
        const quiz = normalizeQuiz(raw);
        if (quiz) results.set(id, quiz);
      });
      console.log(
        `[quiz-ai] batch ${start / CHUNK + 1}: ${chunk.length - chunk.filter((d) => !results.has(quizPostIdFor(d))).length}/${chunk.length} quizzes generated`
      );
    } catch (err) {
      console.warn(
        `[quiz-ai] batch ${start / CHUNK + 1} failed: ${String((err && err.message) || err).slice(0, 160)}`
      );
    }
  }
  return results;
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.csv)) {
    throw new Error(`CSV not found: ${args.csv}`);
  }
  const csvText = fs.readFileSync(args.csv, 'utf8');
  const rows = parseCsv(csvText);
  if (rows.length === 0) throw new Error('CSV has no data rows');

  // Reuse existing Gemini-generated quizzes on re-import (unless --no-ai? still reuse).
  let existingQuizzes = new Map();
  try {
    const existing = JSON.parse(fs.readFileSync(args.out, 'utf8'));
    if (existing && Array.isArray(existing.posts)) {
      for (const p of existing.posts) {
        if (p && p.quiz && p.quiz.source === 'gemini' && p.postId) {
          existingQuizzes.set(p.postId, p.quiz);
        }
      }
    }
  } catch {
    // no existing plan
  }

  const slotPosts = [];
  for (const r of rows) {
    const slot = Number(r.daily_slot);
    if (slot !== 1 && slot !== 2) continue;
    const postId = cleanText(r.post_id);
    const category = cleanText(r.category);
    let caption = cleanCaption(r.instagram_caption);
    if (!caption) {
      caption = [
        cleanText(r.headline),
        '',
        cleanText(r.explanation),
        '',
        `💡 Key takeaway: ${cleanText(r.key_takeaway)}`,
        '',
        'Follow @devExplain for practical IT knowledge, explained simply.',
      ].join('\n');
    }
    let hashtags = cleanHashtags(r.hashtags);
    if (!hashtags && CATEGORY_TAG[category]) {
      hashtags = [...BASE_HASHTAGS, CATEGORY_TAG[category]].join(' ');
    }

    slotPosts.push({
      postId,
      date: cleanText(r.scheduled_date),
      day: Number(r.day),
      slot,
      category,
      postType: cleanText(r.post_type) || (slot === 1 ? 'Carousel' : 'Single Image'),
      headline: cleanText(r.headline),
      explanation: cleanText(r.explanation),
      realWorldExample: cleanText(r.real_world_example),
      keyTakeaway: cleanText(r.key_takeaway),
      caption,
      hashtags,
      visualDirection: cleanText(r.visual_direction),
      status: 'draft',
    });
  }

  if (slotPosts.length === 0) throw new Error('No slot 1/2 rows found in CSV');
  for (const p of slotPosts) {
    if (!p.postId || !p.date || !p.category || !p.headline) {
      throw new Error(`Invalid CSV row: ${JSON.stringify(p).slice(0, 200)}`);
    }
  }

  const slot1ByDay = new Map();
  for (const p of slotPosts) {
    if (p.slot === 1) slot1ByDay.set(p.date, p);
  }
  const days = [...slot1ByDay.values()].sort((a, b) => a.day - b.day || a.date.localeCompare(b.date));

  // Quiz generation (AI when allowed + key present, fallback otherwise)
  const aiQuizzes = new Map();
  if (args.ai) {
    const fromAi = await generateQuizzesWithGemini(days);
    for (const [id, q] of fromAi) aiQuizzes.set(id, q);
  }
  // Reuse previously generated Gemini quizzes when AI is unavailable.
  for (const [id, q] of existingQuizzes) {
    if (!aiQuizzes.has(id)) aiQuizzes.set(id, q);
  }

  const quizPosts = [];
  let geminiCount = 0;
  let fallbackCount = 0;
  for (const dayPost of days) {
    const postId = quizPostIdFor(dayPost);
    let quiz = aiQuizzes.get(postId);
    if (!quiz) {
      quiz = buildFallbackQuiz(dayPost, slotPosts.filter((p) => p.slot === 1));
      fallbackCount++;
    } else {
      geminiCount++;
    }
    const categoryTag =
      CATEGORY_TAG[dayPost.category] ||
      `#${dayPost.category.replace(/[^A-Za-z0-9]/g, '')}`;
    quizPosts.push({
      postId,
      date: dayPost.date,
      day: dayPost.day,
      slot: 3,
      category: dayPost.category,
      postType: 'Quiz',
      headline: `Quiz: ${dayPost.headline}`,
      quiz,
      caption: buildQuizCaption(dayPost.day, dayPost.category, quiz),
      hashtags: [...BASE_HASHTAGS, categoryTag].join(' '),
      visualDirection: `Quiz card for ${dayPost.headline} with the question and four answer options (A-D). Do not show the answer.`,
      status: 'draft',
    });
  }

  const posts = [...slotPosts, ...quizPosts].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return a.slot - b.slot;
  });

  const dates = posts.map((p) => p.date).sort();
  const plan = {
    version: 1,
    source: path.relative(ROOT, args.csv).replace(/\\/g, '/'),
    generatedAt: new Date().toISOString(),
    startDate: dates[0],
    endDate: dates[dates.length - 1],
    totalPosts: posts.length,
    quizSources: { gemini: geminiCount, fallback: fallbackCount },
    slots: { '1': 'Carousel', '2': 'Single Image', '3': 'Quiz' },
    posts,
  };

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(plan, null, 2), 'utf8');

  console.log(`\n✅ Instagram plan written: ${path.relative(ROOT, args.out)}`);
  console.log(`   posts: ${posts.length} (${days.length} days × 3 slots)`);
  console.log(`   dates: ${plan.startDate} → ${plan.endDate}`);
  console.log(`   quizzes: ${geminiCount} gemini, ${fallbackCount} deterministic fallback`);
}

main().catch((err) => {
  console.error(`❌ import-instagram-plan failed: ${err.message}`);
  process.exit(1);
});
