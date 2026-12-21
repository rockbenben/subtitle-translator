<h1 align="center">
⚡️ Subtitle Translator
</h1>
<p align="center">
    <em>Batch-translate subtitles into 130+ languages without touching the timing</em>
</p>

<p align="center">
    <b>English</b> · <a href="./README.zh.md">简体中文</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="https://tools.newzone.top/en/subtitle-translator"><b>▶ Translate subtitles in the browser</b></a> · <a href="https://github.com/rockbenben/subtitle-translator/releases/latest">⬇ Desktop app</a>
</p>

![Subtitle Translator input area and configuration](./public/img/subtitle-translator-en.webp)

Paste a subtitle file into a general-purpose translator and two things go wrong: the model rewrites your timecodes, and you can only do one file at a time. Subtitle Translator lifts the timing out locally and sends **only the dialogue** to the engine — the timeline cannot be touched — then takes a whole season in one drop.

Free, and the web app runs entirely in your browser: parsing, requests and cache stay on your machine, and subtitle text and API keys never reach a server of ours. No account and no key — the built-in free engines translate out of the box.

## Supported formats

| Format | What it handles |
| --- | --- |
| **.srt** | Standard and variant timecodes (bare seconds, `MM:SS`, 1–3 digit milliseconds, 100+ hours); bilingual as SRT or ASS. |
| **.ass / .ssa** | Source styles preserved and line-leading position tags like `\an8` restored; bilingual as a second Dialogue line, optionally re-styled. |
| **.vtt** | NOTE / STYLE / REGION blocks skipped instead of translated; `<c.classname>` and karaoke timestamps handled on VTT→SRT. |
| **.sbv** | YouTube-style timecodes; bilingual stacks both languages in the same cue. |
| **.lrc** | Karaoke lines with several time tags; bilingual keeps both languages on one lyric line. |

All six are detected from the file content, and all six support bilingual output.

- **Encodings** — UTF-8, UTF-16, GBK and Shift-JIS are detected per file, with a UTF-8 fallback.
- **Languages** — 130+ source and target languages, source defaulting to auto-detect; the interface is translated into 19.
- **Platforms** — any current browser, or the desktop build for Windows, macOS and Linux. The "export to folder" picker is Chromium-only; elsewhere files land in your download folder.

## What it does

