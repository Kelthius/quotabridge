'use strict';

/**
 * Which plan and model suit which kind of task. The reasons and sources are in docs/MODELS.md;
 * update both together. Patterns are tried in order, so a newer or missing version still works.
 */

const KINDS = ['search', 'log', 'review', 'think', 'edit', 'design'];

// Workers in one group are equally suited, so the one with quota to spare goes first.
const STRONG = [['codex', 'gemini', 'agy-claude'], ['opencode'], ['claude']];
const QUICK = [['opencode'], ['codex', 'gemini', 'agy-claude'], ['claude']];
const ORDER = { search: QUICK, log: QUICK, review: STRONG, think: STRONG, edit: STRONG, design: STRONG };

const GO_REST = [/^deepseek-v[\d.]+-pro$/, /^glm-[\d.]+$/, /./];
const SOL = [/^gpt-[\d.]+-sol$/];
const ASTRA = [/^gpt-[\d.]+-astra$/, ...SOL];
const GEMINI = [/^gemini-[\d.]+-neon-high$/, /^gemini-\d.*-high$/, /^gemini-\d/];
const OPUS = [/^claude-opus-.*-medium$/, /^claude-sonnet-.*-medium$/, /^(claude|gpt)-/];

const MODELS = {
  opencode: {
    search: [/^deepseek-v[\d.]+-flash$/, ...GO_REST],
    log: [/^deepseek-v[\d.]+-flash$/, ...GO_REST],
    review: [/^kimi-k[\d.]+-pro$/, ...GO_REST],
    think: [/^kimi-k[\d.]+-pro$/, ...GO_REST],
    edit: [/^glm-5\.3$/, ...GO_REST],
    design: [/^qwen[\d.]+-max$/, ...GO_REST]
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

/** The best listed model for this kind of task, or '' when none fits. */
function chooseModel(worker, kind, ids) {
  for (const re of MODELS[worker][kind]) {
    const hit = ids.find(id => re.test(id));
    if (hit) return hit;
  }
  return '';
}

module.exports = { KINDS, ORDER, chooseModel };
