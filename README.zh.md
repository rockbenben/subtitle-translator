<h1 align="center">
⚡️ Subtitle Translator
</h1>
<p align="center">
    <em>批量翻译整季字幕，时间轴碰不到，支持 130+ 种语言</em>
</p>

<p align="center">
    <a href="./README.md">English</a> · <b>简体中文</b>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="https://tools.newzone.top/zh/subtitle-translator"><b>▶ 在浏览器里翻译字幕</b></a> · <a href="https://github.com/rockbenben/subtitle-translator/releases/latest">⬇ 桌面版</a>
</p>

![字幕翻译器的输入区与配置项](./public/img/subtitle-translator-zh.webp)

把字幕文件丢进通用翻译器，会遇到两件麻烦：模型顺手改掉你的时间码，而且只能一个文件一个文件来。字幕翻译器在本地剥离时间轴，**只把台词发给引擎**——时间线碰不到——然后一次拖进整季。

免费，网页版全程在浏览器里跑：解析、请求和缓存都留在本机，字幕内容和 API Key 不会流到我们的服务器。不用注册，也不用配 Key——内置的免费引擎开箱即用。

## 支持格式

| 格式 | 处理能力 |
| --- | --- |
| **.srt** | 标准时间码与各种真实变体（裸秒数、`MM:SS`、1–3 位毫秒、100+ 小时）；双语导出为 SRT 或 ASS。 |
| **.ass / .ssa** | 源样式保留，行首位置标签（如 `\an8`）译后还原；双语为第二条 Dialogue 行，也可按预设重新排版。 |
| **.vtt** | NOTE / STYLE / REGION 块跳过不译；VTT→SRT 时处理 `<c.classname>` 与卡拉 OK 时间戳。 |
| **.sbv** | YouTube 风格时间码；双语在同一条 cue 里叠两行。 |
| **.lrc** | 一行带多个时间标签的卡拉 OK 行；双语留在同一行歌词里。 |

六种格式都按文件内容自动识别，都支持双语输出。

- **编码**：UTF-8、UTF-16、GBK、Shift-JIS 按文件自动识别，识别失败回退 UTF-8。
- **语言**：130+ 种源语言与目标语言，源语言默认自动检测；界面本身支持 19 种语言。
- **平台**：任意主流浏览器，或 Windows、macOS、Linux 的桌面版。「导出到文件夹」只在 Chromium 内核可用，其他浏览器落在下载目录。

## 能做什么

