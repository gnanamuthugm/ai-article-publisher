/**
 * Test the configured AI image providers and print which ones work.
 *
 *   node scripts/test-image-providers.js                  # test every provider in IMAGE_PROVIDER_ORDER
 *   node scripts/test-image-providers.js --provider gemini
 *   node scripts/test-image-providers.js --chain          # test the fallback chain used in production
 *
 * Saves test images to data/image-tests/<provider>.<ext> (gitignored).
 */

'use strict';

require('dotenv').config({ path: '.env.local' });
const fs = require('node:fs');
const path = require('node:path');
const {
  PROVIDERS,
  providerOrder,
  generateWithProvider,
  generateIllustration,
  buildIllustrationPrompt,
} = require('./lib/image-provider.js');

function parseArgs(argv) {
  const args = { provider: null, chain: false, prompt: null, width: 1024, height: 1024 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--provider') args.provider = argv[++i];
    else if (a === '--chain') args.chain = true;
    else if (a === '--prompt') args.prompt = argv[++i];
    else if (a === '--width') args.width = Number(argv[++i]) || 1024;
    else if (a === '--height') args.height = Number(argv[++i]) || 1024;
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/test-image-providers.js [--provider name] [--chain] [--prompt text]');
      process.exit(0);
    }
  }
  return args;
}

const EXT_BY_MIME = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const prompt =
    args.prompt ||
    buildIllustrationPrompt({
      title: 'How DNS Works',
      category: 'Networking',
      kind: 'single',
    });
  const outDir = path.join(process.cwd(), 'data', 'image-tests');
  fs.mkdirSync(outDir, { recursive: true });

  const opts = { width: args.width, height: args.height };

  if (args.chain) {
    console.log('Testing fallback chain in order:', providerOrder().join(' → '));
    const started = Date.now();
    const result = await generateIllustration({ ...opts, prompt, label: 'test-chain' });
    if (!result) {
      console.log(`❌ All providers failed after ${Date.now() - started}ms`);
      process.exitCode = 1;
      return;
    }
    const file = path.join(outDir, `chain-${result.provider}.${EXT_BY_MIME[result.mime] || 'bin'}`);
    fs.writeFileSync(file, result.buffer);
    console.log(`✅ Chain succeeded: ${result.provider} (${result.model}) in ${Date.now() - started}ms → ${file}`);
    return;
  }

  const names = args.provider ? [args.provider.toLowerCase()] : providerOrder();
  const results = [];
  for (const name of names) {
    if (!PROVIDERS[name]) {
      results.push({ name, ok: false, error: 'unknown provider' });
      continue;
    }
    const started = Date.now();
    try {
      const out = await generateWithProvider(name, prompt, opts);
      const file = path.join(outDir, `${name}.${EXT_BY_MIME[out.mime] || 'bin'}`);
      fs.writeFileSync(file, out.buffer);
      const kb = (out.buffer.length / 1024).toFixed(0);
      console.log(`✅ ${name}: ${out.model} | ${kb} KB | ${Date.now() - started}ms → ${path.relative(process.cwd(), file)}`);
      results.push({ name, ok: true, model: out.model, ms: Date.now() - started });
    } catch (err) {
      const msg = String((err && err.message) || err).slice(0, 220);
      console.log(`❌ ${name}: ${msg}`);
      results.push({ name, ok: false, error: msg });
    }
  }

  const ok = results.filter((r) => r.ok).map((r) => r.name);
  const failed = results.filter((r) => !r.ok).map((r) => r.name);
  console.log(`\nSummary — working: ${ok.join(', ') || 'none'} | failed: ${failed.join(', ') || 'none'}`);
  if (ok.length === 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`❌ test-image-providers error: ${err && err.message ? err.message : err}`);
  process.exit(1);
});
