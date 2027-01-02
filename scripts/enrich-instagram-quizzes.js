/**
 * Upgrade deterministic fallback quizzes in data/instagram-plan.json to
 * Gemini-generated, topic-specific multiple-choice questions.
 *
 * Only rows where `quiz.source !== 'gemini'` are touched — every other field
 * (dates, ids, captions of slots 1/2, already-AI quizzes, future quarters) is
 * preserved. Safe to run repeatedly: once all quizzes are AI-generated it does
 * nothing and exits 0.
 *
 * Runs in instagram-plan.yml before the next-quarter generation step (needs
 * GEMINI_API_KEY; if the key is missing it logs a skip and exits 0).
 *
 * Usage:
 *   node scripts/enrich-instagram-quizzes.js
 *   node scripts/enrich-instagram-quizzes.js --dry-run
 */

'use strict';

require('dotenv').config({ path: '.env.local' });
const fs = require('node:fs');
const path = require('node:path');

const ROOT = process.cwd();
const DEFAULT_PLAN = path.join(ROOT, 'data', 'instagram-plan.json');
const DEFAULT_MODEL =
  process.env.INSTAGRAM_QUIZ_MODEL ||
  process.env.INSTAGRAM_GEMINI_MODEL ||
  'gemini-2.5-flash-lite';
const BATCH_SIZE = 10;
const LETTERS = ['A', 'B', 'C', 'D'];

function parseArgs(argv) {
  const args = { plan: DEFAULT_PLAN, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--plan') args.plan = path.resolve(argv[++i]);
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/enrich-instagram-quizzes.js [--dry-run] [--plan file]');
      process.exit(0);
    }
  }
  return args;
}

