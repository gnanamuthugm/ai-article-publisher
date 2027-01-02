/**
 * Auto-generate the next 90-day Instagram content plan (3 posts/day) with Gemini
 * and append it to data/instagram-plan.json.
 *
 * Runs from .github/workflows/instagram-plan.yml (daily check):
 *   - Does nothing while the active plan has more than 7 days left.
 *   - When <= 7 days remain (or the plan is missing), generates the next
 *     90 days in 7-day batches (21 posts per batch), validates every post,
 *     retries bad batches, then appends to data/instagram-plan.json.
 *
 * Month themes follow the devExplain 90-day strategy:
 *   Month 1: IT Fundamentals, Programming, Networking, Databases
 *   Month 2: Cloud Computing, DevOps, APIs, Cybersecurity, System Design
 *   Month 3: AI & ML, Automation, Software Architecture, Real-World Engineering
 *
 * Usage:
 *   node scripts/generate-instagram-plan.js
 *   node scripts/generate-instagram-plan.js --force
 *   node scripts/generate-instagram-plan.js --dry-run --days 7 --force
 */

'use strict';

require('dotenv').config({ path: '.env.local' });
const fs = require('node:fs');
const path = require('node:path');
const { getISTDate, addDays, diffDays, isDateString } = require('../lib/publish-schedule.js');

const ROOT = process.cwd();
const DEFAULT_PLAN = path.join(ROOT, 'data', 'instagram-plan.json');
const DEFAULT_MODEL = process.env.INSTAGRAM_PLAN_MODEL || 'gemini-2.5-flash';
const GENERATE_AHEAD_DAYS = 90;
const TRIGGER_BEFORE_DAYS = 7;
const BATCH_DAYS = 7;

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
  'APIs': '#APIs',
  'Cybersecurity': '#Cybersecurity',
  'System Design': '#SystemDesign',
  'AI & ML': '#AIML',
  'Automation': '#Automation',
  'Software Architecture': '#SoftwareArchitecture',
  'Real-World Engineering': '#RealWorldEngineering',
};

/** Rotating category pools per month of the 90-day quarter. */
const MONTH_THEMES = [
  {
    name: 'Foundations',
    categories: ['IT Fundamentals', 'Programming', 'Networking', 'Databases'],
    focus:
      'Core IT fundamentals, programming concepts (Java, Python, OOP, DSA basics), computer networking and databases — clearly explained for freshers and working developers.',
  },
  {
    name: 'Cloud, DevOps & Security',
    categories: ['Cloud Computing', 'DevOps', 'APIs', 'Cybersecurity', 'System Design'],
    focus:
      'Cloud platforms, DevOps practices, APIs and integrations, cybersecurity essentials and practical system design for real production systems.',
  },
  {
    name: 'AI & Architecture',
    categories: ['AI & ML', 'Automation', 'Software Architecture', 'Real-World Engineering'],
    focus:
      'AI/ML concepts, automation, software architecture patterns and real-world engineering lessons (outages, scaling, trade-offs) for experienced developers.',
  },
];

function parseArgs(argv) {
  const args = {
    plan: DEFAULT_PLAN,
    force: false,
    dryRun: false,
    days: GENERATE_AHEAD_DAYS,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--plan') args.plan = path.resolve(argv[++i]);
    else if (a === '--force') args.force = true;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--days') args.days = Number(argv[++i]) || GENERATE_AHEAD_DAYS;
    else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: node scripts/generate-instagram-plan.js [--force] [--dry-run] [--days 90] [--plan file]'
      );
      process.exit(0);
    }
  }
  return args;
}

function pad3(n) {
  return String(n).padStart(3, '0');
}

function cleanText(value) {
  return String(value == null ? '' : value)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanQuizText(value) {
  return cleanText(value).replace(/^[A-D][.)]\s*/i, '').trim();
}

