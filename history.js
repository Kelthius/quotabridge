'use strict';

/**
 * Remembers what is in a project's .delegate folder, so the panel can look every two seconds without
 * reading thousands of records again. Work that is under way is always read fresh. Finished records are
 * read once and then looked at again a few at a time, because another program may change them.
 * Long reading is cut into short slices, so "Stop" and other requests are answered in between.
 */

const SLICE_MS = 15;
const FIRST_LOOK_MS = 250; // how long one look may wait for records that were never read
const RECHECK = 25; // older records looked at again each time
const RECENT = 30;
const UNREADABLE = 10;

const isActive = t => t.state === 'running' || t.state === 'web';
const isFinished = t => !isActive(t) && t.state !== 'unreadable';

async function inSlices(list, work) {
  let since = Date.now();
  for (const item of list) {
    work(item);
    if (Date.now() - since >= SLICE_MS) { await new Promise(resolve => setImmediate(resolve)); since = Date.now(); }
  }
}

/** `ids` lists the records, newest first. `read` returns one summary, or throws when it must be left alone. */
function openHistory({ ids, read }) {
  const known = new Map(); // id -> summary, or null for one that must be left alone
  let names = [];
  let shown = [];
  let cursor = 0;
  let filling = null;

  const look = (id) => { try { known.set(id, read(id)); } catch { known.set(id, null); } };
  const all = () => names.flatMap(id => known.get(id) || []);

  function fill() {
    filling ||= (async () => {
      for (let missing; (missing = names.filter(id => !known.has(id))).length;) await inSlices(missing, (id) => { if (!known.has(id)) look(id); });
    })().finally(() => { filling = null; });
    return filling;
  }

  /** `wait` is how long to wait for records that were never read. The reading goes on afterwards. */
  async function refresh(wait = FIRST_LOOK_MS) {
    names = ids();
    const there = new Set(names);
    for (const id of [...known.keys()]) if (!there.has(id)) known.delete(id);
    const again = new Set([...shown, ...all().filter(isActive).map(t => t.id)]);
    for (let n = Math.min(RECHECK, names.length); n > 0; n--) again.add(names[cursor = (cursor + 1) % names.length]);
    await inSlices([...again].filter(id => known.has(id) && there.has(id)), look);
    let timer;
    await Promise.race([fill(), ...(wait === Infinity ? [] : [new Promise((resolve) => { timer = setTimeout(resolve, wait); })])]);
    clearTimeout(timer);
  }

  /** Everything under way, the latest finished tasks, and the ones in `keep`, each once and newest first. */
  function overview(keep = []) {
    const counts = {};
    const left = { finished: RECENT, unreadable: UNREADABLE };
    const tasks = all().filter((t) => {
      counts[t.state] = (counts[t.state] || 0) + 1;
      if (isActive(t)) return true;
      return left[isFinished(t) ? 'finished' : 'unreadable']-- > 0 || keep.includes(t.id);
    });
    const rank = t => (t.state === 'running' ? 0 : t.state === 'web' ? 1 : 2);
    tasks.sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? 1 : -1));
    shown = tasks.map(t => t.id);
    return { tasks, counts, unread: names.filter(id => !known.has(id)).length };
  }

  return { refresh, overview, all };
}

module.exports = { openHistory, isActive, isFinished };
