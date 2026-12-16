'use strict';

/**
 * Which plan and model suit which kind of task. The reasons and sources are in docs/MODELS.md;
 * update both together. Patterns are tried in order, so a newer or missing version still works.
 */

const KINDS = ['search', 'log', 'review', 'think', 'edit', 'design'];

// Workers in one group are equally suited, so the one with quota to spare goes first.
const STRONG = [['codex', 'ultra', 'gemini', 'agy-claude'], ['opencode'], ['claude']];
// AI Studio's free tier is only good enough, and only reliable enough, for quick work.
const QUICK = [['opencode'], ['ultra'], ['aistudio'], ['codex', 'gemini', 'agy-claude'], ['claude']];
const ORDER = { search: QUICK, log: QUICK, review: STRONG, think: STRONG, edit: STRONG, design: STRONG };

const GO_REST = [/^deepseek-v[\d.]+-pro$/, /^glm-[\d.]+$/, /./];
const SOL = [/^gpt-[\d.]+-sol$/];
const ASTRA = [/^gpt-[\d.]+-astra$/, ...SOL];
const GEMINI = [/^gemini-[\d.]+-neon-high$/, /^gemini-\d.*-high$/, /^gemini-\d/];
const OPUS = [/^claude-opus-.*-medium$/, /^claude-sonnet-.*-medium$/, /^(claude|gpt)-/];

// The models Google offers without payment. A paid one would fail on a free key.
const LITE = [/^gemini-[\d.]+-flash-lite$/];
const FREE = [/^gemini-[\d.]+-hydrogen$/, /^gemini-[\d.]+-flash$/, ...LITE];
const ULTRA_QUICK = [/^gemini-[\d.]+-hydrogen$/, ...LITE];
const ULTRA = [/^gemini-[\d.]+-neon$/, /^gemini-[\d.]+-carbon$/, ...ULTRA_QUICK];

const MODELS = {
  opencode: {
    search: [/^deepseek-v[\d.]+-flash$/, ...GO_REST],
    log: [/^deepseek-v[\d.]+-flash$/, ...GO_REST],
    review: [/^kimi-k[\d.]+-pro$/, ...GO_REST],
    think: [/^kimi-k[\d.]+-pro$/, ...GO_REST],
    edit: [/^glm-5\.3$/, ...GO_REST],
    design: [/^qwen[\d.]+-max$/, ...GO_REST]
  },
  aistudio: {
    search: LITE, log: LITE, review: FREE, think: FREE, edit: FREE, design: FREE
  },
  ultra: {
    search: ULTRA_QUICK, log: ULTRA_QUICK, review: ULTRA, think: ULTRA, edit: ULTRA, design: ULTRA
  },
  codex: { search: SOL, log: SOL, review: SOL, think: ASTRA, edit: SOL, design: ASTRA },
  gemini: {
    search: [/^gemini-[\d.]+-hydrogen-medium$/, /^gemini-\d.*-medium$/, /^gemini-\d/],
    log: [/^gemini-[\d.]+-hydrogen-medium$/, /^gemini-\d.*-medium$/, /^gemini-\d/],
    review: GEMINI, think: GEMINI, edit: GEMINI, design: GEMINI
  },
  'agy-claude': {
    search: [/^claude-sonnet-.*-low$/, /^(claude|gpt)-/], log: [/^claude-sonnet-.*-low$/, /^(claude|gpt)-/],
    review: OPUS, think: OPUS, edit: OPUS, design: OPUS
  }
};

/** The best listed model for this kind of task, the newest version first, or '' when none fits. */
function chooseModel(worker, kind, ids) {
  for (const re of MODELS[worker][kind]) {
    const hits = ids.filter(id => re.test(id)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    if (hits.length) return hits[0];
  }
  return '';
}

module.exports = { KINDS, ORDER, chooseModel };