- **Whole-season batches** — batches save automatically and report how many source files succeeded or failed. If saving fails, use **Retry export** while the results are still available.
- **Single-file preview** — switch languages to review translations before saving. Turn on **Auto export** to save immediately and keep the preview.
- **ZIP export** — Translation batches save files separately by default. Turn on **Download as ZIP** to package multiple outputs. A single output saves directly. Large batches can span multiple ZIP files, and oversized outputs save separately. The export folder only controls where files are saved.
- **Retrying saves** — Use **Resume translation** to continue an interrupted translation. If only saving failed, use **Retry export** to save the pending output without translating again. Bilingual and translated-only versions count as separate outputs when both are selected. Review edits are reflected in the exported subtitles.
- **About a second per episode** — chunked compression plus parallel requests; the free GTX endpoint is a little slower.
- **Several targets in one pass** — pick multiple target languages and get one file each (`movie.zh.srt`, `movie.fr.srt`).
- **Timing never reaches the model** — timecodes, cue numbers, ASS headers and VTT cue IDs are stripped locally and re-inserted afterwards, so prompts only have to cover style.
- **Bilingual subtitles** — translation above or below the original; SRT and VTT sources export to ASS with separate styles per language; native ASS keeps its own styles or gets re-laid out.
- **ASS style presets** — seven presets (default, dual-tone, cinematic, anime, streaming, boxed, large) plus your own font, size, colours, outline and box.
- **Line-by-line review** — search, edit and reset lines side by side with the original. When both versions are enabled, save bilingual subtitles, the translation alone or both files.
- **Glossary** — term pairs per target language, saved as presets and imported or exported as TSV, so names stay consistent across a season.
- **Live results** — translated lines stream into the result panel during the run, with failed lines flagged for a retry.
- **History and comparisons** — every tool keeps a local history; the same file and language can be compared across models and runs.
- **Resumable cache** — each line is cached in IndexedDB, so a refresh, a rate-limit wall or a `Ctrl-C` only costs the part still missing.
- **Subtitle extraction** — strip cues and timecodes to plain text (copied to the clipboard) for summaries, scripts or an AI proofreading pass.
- **Command line** — `yarn cli` runs the same engine, parsers and cache in a terminal — see [Command line](#command-line).

## Quick start

Starting with audio or video and no subtitles? Transcribe it on Windows with [FunASR Subtitle](https://github.com/rockbenben/funasr-subtitle), export an SRT, then import it here.

1. Open <https://tools.newzone.top/en/subtitle-translator>, or install the [desktop app](https://github.com/rockbenben/subtitle-translator/releases/latest).
2. Drop in one file, a whole season, or just paste the subtitle text.
3. Choose your target languages and output mode, then press **Translate**. Bilingual filenames include `.bilingual` before the extension.

![Bilingual review: source and translation side by side](./public/img/subtitle-translator-en-result.webp)

Prefer a terminal? `yarn cli` drives the same engine headlessly — see [Command line](#command-line).

## Translation engines

Nine traditional machine-translation APIs, plus 28 LLM providers and gateways. GTX and Edge need no configuration at all: they are the zero-setup defaults, and each is the other's fallback.

| API | Quality | Stability | Free tier |
| --- | --- | --- | --- |
| **DeepL** | ★★★★★ | ★★★★☆ | 500K chars/month |
| **Google Translate** | ★★★★☆ | ★★★★★ | 500K chars/month |
| **Azure Translate** | ★★★★☆ | ★★★★★ | 2M chars/month (first 12 months) |
| **DeepLX (Free)** | ★★★★☆ | ★★★☆☆ | Self-host or free public endpoints |
| **Qwen-MT** | ★★★★☆ | ★★★★☆ | Alibaba DashScope quota |
| **TranslateGemma** | ★★★★☆ | ★★★★☆ | Self-host (LM Studio / Ollama / etc.) |
| **MiLMMT** | ★★★★☆ | ★★★★☆ | Self-host (LM Studio / llama.cpp / koboldcpp) |
| **GTX API (Free)** | ★★★☆☆ | ★★★☆☆ | Free (rate-limited) |
| **Edge API (Free)** | ★★★★☆ | ★★★☆☆ | Free (rate-limited) |

**LLM providers**: DeepSeek, OpenAI, Claude, Gemini, Qwen, Kimi (Moonshot), Doubao (Volcengine), Xiaomi MiMo, Zhipu GLM, MiniMax, StepFun, Baidu ERNIE (Qianfan), Mistral, xAI (Grok), Cohere, YandexGPT, Volcengine Coding Plan, Alibaba Bailian Token Plan.

**Gateways**: OpenRouter, OpenCode Console, OpenCode Go, TokenHub (Tencent), Groq, Cerebras, SiliconFlow, Nvidia NIM and Azure OpenAI — plus **Custom (OpenAI-compatible)** for Ollama, LM Studio, llama.cpp, LiteLLM or any other endpoint that speaks the OpenAI shape.

LLM modes add editable system and user prompts, a temperature dial and per-provider thinking effort. Context mode sends surrounding lines with each batch: **concurrent lines** (default 20) and **context lines** (default 50) trade rate limits for coherence.

**Which engine?** Machine translation is cheap or free but reads flat. LLMs bill per token and produce far more natural dialogue — DeepSeek is the value pick for whole seasons, Claude and GPT the most natural, Gemini's large context handles book-length subtitles.

**CORS** — providers that refuse browser requests are routed through the built-in relay; point **API settings → Relay address** at your own relay Worker to use that instead.

## Limitations

- Models under ~70B, and small local models, can drop or misalign lines in context mode; mainstream large models (Claude, GPT, DeepSeek, Gemini) are the safe choice.
- Format conversion needs a real translation pass — identical source and target languages are rejected, so SRT → ASS means translating too.
- Providers that block browser requests only work through the relay.
- The "export to folder" picker is Chromium-only.

## Command line

`yarn cli` translates files headlessly over the **same** engine as the web app — same parsers, same retry and rate-limit handling, same cache keys. Configure the service once in the browser, hit **Export settings**, and hand the JSON to the CLI; nothing has to be re-entered.

```bash
yarn install   # once

# A whole season into Chinese on the free GTX API — no key, no config.
yarn cli -i s01e01.srt -i s01e02.srt -t zh

# Two targets in one pass, bilingual, using your exported keys/prompts/glossary.
yarn cli -i movie.srt -t zh -t ja --bilingual -s ~/subtitle-settings.json -o out/

# A local model — nothing leaves the machine.
yarn cli -i movie.ass -t zh -m llm --url http://localhost:11434/v1 --model qwen3

# One-off override on top of a settings file.
yarn cli -i movie.vtt -t de -m deepseek --api-key sk-xxx
```

Output lands beside the input (or in `-o <dir>`) as `movie.zh.srt`. Bilingual runs add `.bilingual` before the extension, and for `.srt` / `.vtt` sources they default to ASS with separate styles per line — `movie.zh.bilingual.ass`. Pass `--bilingual-format srt` to stay in SRT.

| Option | Meaning |
| --- | --- |
| `-i, --input <file>` | Input file. Repeatable. |
| `-t, --to <lang>` | Target language. Repeatable. Default `zh`. |
| `-f, --from <lang>` | Source language. Default `auto`. |
| `-m, --method <id>` | Service id. Default `gtxFreeAPI`; `--list-methods` prints them all. |
| `-s, --settings <file>` | Settings JSON exported from the web UI (keys, prompts, glossary, retry…). |
| `-o, --out-dir <dir>` | Output directory. Default: next to each input. |
| `--api-key` · `--url` · `--model` | One-off overrides for the chosen service. |
| `--bilingual` · `--original-first` · `--bilingual-format <ass\|srt>` | Bilingual output and its order. |
| `--ass-rebuild` | Native ASS bilingual output: rebuild with the `--ass-style-preset` style instead of keeping source styles (same as the web UI's "re-layout"). |
| `--ass-style-preset <preset>` | Style preset for generated bilingual ASS: `default`, `bilingual`, `cinematic`, `anime`, `streaming`, `boxed`, `large`. Default `default`. |
| `--no-ass-auto-wrap` | Turn off width-aware line wrapping in bilingual ASS output (on by default). |
| `--no-context` | Turn off context-aware LLM batching (on by default for subtitles). |
| `--no-cache` · `--cache-file <file>` | Cache control. Default `~/.translate-cli-cache.json`. |
| `--relay` · `--no-relay` | Route through the API relay. Off by default — Node has no CORS to work around. |
| `--format <fmt>` | Force a format instead of inferring it from the extension. |

Subtitles are not the only input: the same command handles Markdown (`.md` and `.markdown` — code blocks, links and LaTeX protected by default) and JSON locale files (`.json` — keys untouched, values translated). `yarn cli --list-formats` prints the mapping, `yarn cli --help` the full option list including the Markdown-specific flags.

Runs are resumable: every translated line is cached, so re-running after a `Ctrl-C`, a rate-limit wall, or a handful of failed lines only pays for what is still missing.

Exit codes: `0` everything translated · `1` finished but some lines soft-failed (kept as source text in the output) or a file failed · `2` bad invocation · `130` cancelled.

## Run it yourself

Node.js >= 24 and Yarn (or npm / pnpm).

```bash
git clone https://github.com/rockbenben/subtitle-translator.git
cd subtitle-translator

yarn install
yarn dev        # http://localhost:3000
yarn build      # production build
```

For containers, `docker build -t subtitle-translator .` produces an image that serves on port 3000.

## Documentation

Configuration, [API setup](https://docs.newzone.top/en/guide/translation/api.html) and self-hosting live in the [official documentation](https://docs.newzone.top/en/guide/translation/subtitle-translator/), with a [deploy guide](https://docs.newzone.top/en/guide/translation/subtitle-translator/deploy.html) and [answers to the usual questions](https://docs.newzone.top/en/guide/translation/faq.html).

## Contributing

Contributions are welcome! Feel free to open issues and pull requests.

1. Fork the repo and create a feature branch
2. Run `yarn` and `yarn dev` locally
3. Add tests / docs when applicable
4. Submit a PR with a clear description
