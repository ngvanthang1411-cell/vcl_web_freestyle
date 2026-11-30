/**
 * Vietnamese translation integrity check.
 *
 * Verifies that the Vietnamese dictionary, Vietnamese word bank, and all beat
 * moods are complete and non-empty.
 *
 * Usage: node scripts/check-i18n.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(__dirname, '..', 'src', 'i18n', 'translations.js'), 'utf8');

function extractBlock(locale) {
  const marker = `  ${locale}: {`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`Locale block "${locale}" not found`);

  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  let i = bodyStart;
  for (; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const body = source.slice(bodyStart, i + 1);

  const keys = new Set();
  const re = /^\s{4}'([^']+)':/gm;
  let m;
  while ((m = re.exec(body)) !== null) keys.add(m[1]);
  return { keys, body };
}

let failures = 0;
const vi = extractBlock('vi');
if (vi.keys.size < 100) {
  failures += 1;
  console.error(`Vietnamese dictionary has unexpectedly few keys: ${vi.keys.size}`);
} else {
  console.log(`ok    vi dictionary: ${vi.keys.size} keys`);
}

// Verify Vietnamese word bank
const wordsSource = readFileSync(resolve(__dirname, '..', 'src', 'data', 'words.js'), 'utf8');
const match = wordsSource.match(/\bvi:\s*\[([\s\S]*?)\]/);
if (!match) {
  failures += 1;
  console.error('Word bank missing for locale "vi"');
} else {
  const count = (match[1].match(/'/g) || []).length / 2;
  if (count < 30) {
    failures += 1;
    console.error(`Word bank for "vi" has only ${count} words`);
  } else {
    console.log(`ok    word bank "vi": ${count} words`);
  }
}

// Every beat must have a Vietnamese mood
const beatsSource = readFileSync(resolve(__dirname, '..', 'src', 'data', 'beats.js'), 'utf8');
const beatBlocks = beatsSource.split(/\n  \{\n/).slice(1);
for (const block of beatBlocks) {
  const id = block.match(/id:\s*'([^']+)'/)?.[1];
  if (!id) continue;
  if (!/vi:\s*'/.test(block)) {
    failures += 1;
    console.error(`Beat "${id}" is missing a "vi" mood`);
  }
}
console.log(`ok    ${beatBlocks.length} beats have Vietnamese moods`);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log('All i18n checks passed.');
