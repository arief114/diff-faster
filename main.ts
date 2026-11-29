// main.ts — the driver the harness runs (`node /bot/main.ts`, node22). It reads
// every case from /input/cases.json, answers each one alone, and writes
// /output/answers.json: a JSON array of the answers, one per case and in the
// cases' order. Outside a container MAKEFUN_INPUT_DIR and MAKEFUN_OUTPUT_DIR
// stand in for /input and /output.
//
// The fast path: the driver scans the file's bytes for the cases' string
// values (as v2's driver did — no JSON.parse), copies the file once into the
// WASM module's memory, and lets diff.wasm do the whole diff on the escaped
// bytes: split, interning, banded Myers, patch. The WASM module writes each
// answer as its JSON-string body directly (real newlines already escaped),
// so the driver assembles /output/answers.json by concatenating buffers and
// never runs JSON.stringify. Any case the WASM path declines (band failure)
// or any file the byte scan cannot handle goes through the proven JS
// implementation (solve-js.js, v2's solve.js) on the real strings, exactly
// as v2's driver did. The contract is unchanged: every case is answered with
// the same answer makefun-diff 1.0.0 gives, and /output/answers.json holds
// the answers in order.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

// V8's incremental marking off (the house baseline runs with it, and an
// entry may tune V8's flags the same way), set before anything is imported.
// Liftoff-only: the WASM module is compiled by Liftoff and never tiered up
// to TurboFan — a single-shot run pays the tier-up compile otherwise, and
// the module is small enough that Liftoff is the right tier.
setFlagsFromString('--no-incremental-marking');
setFlagsFromString('--liftoff-only');

/** The JS fallback (v2's solve.js), imported by its URL. */
const { run: runJs } = (await import(new URL('./solve-js.js', import.meta.url).href)) as { run: (input: unknown) => string };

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

/** One answer, either as already-escaped JSON-body bytes (WASM) or as a JS string. */
type Answer = { body: Buffer } | { text: string };

// The guard: a "\\" or '\"' escape inside a string value would break the
// closing-quote scan and the escaped-form diff, so such a file goes through
// the house driver's JSON.parse path instead. The generator's alphabet
// (printable ASCII plus \r and \n) never produces either.
const hasBackslashEscape = buf.indexOf('\\\\') !== -1 || buf.indexOf('\\"') !== -1;

const answers: Answer[] = [];

if (!hasBackslashEscape) {
  const cases = locateCases(buf);
  if (cases !== null) {
    // Set up the WASM module; on any failure the whole file goes through
    // the JS path below.
    let wasm: { memory: WebAssembly.Memory; alloc: (n: number) => number; outPtr: () => number; diffCase: (a: number, b: number, c: number, d: number) => number } | null = null;
    try {
      const wasmBytes = readFileSync(new URL('./diff.wasm', import.meta.url));
      const mod = new WebAssembly.Module(wasmBytes);
      const inst = new WebAssembly.Instance(mod, {
        env: {
          abort(msg: number, file: number, line: number, col: number): never {
            throw new Error(`diff.wasm abort at ${file}:${line}:${col}`);
          },
        },
      });
      wasm = inst.exports as unknown as typeof wasm;
      const inOff = wasm.alloc(buf.length);
      new Uint8Array(wasm.memory.buffer).set(buf, inOff);
      for (const c of cases) {
        const len = wasm.diffCase(c.oldStart, c.oldEnd - c.oldStart, c.newStart, c.newEnd - c.newStart);
        if (len < 0) {
          // The banded search declined this case: answer it with the JS
          // fallback on the real strings.
          const oldText = JSON.parse('"' + buf.toString('utf8', c.oldStart, c.oldEnd) + '"') as string;
          const newText = JSON.parse('"' + buf.toString('utf8', c.newStart, c.newEnd) + '"') as string;
          answers.push({ text: runJs({ old: oldText, new: newText }) });
        } else {
          // Copy the body out now: the module reuses its output buffer.
          answers.push({ body: Buffer.from(new Uint8Array(wasm.memory.buffer, wasm.outPtr(), len)) });
        }
      }
    } catch {
      // WASM unavailable or failed: drop any partial answers and use JS.
      answers.length = 0;
      wasm = null;
    }
  }
}

if (answers.length === 0) {
  const parsed = JSON.parse(buf.toString('utf8')) as { id: string; input: unknown }[];
  for (const c of parsed) answers.push({ text: runJs(c.input) });
}

// Assemble /output/answers.json without JSON.stringify: the WASM bodies
// are already valid JSON string content; a JS answer is stringified alone.
const parts: Buffer[] = [Buffer.from('[', 'ascii')];
for (let i = 0; i < answers.length; i++) {
  if (i > 0) parts.push(Buffer.from(',', 'ascii'));
  const a = answers[i]!;
  if ('body' in a) {
    parts.push(Buffer.from('"', 'ascii'), a.body, Buffer.from('"', 'ascii'));
  } else {
    parts.push(Buffer.from(JSON.stringify(a.text), 'utf8'));
  }
}
parts.push(Buffer.from(']', 'ascii'));

mkdirSync(OUTPUT_DIR, { recursive: true });
writeFileSync(join(OUTPUT_DIR, 'answers.json'), Buffer.concat(parts));