- **整季批量**　多文件翻译自动保存，结束后可查看处理数量。保存失败时，可在结果保留期间点击「重试导出」。
- **单文件预览**　默认先预览，可切换语言核对译文。开启「自动导出」后会立即保存，仍可在预览中重新导出。
- **ZIP 导出**　翻译批处理默认逐个保存；开启「打包为 ZIP 下载」后，多份输出才打包。单份结果直接保存；大批量可按大小分卷，超大文件单独保存。导出目录只决定保存位置。
- **续译与补存**　翻译中断时点「继续翻译」。如果只是保存失败，点「重试导出」补存现有译文，不用重译。同时选中双语和纯译文时，两种版本是独立输出。导出会保留校对修改。
- **一集约一秒**：分块压缩 + 并行请求；免费 GTX 接口稍慢一点。
- **一次多语**：勾选多个目标语言，每种各出一份文件（`movie.zh.srt`、`movie.fr.srt`）。
- **时间轴不经过模型**：时间码、序号、ASS 头、VTT cue id 在本地剥离、译完回填，提示词只管风格。
- **双语字幕**：译文插在原文上方或下方；SRT / VTT 源可导出为原文、译文分样式的 ASS；原生 ASS 可沿用源样式，也可重新排版。
- **ASS 样式预设**：七款预设（默认、双色、电影、番剧、流媒体、底框、大字号），字体、字号、颜色、描边与底框都能改。
- **逐行校对**　对照原文搜索、修改或还原译文。选择同时输出两版时，可保存双语字幕、纯译文或两份文件。
- **术语表**：按目标语言维护词条，可存为预设、导入导出 TSV，整季译名保持一致。
- **实时结果**：翻译过程中逐行滚出译文，失败行单独标出、可重试。
- **历史与对比**：每个工具各有本地历史，同一文件同一语言可跨模型、跨批次对比。
- **可续跑缓存**：每一行都进 IndexedDB，刷新页面、撞上限流或 `Ctrl-C` 之后，只为还缺的那部分付费。
- **字幕提取**：剥离 cue 与时间码，导出纯文本（自动进剪贴板），用于总结、剧本或让 AI 再校对。
- **命令行**：`yarn cli` 在终端跑同一套引擎、解析器与缓存，见[命令行](#命令行)。

## 快速开始

只有视频或音频，还没有字幕？先用 [FunASR Subtitle](https://github.com/rockbenben/funasr-subtitle) 在 Windows 上转写并导出 SRT，再导入字幕翻译器。

1. 打开 <https://tools.newzone.top/zh/subtitle-translator>，或安装[桌面版](https://github.com/rockbenben/subtitle-translator/releases/latest)。
2. 拖入一份字幕、整季文件，或者直接粘贴字幕文本。
3. 选好目标语言和输出模式，点「翻译」。双语字幕文件名会在扩展名前加上 `.bilingual`。

![双语对照校对：原文与译文并排](./public/img/subtitle-translator-zh-result.webp)

习惯终端？`yarn cli` 跑的是同一套引擎，见[命令行](#命令行)。

## 翻译引擎

9 种传统翻译 API，另有 28 种 LLM 与网关。GTX 与 Edge 完全免配置，是开箱即用的默认项，且互为备胎。

| API 类型 | 翻译质量 | 稳定性 | 免费额度 |
| --- | --- | --- | --- |
| **DeepL** | ★★★★★ | ★★★★☆ | 每月 50 万字符 |
| **Google Translate** | ★★★★☆ | ★★★★★ | 每月 50 万字符 |
| **Azure Translate** | ★★★★☆ | ★★★★★ | 前 12 个月每月 200 万字符 |
| **DeepLX（免费）** | ★★★★☆ | ★★★☆☆ | 自部署或公共免费节点 |
| **Qwen-MT** | ★★★★☆ | ★★★★☆ | 阿里云百炼（DashScope）配额 |
| **TranslateGemma** | ★★★★☆ | ★★★★☆ | 自部署（LM Studio / Ollama 等） |
| **MiLMMT** | ★★★★☆ | ★★★★☆ | 自部署（LM Studio / llama.cpp / koboldcpp） |
| **GTX API（免费）** | ★★★☆☆ | ★★★☆☆ | 免费（有频率限制） |
| **Edge API（免费）** | ★★★★☆ | ★★★☆☆ | 免费（有频率限制） |

**大模型**：DeepSeek、OpenAI、Claude、Gemini、Qwen、Kimi（Moonshot）、Doubao 豆包（Volcengine）、Xiaomi MiMo、Zhipu GLM、MiniMax、StepFun 阶跃星辰、Baidu ERNIE 文心（千帆）、Mistral、xAI（Grok）、Cohere、YandexGPT、Volcengine Coding Plan、阿里云百炼 Token Plan。

**网关**：OpenRouter、OpenCode Console、OpenCode Go、TokenHub（腾讯）、Groq、Cerebras、SiliconFlow、Nvidia NIM、Azure OpenAI，以及 **Custom（OpenAI 兼容）**——Ollama、LM Studio、llama.cpp、LiteLLM 或任何 OpenAI 形状的端点。

大模型模式另外提供可改的 system / user 提示词、温度调节和按 provider 单独的思考强度。上下文模式会给每批请求带上前后文：**并发行数**（默认 20）与**上下文行数**（默认 50），在限流和连贯性之间取舍。

**用哪个？** 机器翻译便宜甚至免费，但对白语感平庸。大模型按 token 计费，译文明显更自然——整季大批量首选 DeepSeek，口语化质量首选 Claude 与 GPT，超长字幕用 Gemini 的大上下文。

**CORS**：被浏览器直连挡住的服务走内置中转；在 **API 设置 → 中转地址** 填你自己部署的中转 Worker，就改走那一份。

## 限制

- 70B 以下的模型和本地小模型在上下文模式下容易丢行或错位；稳妥起见用主流在线大模型（Claude、GPT、DeepSeek、Gemini）。
- 格式转换需要真的跑一次翻译——源语言与目标语言相同会被拒绝，所以 SRT → ASS 也等于翻一遍。
- 挡住浏览器请求的服务只能走中转。
- 「导出到文件夹」只在 Chromium 内核可用。

## 命令行

`yarn cli` 在终端里跑的是**同一套**引擎——同样的解析器、同样的重试与限流处理、同样的缓存键。在浏览器里配好服务后点「导出设置」，把那份 JSON 交给 CLI 即可，无需重填任何配置。

```bash
yarn install   # 只需一次

# 整季翻成中文，走免费 GTX，无需 key、无需配置
yarn cli -i s01e01.srt -i s01e02.srt -t zh

# 一次两种目标语言 + 双语字幕，复用导出的 key / 提示词 / 术语表
yarn cli -i movie.srt -t zh -t ja --bilingual -s ~/subtitle-settings.json -o out/

# 本地模型，数据不出本机
yarn cli -i movie.ass -t zh -m llm --url http://localhost:11434/v1 --model qwen3

# 在设置文件基础上临时覆盖
yarn cli -i movie.vtt -t de -m deepseek --api-key sk-xxx
```

产物默认写在输入文件旁边（或 `-o <dir>`），命名为 `movie.zh.srt`。双语会在扩展名前追加 `.bilingual`；`.srt` / `.vtt` 源的双语默认导出为原文、译文分样式的 ASS（`movie.zh.bilingual.ass`），加 `--bilingual-format srt` 可保持 SRT。

| 选项 | 说明 |
| --- | --- |
| `-i, --input <file>` | 输入文件，可重复 |
| `-t, --to <lang>` | 目标语言，可重复，默认 `zh` |
| `-f, --from <lang>` | 源语言，默认 `auto` |
| `-m, --method <id>` | 翻译服务，默认 `gtxFreeAPI`；`--list-methods` 列出全部 |
| `-s, --settings <file>` | 网页端导出的设置 JSON（密钥、提示词、术语表、重试参数等） |
| `-o, --out-dir <dir>` | 输出目录，默认与输入同目录 |
| `--api-key` · `--url` · `--model` | 针对当前服务的临时覆盖 |
| `--bilingual` · `--original-first` · `--bilingual-format <ass\|srt>` | 双语输出与原文 / 译文顺序 |
| `--ass-rebuild` | 原生 ASS 双语改用 `--ass-style-preset` 指定的样式重新排版，而非沿用源样式（等同网页端「重新排版」） |
| `--ass-style-preset <preset>` | 生成双语 ASS 时使用的样式预设：`default`、`bilingual`、`cinematic`、`anime`、`streaming`、`boxed`、`large`。默认 `default` |
| `--no-ass-auto-wrap` | 关闭双语 ASS 的按宽度折行（默认开启） |
| `--no-context` | 关闭上下文关联批处理（字幕默认开启） |
| `--no-cache` · `--cache-file <file>` | 缓存控制，默认 `~/.translate-cli-cache.json` |
| `--relay` · `--no-relay` | 是否走 API 中转。默认关闭——Node 端没有 CORS 需要绕 |
| `--format <fmt>` | 强制指定格式，不按扩展名推断 |

不止字幕：同一条命令也处理 Markdown（`.md` 与 `.markdown`，默认保护代码块、链接与 LaTeX）和 JSON 多语言文件（`.json`，只译值不动键）。`yarn cli --list-formats` 查看格式映射，`yarn cli --help` 查看完整选项（含 Markdown 专属开关）。

翻译可续跑：每一行译文都进缓存，`Ctrl-C` 中断、撞上限流、或只有少数几行失败后再跑一次，只会为还缺的那部分付费。

退出码：`0` 全部译完 · `1` 跑完但有行软失败（输出里保留原文）或有文件失败 · `2` 参数错误 · `130` 已取消。

## 自行部署

需要 Node.js >= 24 与 Yarn（或 npm / pnpm）。

```bash
git clone https://github.com/rockbenben/subtitle-translator.git
cd subtitle-translator

yarn install
yarn dev        # http://localhost:3000
yarn build      # 构建生产版本
```

要用容器的话，`docker build -t subtitle-translator .` 构建出的镜像在 3000 端口提供服务。

## 文档

配置、[API 设置](https://docs.newzone.top/guide/translation/api.html) 与自托管见[官方文档](https://docs.newzone.top/guide/translation/subtitle-translator/)，另有[部署指南](https://docs.newzone.top/guide/translation/subtitle-translator/deploy.html)与[常见问题](https://docs.newzone.top/guide/translation/faq.html)。

## 参与贡献

欢迎通过 Issue 或 Pull Request 参与贡献！

1. Fork 本仓库并创建功能分支
2. 本地执行 `yarn` 与 `yarn dev`
3. 适当补充测试 / 文档
4. 提交 PR 并清晰描述变更