function normalizeTopic(text) {
  return cleanText(text)
    .toLowerCase()
    .replace(/["'’]/g, '')
    .replace(/:\s*what it professionals should remember\s*$/i, '')
    .replace(/^quiz:\s*/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function categoryTag(category) {
  return CATEGORY_TAG[category] || `#${String(category).replace(/[^A-Za-z0-9]/g, '')}`;
}

function hashtagsFor(category) {
  return [...BASE_HASHTAGS, categoryTag(category)].join(' ');
}

function stripExamplePrefix(text) {
  return cleanText(text).replace(/^\s*(real[- ]world\s+(example|context)|example)\s*:\s*/i, '');
}

function buildCaption(fields) {
  return [
    fields.headline,
    '',
    fields.explanation,
    '',
    fields.realWorldExample,
    '',
    `💡 Key takeaway: ${fields.keyTakeaway}`,
    '',
    'Follow @devExplain for practical IT knowledge, explained simply.',
  ].join('\n');
}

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

// ── Prompt ───────────────────────────────────────────────────────────────────

function buildPrompt(batch, existingTopics, previousError) {
  const lines = batch.map(
    (d) =>
      `- day ${d.day} (${d.date}): category "${d.category}" [${d.themeName}]`
  );
  const recent = existingTopics.slice(-140);
  return `You are the content strategist for "devExplain" (Instagram @devexplain.tech), an IT education page for software developers, Java/Python developers, DevOps, cloud, QA, data and cybersecurity engineers, AI/ML folks, freshers and experienced professionals.

Create simple, accurate, practical IT content — basic to advanced, no fluff, no repeated topics.

Generate content for these ${batch.length} days:
${lines.join('\n')}

Theme guidance for the days:
${batch
  .map((d) => `- Day ${d.day} (${d.themeName}): ${d.focus}`)
  .join('\n')}

Topics already covered in the plan (DO NOT repeat these or create near-duplicates):
${recent.length ? recent.join('; ') : '(none yet)'}

For EACH day return ONE JSON object in this exact shape (no markdown, no commentary):
{
  "days": [
    {
      "day": 1,
      "category": "one of the categories given above — must match the day's assigned category",
      "headline": "Short specific topic title, 3-10 words, no quotes (e.g. 'Java Streams vs For Loops')",
      "explanation": "Simple explanation for slot 1 carousel, 1-2 sentences, max 240 characters, plain English, no jargon without explanation",
      "realWorldExample": "One concrete real-world example or scenario, 1-2 sentences, max 220 characters, start with 'Example:'",
      "keyTakeaway": "One memorable takeaway sentence, max 120 characters",
      "deeperExplanation": "For slot 2 single image: 1-2 extra sentences on trade-offs / when to use / mistakes to avoid, max 220 characters",
      "slot2Takeaway": "One practical takeaway for the single image, max 120 characters",
      "quiz": {
        "question": "One clear multiple-choice question testing understanding of this topic",
        "options": ["option 1", "option 2", "option 3", "option 4"],
        "answerIndex": 0,
        "explanation": "1-2 sentence explanation of the correct answer"
      }
    }
  ]
}

Rules:
- Exactly ${batch.length} items in "days", in the same order, with the same "day" numbers.
- Every "category" must exactly match the category assigned to that day above.
- Each day's topic must be different from all other days and from the existing topics list.
- Quiz: 4 short options (max 90 chars each, distinct), exactly one unambiguous correct answer, "answerIndex" is 0-3 (0 = first option), vary the answer position.
- No emojis inside JSON strings; no hashtags (added automatically); no A/B/C/D prefixes on options.
- Be technically accurate. Prefer evergreen fundamentals over news.
${previousError ? `\nIMPORTANT — your previous attempt had these validation errors, fix them:\n${previousError}\n` : ''}`;
}

// ── Parse & validate ─────────────────────────────────────────────────────────

function parseJsonResponse(text) {
  let cleaned = String(text || '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    if (!match) throw new Error('no JSON found in Gemini response');
    return JSON.parse(match[0]);
  }
}

function validateQuiz(raw) {
  if (!raw || typeof raw !== 'object') return { error: 'quiz missing' };
  const question = cleanText(raw.question);
  if (question.length < 12 || question.length > 260) return { error: `quiz question length ${question.length}` };
  let options = Array.isArray(raw.options) ? raw.options : [];
  options = options.map((o) => cleanQuizText(typeof o === 'string' ? o : o && (o.text || o.label)));
  if (options.length !== 4) return { error: `quiz needs 4 options (got ${options.length})` };
  if (options.some((o) => !o || o.length > 110)) return { error: 'quiz option empty/too long' };
  if (new Set(options.map((o) => o.toLowerCase())).size !== 4) return { error: 'quiz options not unique' };
  const answerIndex = Number(raw.answerIndex);
  if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex > 3) {
    return { error: `quiz answerIndex invalid: ${raw.answerIndex}` };
  }
  return {
    quiz: {
      question,
      options,
      answerIndex,
      answerText: options[answerIndex],
      explanation: cleanText(raw.explanation) || `The correct answer is ${options[answerIndex]}.`,
      source: 'gemini',
    },
  };
}

/**
 * Validate one generated day and return the 3 plan rows (or { error }).
 */
function validateDay(raw, expected, existingTopics) {
  if (!raw || typeof raw !== 'object') return { error: `day ${expected.day}: missing object` };
  const rawDay = Number(raw.day);
  if (rawDay !== expected.day) return { error: `day ${expected.day}: got day ${raw.day}` };

  const category = cleanText(raw.category);
  if (category !== expected.category) {
    return { error: `day ${expected.day}: category "${category}" must be "${expected.category}"` };
  }

  const headline = cleanText(raw.headline).replace(/^["'“”]+|["'“”]+$/g, '');
  if (headline.length < 6 || headline.length > 90) {
    return { error: `day ${expected.day}: headline length ${headline.length} (6-90)` };
  }
  const topicKey = normalizeTopic(headline);
  if (!topicKey) return { error: `day ${expected.day}: empty headline topic` };
  if (existingTopics.has(topicKey)) {
    return { error: `day ${expected.day}: duplicate topic "${headline}"` };
  }

  const explanation = cleanText(raw.explanation);
  const realWorldExample = cleanText(raw.realWorldExample);
  const keyTakeaway = cleanText(raw.keyTakeaway);
  const deeperExplanation = cleanText(raw.deeperExplanation);
  const slot2Takeaway = cleanText(raw.slot2Takeaway);

  if (explanation.length < 30 || explanation.length > 340) {
    return { error: `day ${expected.day}: explanation length ${explanation.length} (30-340)` };
  }
  if (realWorldExample.length < 20 || realWorldExample.length > 300) {
    return { error: `day ${expected.day}: realWorldExample length ${realWorldExample.length} (20-300)` };
  }
  if (keyTakeaway.length < 10 || keyTakeaway.length > 140) {
    return { error: `day ${expected.day}: keyTakeaway length ${keyTakeaway.length} (10-140)` };
  }
  if (deeperExplanation.length < 20 || deeperExplanation.length > 320) {
    return { error: `day ${expected.day}: deeperExplanation length ${deeperExplanation.length} (20-320)` };
  }
  if (slot2Takeaway.length < 10 || slot2Takeaway.length > 140) {
    return { error: `day ${expected.day}: slot2Takeaway length ${slot2Takeaway.length} (10-140)` };
  }

  const quizResult = validateQuiz(raw.quiz);
  if (quizResult.error) return { error: `day ${expected.day}: ${quizResult.error}` };

  const exampleBody = stripExamplePrefix(realWorldExample);
  const slot1Example = /^(example|real[- ]world)/i.test(realWorldExample)
    ? realWorldExample
    : `Example: ${exampleBody}`;

  const slot2Headline = `${headline}: What IT Professionals Should Remember`;
  const slot2Explanation = cleanText(`${keyTakeaway} ${explanation} ${deeperExplanation}`);
  const slot2Example = `Real-world context: ${exampleBody}`;

  const baseId = `DE-${pad3(expected.day)}`;
  const visualDirection = `Clean professional tech graphic about ${headline}; use a clear title, 2-3 supporting points, a simple diagram or icon, and devExplain branding.`;
  const hashtags = hashtagsFor(category);

  const slot1Fields = {
    headline,
    explanation,
    realWorldExample: slot1Example,
    keyTakeaway,
  };
  const slot2Fields = {
    headline: slot2Headline,
    explanation: slot2Explanation,
    realWorldExample: slot2Example,
    keyTakeaway: slot2Takeaway,
  };

  const posts = [
    {
      postId: `${baseId}-1`,
      date: expected.date,
      day: expected.day,
      slot: 1,
      category,
      postType: 'Carousel',
      ...slot1Fields,
      caption: buildCaption(slot1Fields),
      hashtags,
      visualDirection,
      status: 'draft',
    },
    {
      postId: `${baseId}-2`,
      date: expected.date,
      day: expected.day,
      slot: 2,
      category,
      postType: 'Single Image',
      ...slot2Fields,
      caption: buildCaption(slot2Fields),
      hashtags,
      visualDirection,
      status: 'draft',
    },
    {
      postId: `${baseId}-3`,
      date: expected.date,
      day: expected.day,
      slot: 3,
      category,
      postType: 'Quiz',
      headline: `Quiz: ${headline}`,
      quiz: quizResult.quiz,
      caption: buildQuizCaption(expected.day, category, quizResult.quiz),
      hashtags,
      visualDirection: `Quiz card for ${headline} with the question and four answer options (A-D). Do not show the answer.`,
      status: 'draft',
    },
  ];
  return { posts, topicKey };
}

// ── Gemini call ──────────────────────────────────────────────────────────────

async function callGemini(ai, prompt) {
  let response;
  try {
    response = await ai.models.generateContent({ model: DEFAULT_MODEL, contents: prompt });
  } catch (err) {
    // One short retry for transient 429/503.
    const msg = String((err && err.message) || err);
    if (/429|503|overloaded|unavailable/i.test(msg)) {
      console.warn(`  [gemini] transient error (${msg.slice(0, 80)}) — retrying in 20s`);
      await new Promise((r) => setTimeout(r, 20000));
      response = await ai.models.generateContent({ model: DEFAULT_MODEL, contents: prompt });
    } else {
      throw err;
    }
  }
  return String(response.text || '');
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const today = getISTDate();
  let plan = null;
  if (fs.existsSync(args.plan)) {
    plan = JSON.parse(fs.readFileSync(args.plan, 'utf8'));
  }
  const existingPosts = plan && Array.isArray(plan.posts) ? plan.posts : [];
  const existingDates = existingPosts.map((p) => p.date).filter(isDateString).sort();
  const lastDate = existingDates.length ? existingDates[existingDates.length - 1] : null;

  if (lastDate && !args.force) {
    const daysLeft = diffDays(today, lastDate);
    if (daysLeft > TRIGGER_BEFORE_DAYS) {
      console.log(
        `✅ Plan covers up to ${lastDate} (${daysLeft} days left, threshold ${TRIGGER_BEFORE_DAYS}) — no generation needed.`
      );
      return;
    }
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) throw new Error('GEMINI_API_KEY is required to generate the plan');
  if (apiKey.length < 10) throw new Error('GEMINI_API_KEY looks invalid');

  const startDate = lastDate ? addDays(lastDate, 1) : today;
  const totalDays = Math.max(1, Math.min(180, args.days));
  const endDate = addDays(startDate, totalDays - 1);
  const startDayNumber =
    existingPosts.reduce((max, p) => Math.max(max, Number(p.day) || 0), 0) + 1;

  const existingTopics = new Set();
  for (const p of existingPosts) {
    if (p && p.slot === 1) existingTopics.add(normalizeTopic(p.headline));
  }
  if (existingTopics.has('')) existingTopics.delete('');

  console.log(`\n🗓️  Generating Instagram plan: ${startDate} → ${endDate} (${totalDays} days, day #${startDayNumber}...)`);
  console.log(`   existing posts: ${existingPosts.length} | topics known: ${existingTopics.size} | model: ${DEFAULT_MODEL}`);

  // Build day specs with rotating month themes.
  const days = [];
  for (let i = 0; i < totalDays; i++) {
    const monthIdx = Math.min(MONTH_THEMES.length - 1, Math.floor(i / 30));
    const theme = MONTH_THEMES[monthIdx];
    const category = theme.categories[i % theme.categories.length];
    days.push({
      index: i,
      date: addDays(startDate, i),
      day: startDayNumber + i,
      category,
      themeName: theme.name,
      focus: theme.focus,
    });
  }

  const { GoogleGenAI } = await import('@google/genai');
  const ai = new GoogleGenAI({ apiKey });

  const generatedPosts = [];
  for (let start = 0; start < days.length; start += BATCH_DAYS) {
    const batch = days.slice(start, start + BATCH_DAYS);
    const batchNo = Math.floor(start / BATCH_DAYS) + 1;
    const totalBatches = Math.ceil(days.length / BATCH_DAYS);
    console.log(`\n🤖 Batch ${batchNo}/${totalBatches}: days ${batch[0].day}-${batch[batch.length - 1].day}`);

    let batchPosts = null;
    let lastError = '';
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const prompt = buildPrompt(batch, [...existingTopics], lastError);
        const text = await callGemini(ai, prompt);
        const parsed = parseJsonResponse(text);
        const list = Array.isArray(parsed)
          ? parsed
          : parsed && Array.isArray(parsed.days)
            ? parsed.days
            : null;
        if (!list) throw new Error('response JSON has no "days" array');

        const byDay = new Map(list.map((d) => [Number(d && d.day), d]));
        const errors = [];
        const batchPostsTemp = [];
        const batchTopics = new Set();
        for (const expected of batch) {
          const raw = byDay.get(expected.day) || list[expected.day - batch[0].day];
          const result = validateDay(raw, expected, existingTopics);
          if (result.error) {
            errors.push(result.error);
          } else if (batchTopics.has(result.topicKey)) {
            errors.push(`day ${expected.day}: duplicate topic inside batch "${raw.headline}"`);
          } else {
            batchTopics.add(result.topicKey);
            batchPostsTemp.push(...result.posts);
          }
        }
        if (errors.length > 0) {
          throw new Error(errors.slice(0, 6).join(' | '));
        }
        batchPosts = batchPostsTemp;
        for (const key of batchTopics) existingTopics.add(key);
        break;
      } catch (err) {
        lastError = String((err && err.message) || err).slice(0, 900);
        console.warn(`  attempt ${attempt}/3 failed: ${lastError.slice(0, 240)}`);
        if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 8000));
      }
    }

    if (!batchPosts) {
      throw new Error(`Batch ${batchNo} failed validation after 3 attempts: ${lastError}`);
    }
    generatedPosts.push(...batchPosts);
    console.log(`  ✅ ${batch.length} days → ${batchPosts.length} posts`);
  }

  generatedPosts.sort((a, b) => (a.date !== b.date ? a.date.localeCompare(b.date) : a.slot - b.slot));
  console.log(`\n✅ Generated ${generatedPosts.length} posts (${totalDays} days × 3 slots)`);

  if (args.dryRun) {
    console.log('\n🧪 DRY RUN — not writing data/instagram-plan.json');
    const sample = generatedPosts.slice(0, 3);
    console.log(JSON.stringify(sample.map((p) => ({ postId: p.postId, date: p.date, slot: p.slot, headline: p.headline, category: p.category })), null, 2));
    return;
  }

  const allPosts = [...existingPosts, ...generatedPosts].sort((a, b) =>
    a.date !== b.date ? a.date.localeCompare(b.date) : a.slot - b.slot
  );
  const nextPlan = {
    ...(plan || { version: 1, source: 'generated', startDate, generatedAt: new Date().toISOString() }),
    startDate: plan && plan.startDate ? plan.startDate : startDate,
    endDate,
    totalPosts: allPosts.length,
    updatedAt: new Date().toISOString(),
    quarters: [
      ...((plan && Array.isArray(plan.quarters) && plan.quarters) || []),
      {
        startDate,
        endDate,
        days: totalDays,
        posts: generatedPosts.length,
        model: DEFAULT_MODEL,
        generatedAt: new Date().toISOString(),
      },
    ],
    posts: allPosts,
  };

  fs.mkdirSync(path.dirname(args.plan), { recursive: true });
  const tmp = `${args.plan}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(nextPlan, null, 2), 'utf8');
  fs.renameSync(tmp, args.plan);
  console.log(`💾 ${path.relative(ROOT, args.plan)} updated: ${allPosts.length} total posts, covers ${nextPlan.startDate} → ${nextPlan.endDate}`);
}

main().catch((err) => {
  console.error(`❌ generate-instagram-plan failed: ${err && err.message ? err.message : err}`);
  process.exit(1);
});
