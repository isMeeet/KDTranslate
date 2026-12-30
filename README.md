# English ⇄ Sinhala, in the browser

Translates as you type. The engine is written in [Blood](https://blood-lang.org)
and compiled to WebAssembly. Text never leaves the device.

By [KD Jayakody](https://github.com/kdjayakody).

- The engine is 114 KB (52 KB gzipped).
- Short sentences appear in about 40 to 80 ms on an Apple silicon Mac.
- The models are a one-time download: about 47 MB for one direction, 61 MB for both.

The models are small, so translations contain mistakes, especially in names and
long sentences. Check anything important.

## Run

```sh
python3 -m http.server 8766 --bind 127.0.0.1 --directory web
```

Then open <http://localhost:8766>. Any static host works: upload the `web` folder.
Nothing needs special headers. The model files are saved in the browser after
the first visit.

## Build and test

```sh
./build.sh                 # writes web/ensi.wasm; needs blood and wasm-ld
cd engine && blood test && blood check && blood lint
```

Built with Blood 0.0.28, which is pre-alpha: newer releases may need changes.

## Layout

| Path | What it does |
|---|---|
| `engine/kernels.blood` | SIMD matrix multiplication on 2-bit and 4-bit weights |
| `engine/store.blood` | Reads the model files as they arrive |
| `engine/model.blood` | The transformer: encoder and decoder |
| `engine/search.blood` | Greedy and beam search |
| `engine/vocab.blood` | Text to tokens and back |
| `engine/text.blood` | Splits sentences; keeps emoji and unknown letters as they are |
| `engine/lib.blood` | The engine: work in small steps, finished sentences are remembered |
| `engine/wasm.blood` | The functions JavaScript calls |
| `web/worker.js` | Downloads the models and runs the engine off the main thread |
| `web/index.html` | The page |

Each keystroke starts a quick pass (greedy). After a short pause a careful pass
(beam 4) replaces it. A new keystroke cancels either one.

## Using the engine from JavaScript

`web/worker.js` is a complete client. The calls are:

| Call | Result |
|---|---|
| `ensi_new()` | engine handle (a BigInt), 0 if out of memory |
| `ensi_feed(h, ptr, len)` | 1 file complete, 0 needs more, -2 bad file |
| `ensi_begin(h, from, width, ptr, len)` | 0 started, -1 bad input, -3 model not loaded |
| `ensi_step(h)` | 1 more to do, 0 done |
| `ensi_output(h, ptr, len)` | length of the translation so far |
| `ensi_free(h)` | releases the engine |

`from` is 0 for English to Sinhala and 1 for Sinhala to English. `width` is 1 to 4.
Call `__wasm_call_ctors()` once first. After a trap, throw the instance away.

## License

Copyright 2026 KD Jayakody. Licensed under the [Apache License 2.0](LICENSE):
you may use, change and share it, also commercially, if you keep the license and
the [NOTICE](NOTICE).

## Credits

The model files, their format and the network design come from
[tinytranslate](https://github.com/dkaraush/tinytranslate) by dkaraush, also
under the Apache License 2.0 (see `web/models/LICENSE`). The engine here is a new
implementation in Blood.