function cleanText(value) {
  return String(value == null ? '' : value)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeRawQuiz(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const question = cleanText(raw.question);
  if (question.length < 12 || question.length > 260) return null;

  let options = Array.isArray(raw.options) ? raw.options : [];
  options = options
    .map((o) => cleanText(typeof o === 'string' ? o : o && (o.text || o.label)))
    .map((o) => o.replace(/^[A-D][.)]\s*/i, '').trim());
  if (options.length !== 4) return null;
  if (options.some((o) => !o || o.length > 110)) return null;
  if (new Set(options.map((o) => o.toLowerCase())).size !== 4) return null;

  let answerIndex = raw.answerIndex;
  if (answerIndex == null && typeof raw.answer === 'string') {
    answerIndex = LETTERS.indexOf(raw.answer.trim().toUpperCase().charAt(0));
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

function buildQuizCaption(day, category, quiz) {
  const options = quiz.options.map((opt, i) => `${LETTERS[i]}. ${opt}`).join('\n');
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

function buildPrompt(items) {
  const input = items.map((it) => ({
    postId: it.postId,
    category: it.category,
    headline: it.headline,
    explanation: it.explanation,
    realWorldExample: it.realWorldExample,
    keyTakeaway: it.keyTakeaway,
  }));
  return `You are an IT educator creating multiple-choice quiz questions for Instagram (audience: software developers, DevOps, cloud, QA, data, cybersecurity, AI/ML — freshers to experienced).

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
}

function parseJsonResponse(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    if (!match) throw new Error('no JSON in Gemini response');
    return JSON.parse(match[0]);
  }
}

async function callGemini(ai, model, prompt) {
  try {
    const res = await ai.models.generateContent({ model, contents: prompt });
    return String(res.text || '');
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (/429|503|overloaded|unavailable/i.test(msg)) {
      await new Promise((r) => setTimeout(r, 15000));
      const res = await ai.models.generateContent({ model, contents: prompt });
      return String(res.text || '');
    }
    throw err;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    console.log('⏭️  GEMINI_API_KEY not set — quiz enrichment skipped (deterministic quizzes stay).');
    return;
  }
  if (!fs.existsSync(args.plan)) {
    console.log(`⏭️  Plan not found (${args.plan}) — quiz enrichment skipped.`);
    return;
  }

  const plan = JSON.parse(fs.readFileSync(args.plan, 'utf8'));
  const posts = Array.isArray(plan.posts) ? plan.posts : [];
  const slot1ByDate = new Map();
  for (const p of posts) {
    if (p && Number(p.slot) === 1 && p.date) slot1ByDate.set(p.date, p);
  }

  const pending = posts.filter(
    (p) =>
      p &&
      Number(p.slot) === 3 &&
      p.quiz &&
      p.quiz.source !== 'gemini' &&
      slot1ByDate.has(p.date)
  );

  if (pending.length === 0) {
    console.log('✅ All quiz rows are already Gemini-generated — nothing to enrich.');
    return;
  }

  console.log(
    `\n🧠 Enriching ${pending.length} fallback quiz row(s) with Gemini (${DEFAULT_MODEL})...`
  );

  const { GoogleGenAI } = await import('@google/genai');
  const ai = new GoogleGenAI({ apiKey });

  let enriched = 0;

  for (let start = 0; start < pending.length; start += BATCH_SIZE) {
    const batch = pending.slice(start, start + BATCH_SIZE);
    const batchNo = Math.floor(start / BATCH_SIZE) + 1;
    const totalBatches = Math.ceil(pending.length / BATCH_SIZE);
    const items = batch.map((p) => {
      const src = slot1ByDate.get(p.date);
      return {
        postId: p.postId,
        category: p.category || src.category,
        headline: src.headline,
        explanation: src.explanation,
        realWorldExample: src.realWorldExample,
        keyTakeaway: src.keyTakeaway,
      };
    });

    let succeeded = false;
    for (let attempt = 1; attempt <= 2 && !succeeded; attempt++) {
      try {
        const text = await callGemini(ai, DEFAULT_MODEL, buildPrompt(items));
        const parsed = parseJsonResponse(text);
        const list = Array.isArray(parsed)
          ? parsed
          : parsed && Array.isArray(parsed.quizzes)
            ? parsed.quizzes
            : [];
        const byId = new Map(list.map((q) => [String(q && q.postId), q]));

        let batchOk = 0;
        batch.forEach((p, idx) => {
          const raw = byId.get(String(p.postId)) || list[idx];
          const quiz = normalizeRawQuiz(raw);
          if (!quiz) return;
          p.quiz = quiz;
          p.caption = buildQuizCaption(p.day, p.category, quiz);
          p.headline = `Quiz: ${slot1ByDate.get(p.date).headline}`;
          enriched++;
          batchOk++;
        });
        if (batchOk > 0) succeeded = true;
        else throw new Error('no valid quizzes in response');
        console.log(`  batch ${batchNo}/${totalBatches}: ${batchOk}/${batch.length} enriched`);
      } catch (err) {
        const msg = String((err && err.message) || err).slice(0, 160);
        console.warn(`  batch ${batchNo}/${totalBatches} attempt ${attempt}/2 failed: ${msg}`);
        if (attempt < 2) await new Promise((r) => setTimeout(r, 5000));
      }
    }
    if (!succeeded) {
      console.warn(`  batch ${batchNo}/${totalBatches}: kept deterministic fallback for ${batch.length} row(s)`);
    }
  }

  const geminiCount = posts.filter((p) => p && Number(p.slot) === 3 && p.quiz && p.quiz.source === 'gemini').length;
  const fallbackCount = posts.filter((p) => p && Number(p.slot) === 3 && p.quiz && p.quiz.source !== 'gemini').length;

  console.log(`\nResult: ${enriched} enriched this run | ${geminiCount} gemini / ${fallbackCount} fallback in plan`);
  if (args.dryRun) {
    console.log('🧪 DRY RUN — plan file not written.');
    return;
  }
  if (enriched === 0) {
    console.log('No quiz updated — plan file unchanged.');
    return;
  }

  plan.quizSources = { gemini: geminiCount, fallback: fallbackCount };
  plan.updatedAt = new Date().toISOString();
  const tmp = `${args.plan}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(plan, null, 2), 'utf8');
  fs.renameSync(tmp, args.plan);
  console.log(`💾 ${path.relative(ROOT, args.plan)} updated.`);
}

main().catch((err) => {
  console.error(`❌ enrich-instagram-quizzes failed: ${err && err.message ? err.message : err}`);
  process.exit(1);
});
