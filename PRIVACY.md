# Privacy Policy

**Subtitle Translator** — last updated 13 December 2026

Subtitle Translator is an open-source subtitle translation app. It runs as a web app at <https://tools.newzone.top/en/subtitle-translator>, as a desktop build for Windows, macOS and Linux, and as a command line tool. This policy describes what it does with your data. There is no account system, and no part of the app requires one.

## What stays on your device

- **Your subtitle files are parsed locally.** Timing — timecodes, cue numbers, ASS headers and VTT cue IDs — is stripped before anything is translated and put back afterwards, so it never leaves the device.
- **Only the dialogue text is sent for translation**, in batches of lines.
- **Settings, API keys, glossaries, translation history and the per-line cache are stored on your device**, not on a server of ours: in the browser's IndexedDB / localStorage for the web app, in the application data directory of the desktop build, and in `~/.translate-cli-cache.json` for the command line cache (change it with `--cache-file`).
- **Settings exported for sharing contain no secrets.** The export strips API keys, the relay address and provider-specific URLs, and refuses to import a relay address over an unsafe protocol.
- **There is no backend and no telemetry.** No accounts, no analytics, no crash reporting, no usage counters. Translation history is stored in your browser only.

## What leaves your device

Only the text you ask to translate, sent to the translation engine you select:

- **Translation services** — nine machine-translation APIs: DeepL, Google Translate, Azure Translate, DeepLX, Qwen-MT, TranslateGemma, MiLMMT, GTX and Edge. GTX and Edge are free public endpoints and are the zero-setup defaults; the others use a key you configure.
- **LLM providers and gateways** — the 28 providers and gateways listed in the README (DeepSeek, OpenAI, Claude, Gemini, Qwen, Kimi, Doubao, MiMo, Zhipu GLM, MiniMax, StepFun, Baidu ERNIE, Mistral, xAI, Cohere, YandexGPT and others; gateways such as OpenRouter, Groq, Cerebras, SiliconFlow, Nvidia NIM and Azure OpenAI) plus a **Custom** OpenAI-compatible endpoint for Ollama, LM Studio, llama.cpp, LiteLLM or any other service you point it at.

Whichever engine you pick is a third party: it receives the dialogue text (plus, in context mode, the surrounding lines) and its own privacy policy governs what it does with it. If you point the app at a model on your own machine, nothing leaves the machine.

### The built-in relay

Some providers refuse requests made directly from a browser (CORS). For those, and only while the relay is switched on, requests are routed through the built-in relay: a Cloudflare Worker at `llm-proxy.api2026.workers.dev`, operated by this project.

- The relay forwards your request — including the provider API key you configured and the dialogue being translated — to the provider you selected, and returns the provider's response. It adds no account, cookie or identifier of its own.
- It is a pass-through, not a record: the project keeps no browsable history of your translations.
- You can avoid it: switch the relay off where the provider accepts a direct request, or set **API settings → Relay address** to a compatible relay you run yourself. The command line tool does not use the relay unless you pass `--relay`.

## Retention and deletion

- **On our side:** nothing is retained. The app has no backend, no account and no server-side history, so there is no stored copy to delete or export.
- **On your device:** history, cache, glossaries and settings stay until you remove them. Clear an entry or the whole history in the app, clear site data for the web app, delete the cache and settings from the desktop app's data directory, or delete `~/.translate-cli-cache.json` for the CLI. Uninstalling the desktop build removes the rest.

## Security

Keys and settings are kept in local storage and sent only to the engine you chose — directly, or through the relay described above — over HTTPS. The relay address is validated so that a shared settings file cannot silently redirect your key to another host. The app asks for no password and holds no credentials of ours.

## Children

The app is a general-purpose translation tool, not directed at children, and it does not knowingly collect personal information from anyone.

## Changes

Changes to this policy are committed to this file and dated at the top.

## Contact

Questions or corrections: open an issue at <https://github.com/rockbenben/subtitle-translator/issues>.
