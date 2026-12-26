# Privacy Policy

**Subtitle Translator** — last updated 13 December 2026

Subtitle Translator is a free, MIT-licensed subtitle translation app maintained by [rockbenben](https://github.com/rockbenben). It ships as a static web app at <https://tools.newzone.top/en/subtitle-translator>, as a desktop build for Windows, macOS and Linux, and as a command line tool (`yarn cli`). This policy describes what it does with your data. There is no account and no sign-in, and nothing in the app asks for one.

## What stays on your device

- **Your subtitle files are parsed locally.** Timing — timecodes, cue numbers, ASS headers and VTT cue IDs — is stripped before anything is translated and put back afterwards, so it never leaves the device.
- **Only the dialogue text is sent for translation.** With LLM engines the prompts, glossary terms and surrounding context lines that you configured travel with it; the file itself does not.
- **Cache, history and settings live in your own storage**, not on a server of ours. In the web app and the desktop build's webview that means the browser profile: the per-line translation cache (IndexedDB `tools-by-ai` / `translation-cache`), translation history (`tools-by-ai-translation-history`, holding file name, languages, provider, model, timing, status and the translated text, so you can compare runs), and settings in `localStorage` — provider configurations including API keys, prompts, glossaries and the relay address, stored in plain text. On desktop the same data sits in the app's local data directory. The CLI keeps its cache in `~/.translate-cli-cache.json` (change it with `--cache-file`, turn it off with `--no-cache`).
- **Settings exported for sharing contain no secrets.** A *shareable* export strips API keys and the relay address; a *backup* export keeps them so the file restores your setup — treat it like a password file.
- **There is no analytics, telemetry or crash reporting.** No tracking SDKs, no cookie calls, no usage counters, no account to tie anything to.

## What leaves your device

Only what is needed to translate, and only to the engine you select.

### The translation engine you choose

The app ships nine machine-translation services (DeepL, Google Translate, Azure Translate, DeepLX, Qwen-MT, TranslateGemma, MiLMMT, GTX and Edge), the LLM providers and gateways listed in the README (DeepSeek, OpenAI, Claude, Gemini, Qwen, Kimi, Doubao, MiMo, Zhipu GLM, MiniMax, StepFun, Baidu ERNIE, Mistral, xAI, Cohere, YandexGPT, OpenRouter, Groq, Cerebras, SiliconFlow, Nvidia NIM, Azure OpenAI and others) and a **Custom** OpenAI-compatible address for Ollama, LM Studio, llama.cpp, LiteLLM or anything else you point it at.

Whichever you pick is a third party: it receives the dialogue text and, where relevant, your provider key, prompts and glossary terms. Its own privacy policy governs what it does with them, and we can neither see nor delete what it holds. A Custom address on your own machine means nothing leaves the machine at all.

### Project-operated endpoints

A few providers cannot be called directly from the app, so the project runs small pass-through endpoints for them. They exist to forward one request and return one response:

- **The LLM relay** — a Cloudflare Worker at `llm-proxy.api2026.workers.dev`, used for providers that reject direct browser requests. It receives the text being translated, prompts and glossary terms, and **your API key** (the forwarded `Authorization` / `x-api-key` headers), and passes them to that provider's official endpoint. It is not an open proxy — only its allowlisted upstream endpoints are forwarded, so custom, local and private addresses always go direct. It is switched on by default only for Yandex, OpenCode Console, OpenCode Go, TokenHub and the Volcengine / Alibaba plans; you can turn it off per provider, or point **API settings → Relay address** at a relay you run yourself. The command line tool does not use it unless you pass `--relay`.
- **The free-engine endpoints** — GTX goes to `translate-pa.googleapis.com` with a public key built into the app, Edge to `edge.microsoft.com/translate/translatetext`, and the free DeepLX option to a shared instance at `deeplx-serverless.api2026.workers.dev`. These need no key of yours.
- **The DeepL / Nvidia proxy** — in the hosted web build these two calls go through `api-translate.aishort.top` so the browser can reach them; the repo's own routes serve development and Docker builds.

The project does not keep a browsable history of your translations from these endpoints, and there is no account to attach one to. The endpoints run on Cloudflare, which processes requests in transit under its own privacy terms.

### Update checks

The desktop build asks GitHub for `releases/latest/download/latest.json` to find a new version, and the web app is served by its host; those requests carry no subtitle text but are ordinary web requests visible to GitHub or the host.

## Retention and deletion

- **On our side** — no history is stored, so there is no profile or translation archive to request, export or delete.
- **On your device** — cache, history, glossaries and keys stay until you remove them: **Clear cache** in the translation settings, clear all history or a single entry in the history drawer, clear the API key field or remove a provider configuration, or clear site data for the web app / uninstall the desktop build, which removes its webview data. For the CLI, delete `~/.translate-cli-cache.json` (and its `.lock`) or run with `--no-cache`.
- **Already sent** — deleting local data does not recall anything a provider already received. Ask that provider for deletion under its own policy.

## Security

API keys and settings sit on your device in plain text and are sent only to the engine you chose — through the relay only when it is on — over HTTPS. A Custom address may be plain HTTP if you configure it that way. Anyone with access to your browser profile, your desktop app data directory or a backup settings file can read your keys, so use scoped keys and rotate anything you think has leaked. The relay address is validated so a shared settings file cannot silently redirect your key to another host.

## Children

The app is a general-purpose translation tool, not directed at children, and it collects no personal information from anyone knowingly.

## Changes

Changes to this policy are committed to this file and dated at the top.

## Contact

Questions or corrections: open an issue at <https://github.com/rockbenben/subtitle-translator/issues>.
