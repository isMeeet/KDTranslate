// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 KD Jayakody

// Owns the translation engine, so that typing never waits for it.
//
// in:  { type: "load", from }              fetch what this direction needs
//      { type: "translate", id, from, text }   replaces the previous request
// out: { type: "progress", from, loaded, total }, { type: "ready", from },
//      { type: "output", id, text, stage, ms }, { type: "error", message }
// `from` is 0 for English to Sinhala and 1 for Sinhala to English.

const SIZES = { core: 25417297, en: 3379341, en_in: 7045355, en_out: 7479962, si: 3400159, si_in: 6970604, si_out: 7396488 };
const NEEDS = [["core", "en", "si", "en_in", "si_out"], ["core", "en", "si", "si_in", "en_out"]];
const CACHE = "ensi-models-1";

const SLICE_MS = 10;        // work between two looks at the mailbox
const SHOW_PARTIAL_MS = 160; // quicker translations appear in one go
const REFINE_AFTER_MS = 280; // typing pause before the careful pass

let engine;                  // promise of { x, h }
let loaded = new Map();      // pack name -> promise
let queue = Promise.resolve(); // the engine reads one pack at a time
const ready = [false, false];
let job = null;
let out = { p: 0, n: 0 };    // buffer for the engine's output

const channel = new MessageChannel();
let resume;
channel.port1.onmessage = () => resume();
const nextTask = () => new Promise((r) => { resume = r; channel.port2.postMessage(0); });

async function start() {
  const url = new URL("ensi.wasm", import.meta.url);
  const { instance } = await WebAssembly.instantiateStreaming(fetch(url), {});
  const x = instance.exports;
  x.__wasm_call_ctors();
  const h = x.ensi_new();
  if (!h) throw new Error("Not enough memory for the translation engine.");
  return { x, h };
}

/** Lend `bytes` to `call(pointer, length)` for the length of the call. */
function lend(x, bytes, call) {
  const p = x.blood_alloc(bytes.length, 16) >>> 0;
  if (!p && bytes.length) throw new Error("Not enough memory.");
  new Uint8Array(x.memory.buffer, p, bytes.length).set(bytes);
  const result = call(p, bytes.length);
  x.blood_free(p, bytes.length);
  return result;
}

const packUrl = (name) => new URL(`models/${name}.ttpack.gz`, import.meta.url);
const openCache = async () => self.caches?.open(CACHE).catch(() => null);

async function fetchPack(name) {
  const url = packUrl(name);
  const cache = await openCache();
  const hit = await cache?.match(url);
  if (hit) return hit;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download the ${name} model (${response.status}).`);
  // Saved as plain bytes, since Chromium can refuse to save a big download as it
  // arrives. If saving fails (a full disk), it just downloads again next time.
  if (cache) {
    response.clone().arrayBuffer().then((bytes) => cache.put(url, new Response(bytes))).catch(() => {});
  }
  return response;
}

/** The unpacked bytes, also when the server already undid the compression. */
async function unpack(response, onBytes) {
  const reader = response.body.getReader();
  const first = await reader.read();
  const zipped = first.value?.[0] === 0x1f && first.value?.[1] === 0x8b;
  const counted = new ReadableStream({
    start(c) { if (first.done) c.close(); else { onBytes(first.value.length); c.enqueue(first.value); } },
    async pull(c) {
      const { done, value } = await reader.read();
      if (done) return c.close();
      onBytes(value.length);
      c.enqueue(value);
    },
  });
  return zipped ? counted.pipeThrough(new DecompressionStream("gzip")) : counted;
}

function loadPack(name, onBytes) {
  if (loaded.has(name)) return loaded.get(name);
  const response = fetchPack(name);
  response.catch(() => {}); // reported by the queue below
  const done = queue.then(async () => {
    const { x, h } = await engine;
    const reader = (await unpack(await response, onBytes)).getReader();
    let state = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      state = lend(x, value, (p, n) => x.ensi_feed(h, p, n));
      if (state < 0) throw new Error(`The ${name} model file is damaged.`);
    }
    if (state !== 1) throw new Error(`The ${name} model file is incomplete.`);
  });
  // Do not read a bad saved copy again.
  done.catch(async () => (await openCache())?.delete(packUrl(name))).catch(() => {});
  queue = done.catch(() => {});
  loaded.set(name, done);
  return done;
}

const loading = [null, null];
function load(from) {
  return (loading[from] ??= (async () => {
    engine ??= start();
    const total = NEEDS[from].reduce((sum, name) => sum + SIZES[name], 0);
    let bytes = 0;
    let shown = 0;
    const progress = (n) => {
      bytes += n;
      if (bytes - shown > total / 200) {
        shown = bytes;
        postMessage({ type: "progress", from, loaded: Math.min(bytes, total), total });
      }
    };
    await Promise.all(NEEDS[from].map((name) => {
      if (loaded.has(name)) { bytes += SIZES[name]; return loaded.get(name); }
      return loadPack(name, progress);
    }));
    ready[from] = true;
    postMessage({ type: "ready", from });
    if (job?.from === from) run(job).catch(fail);
  })().catch(fail));
}

/** Report an error and drop the engine: the next "load" starts a new one. */
function fail(e) {
  engine = undefined;
  loaded = new Map();
  queue = Promise.resolve();
  loading.fill(null);
  ready.fill(false);
  out = { p: 0, n: 0 };
  postMessage({ type: "error", message: e.message });
}

const decoder = new TextDecoder();
function output({ x, h }) {
  for (;;) {
    const n = x.ensi_output(h, out.p, out.n);
    if (n <= out.n) return decoder.decode(new Uint8Array(x.memory.buffer, out.p, n));
    if (out.n) x.blood_free(out.p, out.n);
    out = { n: n * 2, p: x.blood_alloc(n * 2, 16) >>> 0 };
  }
}

/** Translate `j`, quickly first and then carefully, until a newer job comes. */
async function run(j) {
  const e = await engine;
  if (job !== j) return;
  const { x, h } = e;
  const bytes = new TextEncoder().encode(j.text);
  const t0 = performance.now();
  for (const [stage, width] of [["quick", 1], ["final", 4]]) {
    if (stage === "final") {
      await new Promise((r) => setTimeout(r, REFINE_AFTER_MS));
      if (job !== j) return;
    }
    if (lend(x, bytes, (p, n) => x.ensi_begin(h, j.from, width, p, n)) < 0) return;
    const began = performance.now();
    for (let more = 1; more; ) {
      const slice = performance.now();
      while (more && performance.now() - slice < SLICE_MS) {
        more = x.ensi_step(h);
        if (more < 0) throw new Error("The translation engine stopped.");
      }
      if (!more) break;
      if (stage === "quick" && performance.now() - t0 > SHOW_PARTIAL_MS) {
        postMessage({ type: "output", id: j.id, text: output(e), stage: "partial" });
      }
      await nextTask();
      if (job !== j) return;
    }
    postMessage({ type: "output", id: j.id, text: output(e), stage, ms: performance.now() - began });
  }
}

self.onmessage = ({ data }) => {
  if (data.type === "load") load(data.from);
  if (data.type === "translate") {
    job = data;
    if (ready[data.from]) {
      run(data).catch(fail);
    }
  }
};
