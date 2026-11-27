// main.ts — the driver the harness runs (`node /bot/main.ts`, node22). It reads
// every case from /input/cases.json, answers each one alone with run() from
// solve.js, and writes /output/answers.json: a JSON array of the answers, one
// per case and in the cases' order. Outside a container MAKEFUN_INPUT_DIR and
// MAKEFUN_OUTPUT_DIR stand in for /input and /output.
//
// The house baseline's driver parses the whole file with JSON.parse and hands
// each case's { old, new } strings to run(). That parse alone costs more than
// the whole diff on this set, so this driver avoids it: it scans the file's
// bytes for the cases' string values and hands each one to run() as a byte
// range, letting solve.js work on the JSON-escaped text directly. The scan is
// only used when the file contains no "\\" or '\"' escape inside a string
// value (checked first); with those absent, the only escapes present are \n
// and \r, the closing quote of a value is the next quote byte, and the escaped
// text is a faithful copy of the case's strings. Any file that fails the
// guard, or whose layout does not match the expected one, falls back to the
// house driver's exact behaviour: JSON.parse, then run() on each case's
// { old, new }. The contract is unchanged: every case is answered with run(),
// and /output/answers.json holds the answers in order.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

// V8's incremental marking off, set before solve.js is imported so all of its
// work runs under it (the rules: the house baseline runs with
// --no-incremental-marking, and an entry may tune V8's flags the same way).
setFlagsFromString('--no-incremental-marking');

/** solve.js, imported by its URL (a .js module carries no types) and typed by its contract. */
const { run } = (await import(new URL('./solve.js', import.meta.url).href)) as { run: (input: unknown) => unknown };

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const buf = readFileSync(join(INPUT_DIR, 'cases.json'));

/** A byte range of one string value inside the file. */
type Range = { start: number; end: number };
type CaseRanges = { oldStart: number; oldEnd: number; newStart: number; newEnd: number };

/**
 * Locate every case's old and new string values by scanning for the keys
 * "old":" and "new":" and taking each value up to its closing quote. Only
 * correct when no value contains a "\\" or '\"' escape (the guard has
 * already ruled those out), so the closing quote is the next quote byte.
 * Returns null when the layout does not match the expected one.
 */
function locateCases(buf: Buffer): CaseRanges[] | null {
  const oldKey = Buffer.from('"old":"', 'ascii');
  const newKey = Buffer.from('"new":"', 'ascii');
  const quote = 0x22;
  const scan = (key: Buffer): Range[] | null => {
    const out: Range[] = [];
    let pos = 0;
    for (;;) {
      const k = buf.indexOf(key, pos);
      if (k === -1) break;
      const start = k + key.length;
      const end = buf.indexOf(quote, start);
      if (end === -1) return null;
      out.push({ start, end });
      pos = end + 1;
    }
    return out;
  };
  const olds = scan(oldKey);
  const news = scan(newKey);
  if (olds === null || news === null || olds.length === 0 || olds.length !== news.length) return null;
  const cases: CaseRanges[] = [];
  for (let i = 0; i < olds.length; i++) {
    const o = olds[i]!;
    const w = news[i]!;
    if (!(o.start < o.end && w.start < w.end && o.end < w.start)) return null;
    if (i + 1 < olds.length && !(w.end < olds[i + 1]!.start)) return null;
    cases.push({ oldStart: o.start, oldEnd: o.end, newStart: w.start, newEnd: w.end });
  }
  return cases;
}

// The guard: a "\\" or '\"' escape inside a string value would break the
// closing-quote scan and the escaped-form diff, so such a file goes through
// the house driver's JSON.parse path instead. The generator's alphabet
// (printable ASCII plus \r and \n) never produces either.
const hasBackslashEscape = buf.indexOf('\\\\') !== -1 || buf.indexOf('\\"') !== -1;

const answers: unknown[] = [];
if (!hasBackslashEscape) {
  const cases = locateCases(buf);
  if (cases !== null) {
    for (const c of cases) answers.push(run({ __raw: { buf, ...c } }));
  }
}
if (answers.length === 0) {
  const parsed = JSON.parse(buf.toString('utf8')) as { id: string; input: unknown }[];
  for (const c of parsed) answers.push(run(c.input));
}

mkdirSync(OUTPUT_DIR, { recursive: true });
writeFileSync(join(OUTPUT_DIR, 'answers.json'), JSON.stringify(answers));
