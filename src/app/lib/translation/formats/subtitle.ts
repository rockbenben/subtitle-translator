import { decodeHTMLStrict } from "entities/decode";
import { collectEmptiedSlots, transformSkippingSoftFilled } from "../softFill";
import { applyRemoveCharsToLines, splitBySpaces } from "@/app/utils/textUtils";

/**
 * 字幕翻译的默认值 —— 网页端(SubtitleTranslator 的 useLocalStorage 初值)与
 * CLI(cliFormat 的 subtitle handler,--no-context 只做显式覆盖)共用的单一
 * 来源(与 markdown.ts 的 MARKDOWN_DEFAULTS 同款)。contextAware 默认开:
 * 字幕行短、上下文对齐收益大,是这个格式的正确默认。assAutoWrap 默认开:
 * 双语 ASS 导出按画面宽度/字号对超长行插 \N(见 wrapAssDialogueText)——
 * 放得下的行逐字节零改动;放不下的行今天也会被 libass WrapStyle:0 软折,
 * 只是断点不可控,默认开只是换成确定性断点。
 */
export const SUBTITLE_DEFAULTS: { contextAware: boolean; assAutoWrap: boolean } = { contextAware: true, assAutoWrap: true };

// 用于匹配 VTT/SRT 时间行（支持默认小时省略、多位数小时以及 1 到 3 位毫秒值）。
// 分隔符两侧按 WebVTT 规范允许「一个或多个空格/Tab」—— 单空格硬编码曾把
// Tab/双空格分隔的合法 VTT 整文件判为"无内容"。
export const VTT_SRT_TIME = /^(?:\d+:)?\d{2}:\d{2}[,.]\d{1,3}[ \t]+-->[ \t]+(?:\d+:)?\d{2}:\d{2}[,.]\d{1,3}/;
// 时间行的 start/end 拆分(与上面同样的分隔符容忍度)
export const TIME_ARROW_SPLIT = /[ \t]+-->[ \t]+/;
// LRC 格式的时间标记正则表达式
const LRC_TIME_REGEX = /^\[\d{2}:\d{2}(\.\d{2,3})?\]/;
// Same pattern with global flag — for `.match` / `.replace` across a line that
// may have multiple time tags (e.g. karaoke lines). Pre-compiled at module
// scope so the bilingual-output loop in SubtitleTranslator doesn't `new
// RegExp()` per line × per call (was 2× per LRC line on every export).
const LRC_TIME_REGEX_GLOBAL = /\[\d{2}:\d{2}(?:\.\d{2,3})?\]/g;
const LRC_METADATA_REGEX = /^\[(ar|ti|al|au|by|offset|re|ve|length|id|la):/i;
// YouTube SBV 时间行:`0:00:01.000,0:00:03.500`(逗号分隔 start,end,无 --> 箭头)。
// 整行锚定 —— cue 文本里出现类似片段不会误判;ms 容忍 1-3 位(YouTube 固定输出 3 位)。
export const SBV_TIME_REGEX = /^\d+:\d{2}:\d{2}\.\d{1,3},\d+:\d{2}:\d{2}\.\d{1,3}$/;
// 「纯秒」时间行:`0.00 --> 29.98`、`60.00 --> 89.98`、`90 --> 120`(部分语音转写/
// 剪辑工具导出的 SRT 变体,时间码是裸秒数而非 HH:MM:SS,mmm)。标准时间码含冒号,
// 此分支不会碰到;尾部允许 VTT 风格 cue settings。
const BARE_SECONDS_TIME_REGEX = /^\d+(?:\.\d+)?[ \t]+-->[ \t]+\d+(?:\.\d+)?(?:[ \t].*)?$/;
// 省略毫秒的冒号时间行:`00:30 --> 01:00`(MM:SS)或 `1:00:30 --> 1:01:00`
// (H:MM:SS)。VTT_SRT_TIME 强制 [,.] 小数位,这类行此前一票都计不上。
// 与规范时间码互斥(规范行必含逗号/点 + 小数),不会重复计票。
const COLON_TIME_NO_MS_REGEX = /^(?:\d{1,2}:)?\d{1,2}:\d{2}[ \t]+-->[ \t]+(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[ \t].*)?$/;
// LRC veto 专用(不计票):行首(允许一个序号式前缀)即时间码形态 token
// (裸秒/冒号任一,位数与小数位数不设上限,逗号/点/分号小数都算——分号
// 覆盖 `00:00:01;000` 这类 drop-frame 写法),token 可被 []/<> 包裹,紧跟
// 箭头(两侧空格可有可无、可为 Unicode 空格:\s 已含 NBSP 家族(U+00A0、
// U+202F、U+3000、U+2009 等),另显式补 \s 不含的 U+200B ZWSP;单侧亦算)
// 再跟一个同样形态的 token(亦可带 []/<> 包裹)。序号前缀只认数字、
// #数字、cue-数字(cue 后可带 -、_ 或空格再跟数字),其后可带 `.`、`:` 或
// `)` 并须以空白与时间码隔开——普通词行(如 `from 00:30 --> 01:00 ...`)
// 或日期行(`2024-01-01 --> ...`,连字符不是冒号/小数分隔符)不在此列,
// 部分箭头(`00:30 --> sing`)因结束 token 须为数字形态亦不命中。后缀
// cue settings 不影响前缀匹配。
// 覆盖计票正则认不出的异形:4 位以上小数(`00:00:01,0000`)、个位分钟
// (`0:1.000`)、毫秒/无毫秒混排(`00:01.000-->00:03`)、逗号小数裸秒
// (`0,00 --> 29,98`)、无空格/单侧空格箭头,以及上述分号、Unicode 空格、
// 序号前缀、括号形态。这些形态不给 srt/vtt 计票,只否决 LRC —— 带
// [mm:ss] 标注且箭头行属于上述形态的文件仍按原行为安全拒绝(error)。
// 命中行必含 -->,命中集合是旧 includes("-->") veto 的子集;歌词行示例
// `[00:01.00]Sing --> along`、`[00:01.00]00:30 --> 01:00` 不命中——
// 其 [mm:ss] 标签 token 后紧跟的不是箭头。
const ARROW_TIMECODE_VETO_REGEX =
  /^(?:#?(?:\d+|[Cc][Uu][Ee](?:[-_ ]\d+|\d+))[.:)]?[\s\u200B]+)?[[<]?\d+(?:(?::\d+)+(?:[,.;]\d+)?|(?:[,.;]\d+)?)[\]>]?[\s\u200B]*-->[\s\u200B]*[[<]?\d+(?:(?::\d+)+(?:[,.;]\d+)?|(?:[,.;]\d+)?)[\]>]?/;

// 识别字幕文件的类型
export const detectSubtitleFormat = (lines: string[]): "ass" | "vtt" | "srt" | "lrc" | "sbv" | "error" => {
  // 获取前 50 行，并去除其中的空行
  const nonEmptyLines = lines.slice(0, 50).filter((line) => line.trim().length > 0);
  let assCount = 0,
    vttCount = 0,
    srtCount = 0,
    lrcCount = 0,
    sbvCount = 0;
  // 是否出现过箭头时间码行(见 ARROW_TIMECODE_VETO_REGEX)—— 只否决 LRC,不计票。
  let hasArrowTimecodeLine = false;

  for (let i = 0; i < nonEmptyLines.length; i++) {
    const trimmed = nonEmptyLines[i].trim();

    // ASS 格式判断:[script info] 行计入投票,不再无条件早退 —— cue 文本里
    // 以 "[Script Info]" 开头的合法 SRT/SBV(讲字幕格式的视频字幕)曾被整文件
    // 劫持成 ass,filterSubLines 提不出任何 Dialogue 行,文件完全不可翻译。
    // 真 ASS 靠 [script info] + Dialogue 行的票数照样胜出(纯头部粘贴时其余
    // 计数均为 0,1 票也够)。
    if (/^\[script info\]/i.test(trimmed)) assCount++;

    // 如果第一行是 WEBVTT 标识，则为 VTT 格式
    if (i === 0 && /^WEBVTT($|\s)/i.test(trimmed)) return "vtt";

    if (/^dialogue:\s*\d+,[^,]*,[^,]*,/i.test(trimmed)) {
      assCount++;
    }
    if (ARROW_TIMECODE_VETO_REGEX.test(trimmed)) {
      hasArrowTimecodeLine = true;
    }
    // 匹配时间行
    if (VTT_SRT_TIME.test(trimmed)) {
      if (trimmed.includes(",")) {
        srtCount++;
      } else if (trimmed.includes(".")) {
        vttCount++;
      }
    }
    // 检测LRC格式的时间标记
    if (LRC_TIME_REGEX.test(trimmed)) {
      lrcCount++;
    }
    if (LRC_METADATA_REGEX.test(trimmed)) {
      lrcCount++;
    }
    if (SBV_TIME_REGEX.test(trimmed)) {
      sbvCount++;
    }
    // 裸秒时间码(0.00 --> 29.98)是 SRT 社区变体,按 srt 计票。
    // 标准时间码含冒号,不会被这条正则碰上。
    if (BARE_SECONDS_TIME_REGEX.test(trimmed)) {
      srtCount++;
    }
    // 省略毫秒的冒号时间码(00:30 --> 01:00)同样按 srt 计票;
    // 与规范行互斥(规范行秒段后必跟逗号/点)。
    if (COLON_TIME_NO_MS_REGEX.test(trimmed)) {
      srtCount++;
    }
  }

  // 根据时间行分隔符数量判断。严格多数(>)而非 >=:真 ASS 不含箭头/LRC/SBV
  // 时间行(其余计数恒为 0,1 票照样胜出);平局意味着每个 cue 文本里都有一条
  // Dialogue 行 —— 讲 ASS 语法的 SRT/SBV 教学字幕,>= 会把整文件劫持成 ass,
  // 序号/箭头时间码被原样保留、cue 文本被当 Dialogue 改写,导出 .ass 两头不合法
  // ([Script Info] 投票同病已修,这里是 Dialogue 计票的平局分支)。
  if (assCount > 0 && assCount > Math.max(vttCount, srtCount, lrcCount, sbvCount)) {
    return "ass";
  }
  // LRC 判定要求文件【没有箭头时间码行】:真 LRC 不含箭头时间行;cue 文本
  // 里内嵌 [mm:ss] 标注的 SRT/VTT(歌词字幕、转录稿)曾被票数压过误判成
  // LRC。veto 用 ARROW_TIMECODE_VETO_REGEX(行首可选序号前缀 + 时间码
  // token + 箭头 + 时间码 token,token 可带 []/<> 包裹,箭头两侧空格可有
  // 可无、可为 Unicode 空格(含显式 \u200B),亦覆盖无空格/单侧空格与异形
  // 小数位、个位分钟、毫秒混排、逗号/分号小数),不认裸 --> 子串 ——
  // 如 [00:01.00]Sing --> along 与标签后紧跟范围的
  // [00:01.00]00:30 --> 01:00 不命中该式,不 veto。
  // veto 只否决 LRC、不给 srt/vtt 计票:计票正则保持原样(仅带空格的规范/
  // 裸秒/省毫秒形态计票),故被 veto 的无空格/异形箭头文件按原行为落到下方
  // 判定(规范带空格形态有票 → srt;纯无空格/异形形态零票 → error 安全
  // 拒绝,下游提取门不变,SBV 教学文件里的无空格箭头示例行也不再抢票)。
  // sbvCount === 0 同理:真 LRC 不含 SBV 时间行,带 [mm:ss] 标注的 SBV 转录稿
  // 不能被 LRC 票数压过。
  if (lrcCount > 0 && vttCount === 0 && srtCount === 0 && sbvCount === 0 && !hasArrowTimecodeLine) {
    return "lrc";
  }
  // 无 WEBVTT 头(头部在上面 i===0 已提前返回)的点分隔毫秒文件按 SRT 处理:
  // 规范要求 VTT 必须有头,而"点分隔的 SRT"是真实存在的社区变体 —— 此前按
  // VTT 处理会让 translated-only 导出生成无 WEBVTT 头的 .vtt(两种格式下都
  // 不合法);按 SRT 导出保持与源文件相同的保真度。
  if (srtCount > 0 || vttCount > 0) return "srt";
  // 箭头时间码是更强信号,SBV 排在 srt/vtt 之后:真 SBV 不含 --> 行
  if (sbvCount > 0) return "sbv";
  return "error";
};

const pad2 = (n: number): string => String(n).padStart(2, "0");

// 裸秒 token(`0.00` / `89.98` / `120`)→ `HH:MM:SS,mmm`(SRT)或
// `HH:MM:SS.mmm`(VTT)。小数位右侧补零到 3 位毫秒;超过 3 位截断。
const bareSecondsTokenToTimecode = (token: string, sep: "," | "."): string => {
  const dotIdx = token.indexOf(".");
  const secPart = dotIdx === -1 ? token : token.slice(0, dotIdx);
  const fracPart = dotIdx === -1 ? "" : token.slice(dotIdx + 1);
  const totalMs = parseInt(secPart, 10) * 1000 + parseInt(fracPart.padEnd(3, "0").slice(0, 3) || "0", 10);
  const hh = Math.floor(totalMs / 3_600_000);
  const mm = Math.floor((totalMs % 3_600_000) / 60_000);
  const ss = Math.floor((totalMs % 60_000) / 1000);
  const mmm = totalMs % 1000;
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}${sep}${String(mmm).padStart(3, "0")}`;
};

// 无毫秒冒号 token(`00:30` / `1:00:30`)→ 标准时间码,小数段补 000。
// 无法识别(超出两位、含小数点)时返回 null —— 调用方保留原行。
const colonTokenToTimecode = (token: string, sep: "," | "."): string | null => {
  const m = token.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = m[1] ? parseInt(m[1], 10) : 0;
  return `${pad2(hh)}:${pad2(parseInt(m[2], 10))}:${m[3]}${sep}000`;
};

/**
 * 把两类非规范但常见的 SRT 时间行就地改写成标准时间码:
 * - 裸秒:`0.00 --> 29.98`、`90 --> 120`
 * - 省毫秒:`00:30 --> 01:00`、`1:00:30 --> 1:01:00`
 *
 * 必须在 detect 之后、filterSubLines 之前调用 —— 改写后下游所有解析/装配逻辑
 * (cue 序号识别、ASS 时间转换、in-place 装配)看到的都是规范 SRT,无需第二套
 * 变体分支;同一份文件里规范 cue 与非规范 cue 混排也逐行各走各的;导出的时间码
 * 也从「多数播放器不认」升级为标准格式。
 *
 * ⚠ 只对 fileType=srt/vtt 调用:ASS 教学字幕的 Dialogue 正文里可能出现形如
 * `0.00 --> 29.98` 的【讲解文本】(与检测投票防的是同一类劫持),按物理行改写
 * 会直接篡改台词。与现有时间码信任模型一致:正文行若恰好长成时间码形状,
 * 规范 SRT 路径本来也会把它当 cue 边界 —— 这里不引入更激进的猜测。
 */
export const normalizeSrtVariantTimecodes = (lines: string[], fileType: string): string[] => {
  if (fileType !== "srt" && fileType !== "vtt") return lines;
  const sep: "," | "." = fileType === "vtt" ? "." : ",";
  const toTimecode = (token: string): string | null => {
    if (/^\d+(?:\.\d+)?$/.test(token)) return bareSecondsTokenToTimecode(token, sep);
    return colonTokenToTimecode(token, sep);
  };
  return lines.map((line) => {
    const trimmed = line.trim();
    // 规范时间行(含毫秒小数段,可能带 cue settings)一字不动
    if (VTT_SRT_TIME.test(trimmed)) return line;
    if (!BARE_SECONDS_TIME_REGEX.test(trimmed) && !COLON_TIME_NO_MS_REGEX.test(trimmed)) return line;
    const match = trimmed.match(/^(\S+)[ \t]+-->[ \t]+(\S+)(.*)$/);
    if (!match) return line;
    const start = toTimecode(match[1]);
    const end = toTimecode(match[2]);
    if (!start || !end) return line;
    return `${start} --> ${end}${match[3]}`;
  });
};

/**
 * 空译文规则的【判据本体】—— 译文为空就回退原文。
 *
 * 规则一:译文为空的槽位【回退原文】,绝不产出空的一半。空的一半在 SRT/VTT 里
 * 就是 cue 分隔符(整条 cue 被截断,原文变孤立块、其后全错位),在 ASS 里是多一个
 * \N 硬换行(渲染出空行并把文字挤位),在 LRC 里是一个孤零零的 " / "。
 *
 * 规则二:【不能删】空槽位。下游按位置配对原文半区与译文半区(校对面板、任何
 * 逐行对照的工具),删一行就整体错位 —— 3 行原文配 2 行译文,L2 的译文被读成 T3。
 *
 * 触发条件:VTT 里只含内联标签的 cue 剥完即空、模型返回空槽、软失败回填空串。
 * 所以别在装配点自己写 `.trim() === ""`,走这里。
 * ⚠ 唯一例外是【removeChars 有意清空】的槽位(`♪` 整行被删光这类):回退原文
 * 等于把用户要求删除的字符原样还回去,功能在用户眼里直接失效。这些槽位由
 * collectEmptiedSlots 标出(isEmptiedSlot),装配入口必须先让它们让路。
 *
 * 判据一处,动作分三类(同 isSoftFilledHalf:规则写一次,动作因格式而异):
 * - 标量回退 —— 本函数:ASS 重新排版(逐条累加)、ASS 原地替换的译文半区
 * - 数组回退 —— fillEmptyTranslations:buildVttBilingualSrt、SRT/VTT/SBV cue 聚合
 * - 就地早退 —— 回退目标不是"同一行的原文半区"而是整条输出行,无法套用本函数:
 *   仅译文模式写回物理行、ASS 双语写回整条 Dialogue、LRC 写回 `时间戳 + 原文`
 */
export const orElseSource = (trans: string, orig: string): string => (trans.trim() === "" ? orig : trans);

/**
 * 逐行套用 {@link orElseSource} 的数组形式。origs 短于 trans 时缺位按空串处理。
 * keepEmpty[i]=true 的槽位(removeChars 有意清空)不回退原文,改填空格:
 * SRT/VTT/SBV 双语按 cue 聚合时两半按行对齐,真空行会被解析器当成 cue 结束
 * 把 cue 截断;空格不可见且不断 cue。整条 cue 全被有意清空时调用方走
 * joinBilingualHalves 的 singleHalf 只出原文,到不了这里的填空。
 */
const fillEmptyTranslations = (trans: string[], origs: string[], keepEmpty?: boolean[]): string[] =>
  trans.map((t, i) => {
    if (t.trim() !== "") return t;
    if (keepEmpty?.[i]) return " ";
    return orElseSource(t, origs[i] ?? "");
  });

/**
 * 【共享判据】这一行是否该只输出一半 —— 即它是【软失败回填的原文】。
 *
 * ⚠ 判据必须是【下标】，不能比较 trans === orig —— 看似等价，实际会把一类完全
 * 正常的翻译也吃掉一半:专有名词(Tokyo)、数字、OK、♪、
 * 招牌文字在 en→de/es、zh→zh-hant 这类导出里【合法地】译成自身。用户要的是
 * 双语,拿到的却是部分 cue 只剩一种语言的残缺文件;ASS 路径更糟 —— 只输出
 * origLine 会让那行用 Secondary 样式/位置渲染,在视频中间显出一行错位字幕。
 *
 * 引擎本来就精确知道哪些槽位是软填的(FailedLine.index → softFilledIndices),
 * 两个调用点(SubtitleTranslator 的 collectSoftFilled、CLI handler 的
 * outcome.failures)都已经拿着这个集合 —— 之前只是没往下传。
 *
 * softFilled 为 undefined 时【一律拼两半】:宁可对真软失败的行复读一次,
 * 也不要把正常译文吃掉 —— 前者只是啰嗦,后者是数据缺失。
 */
const isSoftFilledHalf = (index: number, softFilled?: ReadonlySet<number>): boolean => softFilled?.has(index) === true;

/**
 * 【共享判据】这一行的译文是不是被 removeChars【有意清空】的(collectEmptiedSlots)。
 * 与 isSoftFilledHalf 同形、语义相邻:两类槽位在双语装配里都只出原文那一半,
 * 但理由不同 —— 软填是「没译出,不许复读」,有意清空是「译文那半用户要求空白」。
 * 仅译文模式下两者处置相反:软填/真空槽回退原文(orElseSource),有意清空保留空白。
 */
const isEmptiedSlot = (index: number, emptied?: ReadonlySet<number>): boolean => emptied?.has(index) === true;

/** 两半拼接,singleHalf(整条 cue 软填、或译文被有意清空)时只出原文。 */
const joinBilingualHalves = (allOrig: string, allTrans: string, isOriginalFirst: boolean, joiner: string, singleHalf = false): string => {
  if (singleHalf) return allOrig;
  return isOriginalFirst ? `${allOrig}${joiner}${allTrans}` : `${allTrans}${joiner}${allOrig}`;
};

export type BilingualFormat = "ass" | "srt";

/** "both" 模式下双语文件名后缀,插在扩展名前避免跟 translatedOnly 同名 */
const BILINGUAL_FILENAME_SUFFIX = ".bilingual";

/**
 * 在文件名扩展名前插入 .bilingual 后缀。
 * 用于 exportMode="both" 时区分两份文件(ASS/LRC 源、SRT+format=srt 三种场景下
 * translatedOnly 和 bilingual 扩展名相同,不加后缀会被浏览器覆盖下载)。
 * - "subtitle.srt" → "subtitle.bilingual.srt"
 * - "my.video.zh.srt" → "my.video.zh.bilingual.srt"(只替换最后一段)
 * - "noext" → "noext.bilingual"(无扩展名时直接追加,边界防御)
 * ⚠ 用点号而非下划线:MKVToolNix 从右往左找点分语言段,`zh.bilingual` 仍能认出 zh;
 * `zh_bilingual` 是一整段,认不出来(下划线不在它的分界字符集里)。
 * `bilingual` 本身不是 Plex/Jellyfin/Kodi 的标准 flag(它们只认 forced/foreign、
 * default、cc/hi/sdh 这一族),放在语言码后面相当于 Emby/Jellyfin 的 "other names":
 * 语言仍取前面的码,这一段只当 track title。别改成 `.dual`——同样不是标准 flag,
 * 还容易被读成"两条独立字幕轨"。
 */
export const appendBilingualSuffix = (filename: string): string => {
  // dotIndex<=0 覆盖"无点"和"点在首位"(.gitignore 这种隐藏文件 → 无扩展可插)两种边界
  const dotIndex = filename.lastIndexOf(".");
  if (dotIndex <= 0) return `${filename}${BILINGUAL_FILENAME_SUFFIX}`;
  return `${filename.slice(0, dotIndex)}${BILINGUAL_FILENAME_SUFFIX}${filename.slice(dotIndex)}`;
};

export const getOutputFileExtension = (fileType: string, bilingualSubtitle: boolean, bilingualFormat: BilingualFormat = "ass", sourceExt?: string, assNativeRebuild = false): string => {
  if (fileType === "lrc") {
    return "lrc";
  }
  // SBV 双语是原地叠行(仍是合法 SBV 多行 cue),不参与 ASS/SRT 格式选择
  if (fileType === "sbv") {
    return "sbv";
  }
  if (fileType === "ass") {
    // 双语重排会生成 v4.00+ 头部，原地替换则保留源文件的 ASS/SSA 格式。
    if (bilingualSubtitle && assNativeRebuild) return "ass";
    return sourceExt === "ssa" ? "ssa" : "ass";
  }
  // SRT/VTT 双语按用户选择:format=ass 转 ASS,format=srt 输出 SRT(VTT 走 buildVttBilingualSrt)
  if (bilingualSubtitle) {
    return bilingualFormat === "ass" ? "ass" : "srt";
  }
  if (fileType === "vtt") {
    return "vtt";
  }
  return "srt";
};

// 预编译正则表达式用于检测纯数字行(SRT 的 cue 序号)
const INTEGER_REGEX = /^\d+$/;

export const filterSubLines = (lines: string[], fileType: string, preserveVttVoiceTags = false) => {
  const contentLines: string[] = [];
  const contentIndices: number[] = [];
  let startExtracting = false;
  let assContentStartIndex = 9;
  let formatFound = false;
  // NOTE/STYLE/REGION 块状态:这些块是多行的(到下一个空行结束),只跳过首行会把
  // 注释正文当 cue 文本送翻译并聚合进上一个 cue。
  let inMetaBlock = false;

  // VTT pre-pass:标记 cue identifier 行的 index。WebVTT 规范:cue id 是紧挨 timecode
  // 上方的单行,且其上方为空行(或文件首)。不识别会把它当内容送 LLM 翻译,然后
  // findTimeLineIndexBefore 还会把它算进上一个 cue 导致双语聚合错位。
  const cueIdIndices = new Set<number>();
  if (fileType === "vtt") {
    for (let i = 1; i < lines.length; i++) {
      if (!VTT_SRT_TIME.test(lines[i].trim())) continue;
      const prev = lines[i - 1].trim();
      if (prev === "") continue;
      // 要求上一行是空行(或在文件起始的 WEBVTT 头之后) —— 严格按规范,避免把"无空行隔开
      // 的多行 cue 内容"误判为 cue id
      if (i - 2 >= 0 && lines[i - 2].trim() !== "") continue;
      if (prev.startsWith("WEBVTT")) continue;
      if (/^(NOTE|STYLE|REGION)(\s|$)/.test(prev)) continue;
      cueIdIndices.add(i - 1);
    }
  }

  if (fileType === "ass") {
    const eventIndex = lines.findIndex((line) => /^\[events\]$/i.test(line.trim()));
    if (eventIndex !== -1) {
      for (let i = eventIndex; i < lines.length; i++) {
        if (/^format:/i.test(lines[i])) {
          const formatLine = lines[i];
          assContentStartIndex = formatLine.split(",").length - 1;
          formatFound = true;
          break;
        }
      }
    }

    if (!formatFound) {
      const dialogueLines = lines.filter((line) => /^dialogue:/i.test(line)).slice(0, 100);
      if (dialogueLines.length > 0) {
        const commaCounts = dialogueLines.map((line) => line.split(",").length - 1);
        assContentStartIndex = Math.min(...commaCounts);
      }
    }
  }

  // 序号递增追踪:紧凑 SRT(cue 间无空行)的序号前一行是上个 cue 的文本,
  // 单靠"前空行"条件会把 #2 起的所有序号当 cue 文本送翻译。
  let lastSeqNumber = 0;
  lines.forEach((line, index) => {
    let isContent = false;
    let extractedContent = "";
    const trimmedLine = line.trim();

    if (fileType === "srt" || fileType === "vtt") {
      // 统一用 VTT_SRT_TIME(逗号/点分隔通吃 + Tab/多空格容忍):此前 vtt 分支
      // 的点专属正则会把"WEBVTT 头 + 逗号时间码"的混合文件的时间码行当 cue
      // 文本送翻译。
      const isTimecode = VTT_SRT_TIME.test(trimmedLine);
      if (!startExtracting && isTimecode) {
        startExtracting = true;
        // 首个时间码出现前的纯整数行是第 1 个 cue 序号(此前 startExtracting
        // 为 false 未处理)—— 用它播种 lastSeqNumber,否则紧凑 SRT 的 #2 起
        // 都对不上递增序列而被当 cue 文本。
        const prev = (lines[index - 1] ?? "").trim();
        if (INTEGER_REGEX.test(prev)) lastSeqNumber = Number(prev);
      }

      if (startExtracting) {
        // SRT 序号 = 纯整数行 且 下一行是时间码 且【上一行为空/文件首 或
        // 数值恰为上个序号+1】。第三组条件同时覆盖两类文件:规范文件的序号
        // 在空行后;紧凑文件(cue 间无空行)靠递增序列识别 —— 数字台词恰好
        // 贴下个时间码时既不在空行后也不等于 lastSeq+1,正确判为内容。
        const isSeqNumber =
          INTEGER_REGEX.test(trimmedLine) &&
          VTT_SRT_TIME.test((lines[index + 1] ?? "").trim()) &&
          (index === 0 || lines[index - 1].trim() === "" || Number(trimmedLine) === lastSeqNumber + 1);
        if (isSeqNumber) lastSeqNumber = Number(trimmedLine);

        if (fileType === "vtt") {
          // WebVTT non-cue blocks per spec — NOTE (comments), STYLE (CSS),
          // REGION (positioning)。块到下一个空行结束;只在块边界(上一行为空
          // 或文件头)起始,cue 文本里以 "NOTE " 开头的台词不受影响。
          const atBlockBoundary = index === 0 || lines[index - 1].trim() === "";
          if (atBlockBoundary && /^(NOTE|STYLE|REGION)(\s|$)/.test(trimmedLine)) inMetaBlock = true;
          if (inMetaBlock) {
            if (trimmedLine === "") inMetaBlock = false;
            // 止损(与 vttToSrt 同款):块未按规范以空行结束、直接跟时间码 ——
            // 不恢复的话后续所有 cue 文本都被当注释吞掉。
            else if (isTimecode) inMetaBlock = false;
          }
          if (!inMetaBlock && !(atBlockBoundary && /^(NOTE|STYLE|REGION)(\s|$)/.test(trimmedLine))) {
            const isWebVTTHeader = trimmedLine.startsWith("WEBVTT");
            // HLS 级联段的元数据头(X-TIMESTAMP-MAP=...)不是 cue 文本
            const isHlsHeader = trimmedLine.startsWith("X-TIMESTAMP-MAP");
            isContent = trimmedLine !== "" && !isSeqNumber && !isTimecode && !isWebVTTHeader && !isHlsHeader && !cueIdIndices.has(index);
          }
          // Strip YouTube VTT inline tags — 必须用带类名的形式(<c.colorE5E5E5>
          // 是 YouTube 的标准输出),裸 <c> 正则会留下不成对的开标签污染译文。
          extractedContent = stripVttInline(line, preserveVttVoiceTags);
        } else {
          isContent = trimmedLine !== "" && !isSeqNumber && !isTimecode;
          extractedContent = line;
        }
      }
    } else if (fileType === "sbv") {
      // SBV 结构 = 时间行 + 文本行 + 空行分隔,无 cue 序号、无头部 ——
      // 首个时间行之后,非空且非时间行的都是 cue 文本(数字台词也保留)
      const isSbvTimecode = SBV_TIME_REGEX.test(trimmedLine);
      if (!startExtracting && isSbvTimecode) {
        startExtracting = true;
      }

      if (startExtracting) {
        isContent = trimmedLine !== "" && !isSbvTimecode;
        extractedContent = line;
      }
    } else if (fileType === "lrc") {
      if (!startExtracting && LRC_TIME_REGEX.test(trimmedLine)) {
        startExtracting = true;
      }

      if (startExtracting && !LRC_METADATA_REGEX.test(trimmedLine)) {
        // 增强 LRC(A2)的逐词时间戳 <mm:ss.xx> 与 VTT 卡拉 OK 时间戳同形同命:
        // 译文词序全变,逐词戳无从还原,送引擎只会被挪位/改写 —— 同 VTT 分支剥掉。
        extractedContent = trimmedLine.replace(LRC_TIME_REGEX_GLOBAL, "").replace(VTT_INLINE_TIMESTAMP, "").trim();
        // 只有当去除时间标记后内容不为空时，才认为是有效内容
        // (纯时间标记行如 "[01:23.45]" 是 LRC 的间奏锚点,不应送 LLM 翻译)。
        // 只判非空,不复用 isValidSubtitleLine:它的整数过滤是给 SRT cue 序号
        // 用的,LRC 没有序号 —— 纯数字歌词(倒数 "3"、年份 "1999")曾被它
        // 静默丢弃,永不翻译且无任何提示。
        isContent = extractedContent !== "";
      }
    } else if (fileType === "ass") {
      // 大小写不敏感 —— 检测器(detectSubtitleFormat)接受 "dialogue:",提取器
      // 此前大小写敏感,导致小写 ASS 文件被判定支持却提取不出任何内容。
      const isDialogue = /^dialogue:/i.test(trimmedLine);
      if (!startExtracting && isDialogue) {
        startExtracting = true;
      }

      if (startExtracting) {
        const parts = line.split(",");
        if (isDialogue && parts.length > assContentStartIndex) {
          extractedContent = parts.slice(assContentStartIndex).join(",").trim();
          // 只判提取后的 Text 字段非空(同 LRC 分支),不复用 isValidSubtitleLine:
          // 它校验的是整行 "Dialogue:...",对空 Text 的 sign/计时占位行永远返回 true,
          // 把 "" 当内容行推入 —— 非上下文路径会把空串发给翻译 API(白烧请求 + 污染
          // 缓存),LLM 路径关掉 context 感知时更会把幻觉文本写回原本空白的字幕行。
          // 不用 isValidSubtitleLine(extractedContent):它的纯整数过滤是给 SRT 序号的,
          // 会误杀正文是 "3"/"1999" 的 ASS 台词。
          isContent = extractedContent !== "";
        }
      }
    }

    if (isContent) {
      contentLines.push(extractedContent);
      contentIndices.push(index);
    }
  });

  return { contentLines, contentIndices, assContentStartIndex };
};

/**
 * 从 index 位置向上扫描 lines,找最近的 VTT/SRT 时间码行的【行号】。
 * 返回行号而非文本:双语聚合用它做 Map key —— 两个不同 cue 的时间码文本
 * 可能逐字节相同(叠放双说话人字幕、机器生成的占位时间码),按文本 key 会把
 * 后面 cue 的内容"传送"到前面合并、并在 SRT 路径留下空壳 cue。行号天然唯一。
 * trim 后再测试 —— 管线里其它所有匹配点都 trim,唯独这里曾不 trim,导致带
 * 前导空白时间码的文件双语 ASS 导出完全为空。
 * timeRegex 可换成 SBV_TIME_REGEX 等其它格式的时间行匹配(默认 VTT/SRT 箭头时间码)。
 */
export const findTimeLineIndexBefore = (lines: string[], index: number, timeRegex: RegExp = VTT_SRT_TIME): number => {
  for (let i = index - 1; i >= 0; i--) {
    if (timeRegex.test(lines[i].trim())) return i;
  }
  return -1;
};

// 将 WebVTT 或 SRT 的时间格式 "00:01:32.783" 或 "00:01:32,783" 转换为 ASS 的时间格式 "0:01:32.78"
// 同时处理有小时和无小时的情况
const TIME_REGEX = /^(?:(\d+):)?(\d{2}):(\d{2})[,.](\d{1,3})$/;
const convertTimeToAss = (time: string): string => {
  const match = time.match(TIME_REGEX);
  if (!match) return time;
  const [, hours, minutes, seconds, ms] = match;
  // 毫秒 → 两位厘秒:先右侧补零到 3 位毫秒再取前两位。".5" 是 500ms = 50 厘秒
  // —— 旧实现 padStart 把它当 05(=50ms),双语 ASS 时间轴偏移近半秒。
  const msValue = ms.padEnd(3, "0").slice(0, 2);
  return `${parseInt(hours || "0", 10)}:${minutes}:${seconds}.${msValue}`;
};

// 双语两个 ASS 样式名(header 定义、body 引用的单一来源,防两处漂移):
// 译文 → Default(保证文件始终有 Default 样式)、原文 → Secondary。
const STYLE_TRANSLATION = "Default" as const;
const STYLE_ORIGINAL = "Secondary" as const;

// SRT/VTT 的字体颜色名(取字幕里实际会出现的几个,值同 CSS)。
const FONT_COLOR_NAMES: Record<string, string> = {
  white: "ffffff",
  black: "000000",
  red: "ff0000",
  green: "008000",
  lime: "00ff00",
  blue: "0000ff",
  yellow: "ffff00",
  cyan: "00ffff",
  aqua: "00ffff",
  magenta: "ff00ff",
  fuchsia: "ff00ff",
  orange: "ffa500",
  gray: "808080",
  grey: "808080",
};
// 按正文顺序读取 ASS 覆盖块、SRT 字体标签及带 VTT 类名的样式标签。
const INLINE_STYLE_TAG = /\{[^{}]*\}|<(\/?)(?:([ibus])(?:\.[^\s>]+)?[ \t]*|font(?=[ \t>])([^>]*))>/gi;
const FONT_COLOR_ATTR = /(?:^|\s)color\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

const parseFontAssColor = (attrs: string): string | null => {
  const match = FONT_COLOR_ATTR.exec(attrs);
  const token = (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim().replace(/^#/, "").toLowerCase();
  if (!token) return null;
  let rgb = Object.hasOwn(FONT_COLOR_NAMES, token) ? FONT_COLOR_NAMES[token] : token;
  if (/^[\da-f]{3}$/.test(rgb)) rgb = `${rgb[0]}${rgb[0]}${rgb[1]}${rgb[1]}${rgb[2]}${rgb[2]}`;
  const [, r, g, b] = rgb.match(/^([\da-f]{2})([\da-f]{2})([\da-f]{2})$/) ?? [];
  return r ? `&H${b}${g}${r}&` : null;
};

const inlineStylesToAss = (text: string): string => {
  if (!text.includes("<")) return text;
  const depth: Record<string, number> = { i: 0, b: 0, u: 0, s: 0 };
  const colors: string[] = [];

  return text.replace(INLINE_STYLE_TAG, (tag: string, slash: string, name: string | undefined, attrs = "") => {
    // 原有 ASS 块直接保留，只转换 SRT/VTT 的标签。
    if (tag[0] === "{") return tag;
    if (name) {
      const key = name.toLowerCase();
      if (!slash) return ++depth[key] === 1 ? `{\\${key}1}` : "";
      if (depth[key] > 0) depth[key]--;
      return depth[key] === 0 ? `{\\${key}0}` : "";
    }

    // 无色 <font> 继承外层颜色，关闭时恢复上一层。
    const previous = colors.at(-1) ?? "";
    if (slash) colors.pop();
    else colors.push(parseFontAssColor(attrs) ?? previous);
    const current = colors.at(-1) ?? "";
    return current === previous ? "" : `{\\c${current}}`;
  });
};

/**
 * 构建 ASS 双语字幕的 [Events] body(Dialogue 行列表,不含 assHeader)。
 * 用于 SRT/VTT 源 + 双语 + format=ass 场景。
 *
 * 关键设计:用原 timeLine 字符串而非 ASS 转换后时间做 Map key —— ASS 时间精度只到厘秒,
 * 两个 ms 级差异的独立 cue 转换后 key 相同会被错误合并(回归点);Map 保留插入顺序。
 *
 * 样式按角色固定:译文恒用 Default 样式、原文恒用 Secondary 样式(与位置无关)。
 * libass 渲染规则:先出现的 Dialogue 画在底,后出现的画在上。所以排绘制顺序时,
 * 「在上」的那个角色放第二行:
 * - isOriginalFirst=true(原文在上)→ 译文(Default)在前/底,原文(Secondary)在后/顶
 * - isOriginalFirst=false → 原文(Secondary)在前/底,译文(Default)在后/顶
 *
 * 多行 cue(同 timeLine 多条 content) 在同一 Dialogue pair 内用 \N 聚合,
 * 不会膨胀成多对 Dialogue。
 */
export const buildAssBilingualBody = (
  lines: string[],
  contentIndices: number[],
  translatedLines: string[],
  isOriginalFirst: boolean,
  // 清理后的原文(filterSubLines 的 contentLines,已剥 VTT 内联标签)。ASS 不认识
  // <c.color…>/卡拉 OK 时间戳,直接嵌 lines[index] 原始行会把字面标签渲染上屏。
  // 可选参数:不传时退回原始行(旧调用方兼容)。
  cleanedContents?: string[],
  softFilled?: ReadonlySet<number>,
  // removeChars 有意清空的槽位(collectEmptiedSlots):译文半区留空段,整条 cue
  // 全空时只出原文那一条。必须排在 softFilled 之后(末位可选,避免位置实参错位)。
  emptied?: ReadonlySet<number>,
  // 宽度自适应换行(#69):对最终 Dialogue 正文按角色包折(译文/原文字号不同,
  // 见 wrapAssDialogueText)。时机必须在最终 map —— 多行 cue 以字面 \N 聚合,
  // 包折器按它分段;放回聚合循环会把两半的换行插错位。排在末位,避免位置实参错位。
  wrapText?: (text: string, role: "translation" | "original") => string,
  reviewed?: ReadonlyMap<number, string>
): string => {
  type CueEntry = { assStart: string; assEnd: string; translation: string; original: string; originalOnly: boolean };
  // Map key = 时间码行的【行号】(findTimeLineIndexBefore):文本 key 会把时间码
  // 逐字节相同的两个独立 cue 错误合并(内容跨文件"传送")。行号唯一,同一物理
  // cue 的多行内容仍正确聚合。
  const subtitles = new Map<number, CueEntry>();

  contentIndices.forEach((index, i) => {
    const timeIdx = findTimeLineIndexBefore(lines, index);
    if (timeIdx === -1) return;
    const timeLine = lines[timeIdx].trim();

    const originalText = cleanedContents?.[i] ?? lines[index];
    const lineEmptied = isEmptiedSlot(i, emptied);
    const originalOnly = lineEmptied || isSoftFilledHalf(i, softFilled);
    // 有意清空(removeChars 删光)→ 译文半区这一段留白,不许 orElseSource 把
    // 带 ♪ 的原文填回来;其余空译文仍回退原文(空段会拼出多余 \N、挤位)。
    const translatedText = lineEmptied ? "" : orElseSource(translatedLines[i], originalText);

    const existing = subtitles.get(timeIdx);
    if (existing) {
      existing.translation += `\\N${translatedText}`;
      existing.original += `\\N${originalText}`;
      existing.originalOnly &&= originalOnly;
    } else {
      const [startTime, endTime] = timeLine.split(TIME_ARROW_SPLIT).map((t) => t.trim().split(/\s/)[0]);
      subtitles.set(timeIdx, {
        assStart: convertTimeToAss(startTime.trim()),
        assEnd: convertTimeToAss(endTime.trim()),
        translation: translatedText,
        original: originalText,
        originalOnly,
      });
    }
  });

  return Array.from(subtitles)
    .map(([timeIndex, { assStart, assEnd, translation, original, originalOnly }]) => {
      const edit = reviewed?.get(timeIndex);
      if (edit !== undefined) {
        translation = edit.replace(/\n/g, "\\N");
        originalOnly = !translation.trim();
      }
      // 先转标签再包折:覆盖标签按零宽计,字面 <i> 会被算进行宽。
      translation = inlineStylesToAss(translation);
      original = inlineStylesToAss(original);
      // 宽度自适应换行在最终成文上做:译文/原文按各自字号(29 vs 38 字容量)独立包折。
      const transText = wrapText ? wrapText(translation, "translation") : translation;
      const origText = wrapText ? wrapText(original, "original") : original;
      const transLine = `Dialogue: 0,${assStart},${assEnd},${STYLE_TRANSLATION},NTP,0000,0000,0000,,${transText}`;
      const origLine = `Dialogue: 0,${assStart},${assEnd},${STYLE_ORIGINAL},NTP,0000,0000,0000,,${origText}`;
      // 整条 cue 都软填(未译出)或被有意清空 → 只出一条,别复读/别出空 Dialogue。
      if (originalOnly) return origLine;
      // 在上的角色放第二行(后绘制 → 画在上)。
      return isOriginalFirst ? `${transLine}\n${origLine}` : `${origLine}\n${transLine}`;
    })
    .join("\n");
};

// VTT 内联标签:<c.classname>、</c>、卡拉 OK 时间戳 <00:00:06.040>
const VTT_INLINE_C_TAG = /<\/?c\b[^>]*>/gi;
const VTT_VOICE_TAG = /<\/?v(?:\.[^\s.>]+)*(?:[ \t]+[^>]*)?>/gi;
const VTT_VOICE_BOUNDARY = new RegExp(`(?:^[ \\t]*)?${VTT_VOICE_TAG.source}(?:[ \\t]*${VTT_VOICE_TAG.source})*(?:[ \\t]*$)?`, "gi");
const VTT_INLINE_TIMESTAMP = /<\d{1,2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?>/g;
/** 说话人名属于 VTT 标注。提取对白和转其他格式时去掉标注，原生 VTT 可保留。 */
const stripVttInline = (s: string, preserveVoice = false): string => {
  const text = s.replace(VTT_INLINE_C_TAG, "").replace(VTT_INLINE_TIMESTAMP, "");
  return preserveVoice ? text : text.replace(VTT_VOICE_TAG, "");
};

// WebVTT cue text supports HTML named and numeric references. Decode only
// when leaving VTT, after stripping VTT tags / converting real inline styles.
// Keep malformed references and do not recursively decode e.g. &amp;lt;.
const VTT_CHARACTER_REFERENCE = /&(?:#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);/g;
const VTT_EXPORT_SYNTAX = {
  srt: /<\/?[A-Za-z][^<>\r\n]*>|\{[^{}\r\n]*\}|\\[Nnh]/g,
  ass: /\{[^{}\r\n]*\}|\\[Nnh]/g,
};

const decodeVttForExport = (text: string, format: "srt" | "ass"): string => {
  if (!text.includes("&")) return text;
  // Track just the references that could introduce target-format syntax.
  // Literal tag-like text has no portable escape in SRT; retain its original
  // reference spelling rather than silently applying a style. Likewise avoid
  // creating ASS override blocks/line breaks by decoding literal text.
  const syntaxReferences = new Map<number, string>();
  let delta = 0;
  const decoded = text.replace(VTT_CHARACTER_REFERENCE, (reference, offset: number) => {
    // Encoded CR/LF must not create physical subtitle records or blank cues.
    const value = decodeHTMLStrict(reference).replace(/[\r\n]/g, " ");
    if (/^[<>{}\\]$/.test(value)) syntaxReferences.set(offset + delta, reference);
    delta += value.length - reference.length;
    return value;
  });
  if (syntaxReferences.size === 0) return decoded;
  const retained = new Map<number, string>();
  for (const match of decoded.matchAll(VTT_EXPORT_SYNTAX[format])) {
    for (let i = match.index; i < match.index + match[0].length; i++) {
      const reference = syntaxReferences.get(i);
      if (reference !== undefined) retained.set(i, reference);
    }
  }
  const parts: string[] = [];
  let cursor = 0;
  for (const [index, reference] of retained) {
    parts.push(decoded.slice(cursor, index), reference);
    cursor = index + 1;
  }
  return parts.join("") + decoded.slice(cursor);
};

// 与 ASS 转换共用 TIME_REGEX，接受解析器已识别的点号和逗号时间码。
const vttTimeToSrtTime = (time: string): string => {
  const m = time.match(TIME_REGEX);
  if (!m) return time.replace(".", ",");
  const [, h, mm, ss, ms] = m;
  const hh = String(parseInt(h || "0", 10)).padStart(2, "0");
  const ms3 = ms.padEnd(3, "0").slice(0, 3);
  return `${hh}:${mm}:${ss},${ms3}`;
};

const normalizeVttTimeLine = (line: string): string => {
  // 抽 start/end,丢弃 cue settings(SRT 不支持 line:/position: 等)
  const match = line.match(/^(\S+)\s+-->\s+(\S+)/);
  if (!match) return line;
  return `${vttTimeToSrtTime(match[1])} --> ${vttTimeToSrtTime(match[2])}`;
};

/** 按 cue 聚合的一组内容行:origs / trans / emptiedFlags 逐行对齐;每行都软填或清空时整条 cue 只输出原文。 */
type CueGroup = { firstIndex: number; indices: number[]; origs: string[]; trans: string[]; originalOnly: boolean; emptiedFlags: boolean[] };
/**
 * 把内容行按【所属时间码行的行号】聚成 cue(Map 保留插入顺序)。key 用行号而非时间码文本:
 * 时间码逐字节相同的两个独立 cue 会被文本 key 错误合并(内容跨 cue"传送"、留下空壳)。
 * 「只出一半」的判据是 isSoftFilledHalf / isEmptiedSlot，这里按 cue 聚合。
 * 曾在 buildVttBilingualSrt 与 assembleSubtitleOutput 的 SRT/VTT/SBV 分支各写一份。
 */
const groupCues = (lines: string[], contentIndices: number[], translatedLines: string[], softFilled?: ReadonlySet<number>, emptied?: ReadonlySet<number>, timeRegex?: RegExp): Map<number, CueGroup> => {
  const groups = new Map<number, CueGroup>();
  contentIndices.forEach((index, i) => {
    const timeIdx = findTimeLineIndexBefore(lines, index, timeRegex);
    if (timeIdx === -1) return;
    const lineEmptied = isEmptiedSlot(i, emptied);
    const originalOnly = lineEmptied || isSoftFilledHalf(i, softFilled);
    const existing = groups.get(timeIdx);
    if (existing) {
      existing.indices.push(index);
      existing.origs.push(lines[index]);
      existing.trans.push(translatedLines[i]);
      existing.originalOnly &&= originalOnly;
      existing.emptiedFlags.push(lineEmptied);
    } else {
      groups.set(timeIdx, { firstIndex: index, indices: [index], origs: [lines[index]], trans: [translatedLines[i]], originalOnly, emptiedFlags: [lineEmptied] });
    }
  });
  return groups;
};

/**
 * 从【已知 cue 结构】直接生成 VTT 源的 SRT 双语输出,而不是把译文插进 VTT 文本
 * 后再用 vttToSrt 重新解析。那次重解析仅凭 VTT_SRT_TIME 正则判定 cue 边界 ——
 * 一旦某 cue 的【原文或译文正文行本身以时间码开头】(屏显内容恰好是时间码区间),
 * 就会被误判为新 cue,把该 cue 拆开、丢掉一条译文并使其后全部重新编号错位。
 * 这里 cue 边界已知(findTimeLineIndexBefore 取每条内容行前的时间码行),据此直接
 * 拼 SRT,绝不重扫正文。对规范输入与旧 vttToSrt 路径逐字节一致(时间码 .→,、
 * 丢弃 cue settings / WEBVTT / NOTE / cue id、剥 VTT 内联标签、cue 间一个空行)。
 */
export const buildVttBilingualSrt = (lines: string[], contentIndices: number[], translatedLines: string[], isOriginalFirst: boolean, softFilled?: ReadonlySet<number>, emptied?: ReadonlySet<number>, reviewed?: ReadonlyMap<number, string>): string => {
  let seq = 0;
  const cues: string[] = [];
  for (const [timeIdx, group] of groupCues(lines, contentIndices, translatedLines, softFilled, emptied)) {
    seq += 1;
    const origs = group.origs.map((line) => stripVttInline(line));
    // 空译文回退原文并保持逐行对齐(判据见 orElseSource):空的一半
    // 会在时间轴后紧跟一个空行,而空行是 SRT 的 cue 分隔符 —— 整条 cue 被截断。
    // 有意清空的槽位除外:填空格(不断 cue、视觉空白),整条 cue 全空时只出原文。
    const trans = fillEmptyTranslations(group.trans.map((line) => stripVttInline(line)), origs, group.emptiedFlags);
    const edit = reviewed?.get(timeIdx);
    const body = joinBilingualHalves(origs.join("\n"), edit ?? trans.join("\n"), isOriginalFirst, "\n", edit === undefined ? group.originalOnly : !edit.trim());
    cues.push(`${seq}\n${normalizeVttTimeLine(lines[timeIdx].trim())}\n${decodeVttForExport(body, "srt")}`);
  }
  // 与 vttToSrt 收尾一致:合并 3+ 连续空行(空译文留下的尾随空行 + cue 间空行)
  return cues.join("\n\n").replace(/^\n+/, "").replace(/\n{3,}/g, "\n\n");
};

// ASS 覆盖标签处理：翻译前剥离，翻译后还原
// 匹配行首连续的 ASS 覆盖标签块，如 {\an8}、{\an8\i1\b1}
const ASS_LEADING_TAGS_REGEX = /^(\{[^}]*\})+/;
// 匹配所有 ASS 覆盖标签块（用于剥离段内的内联标签）
const ASS_ALL_TAGS_REGEX = /\{[^}]*\}/g;
// 保护槽 = 一个 \N/\n 硬换行,连同【紧贴其前后】的整串覆盖标签。排版行(sign)就长这样:
// 每个 \N 开一个新的视觉分段,分段样式写在断点旁的标签里 —— 标签从所在位置起生效,
// 中间没有字,所以 `England{\c}\NLondon` 与 `England\N{\c}London` 语义相同,野生字幕
// 两种写法都有,都得保住。段【内】的标签(`the {\i1}second{\i0} door`)不进保护槽 ——
// 见下面的取舍说明。
const ASS_SEGMENT_BREAK_REGEX = /(?:\{[^}]*\})*\\[Nn](?:\{[^}]*\})*/g;
// 占位符形态。发出侧写死 ###n###;还原侧宽松些(引擎可能在井号/数字间塞空格),
// 且只在该行确实有保护槽时才跑,认不出编号的一律清掉 —— 字面 token 泄进字幕比丢标签更难看。
const assSpanToken = (n: number): string => `###${n}###`;
// ⚠ 井号必须【定长上界】而不是 #+:相邻两槽(\N 紧跟一个 {\c…} 标签,正是报告里那种
// 排版行)在 wire 上是 ###1######2###,贪婪的 #+ 会把中间六个井号一口吞掉,后一槽剩下
// 半截 "2###" 泄进字幕。
const ASS_SPAN_TOKEN_REGEX = /#{1,3} ?(\d+) ?#{1,3}/g;

// 绘图模式检测:{\p1}..{\p9}(含小数 \p1.5 等)开启矢量绘图,其后的"文本"
// 是坐标指令(m 0 0 l 100 0 …),不是语言内容。
export const ASS_DRAWING_MODE_REGEX = /\{[^}]*\\p\s*[1-9]/;

export interface SubtitleTagMap {
  /** 行首的 VTT 说话人标注或 ASS 覆盖标签，如 "{\an8}" */
  leadingTags: string;
  /** 原生 VTT 行末的说话人结束标签。 */
  trailingTags?: string;
  /** 行内保护槽的原文,按 ###n### 编号回填(见 prepareAssForTranslation) */
  spans?: string[];
  /** 整行原样保留(绘图模式等不可翻译行):还原时直接返回该值 */
  verbatim?: string;
}

export type AssTagMap = SubtitleTagMap;

/**
 * 翻译前：剥离行首覆盖标签，分段断点换成编号占位符
 * - {\...} 头部标签记录后剥离(译文重新补回行首)
 * - `\N` 连同紧贴其前后的标签串换成 ###n### 占位符,还原时按编号回填
 * - 段内的内联 {\...} 标签直接剥离(不记录,回不来)
 * - 绘图模式行({\p1} 矢量遮罩)整行跳过:坐标串不是文本,送翻译会被改写,
 *   双语导出还会把坐标垃圾渲染上屏。cleanLines 占位 ""(空白行不进翻译),
 *   还原时原样返回。
 *
 * ⚠ `\N` 曾经转成真实换行、其后的标签跟段内标签一样直接删 —— 对排版行是净丢失:
 * chunk 路径(gtxFreeAPI 默认服务)按行 join/split 对齐,进 wire 前把真实换行压成
 * 空格(pipeline.ts),于是 `{\pos(…)}Air mail:\NEngland\N{\c&H464687&}London` 译出来
 * 是一行连排、分段颜色全丢(subtitle-translator 报告的原形)。占位符是实测选型:
 * 字面 \N 送 gtx 回来是 "NEngland"(反斜杠被吃),PUA 私用区字符被整个剥掉只剩裸数字
 * (往字幕里注入垃圾),###n### 在 zh/ja/ar/fr 上原样回传(2026-08-11 实测)。
 *
 * ⚠ 段【内】标签刻意不保护 —— 试过,是负收益:`the {\i1}second{\i0} door` 会变成
 * `the ###0###second###1### door`,引擎把被占位符夹住的词当成标记边界【原样吐回】,
 * 译文里留一个没翻的 "second"。丢个斜体没人报过,句子里嵌个外文词一眼就看见。
 * 分段断点没这问题:它落在句子边界上,两侧都是完整句子。
 * 引擎仍可能把长句正中的占位符整个吃掉(实测会),那一槽还原不出就丢弃 —— 那是
 * 排版换行,libass 本来也会重新折行,绝不留半截 token 在字幕里。
 */
export const prepareAssForTranslation = (contentLines: string[]): { cleanLines: string[]; tagMaps: SubtitleTagMap[] } => {
  const cleanLines: string[] = [];
  const tagMaps: SubtitleTagMap[] = [];

  for (const line of contentLines) {
    if (ASS_DRAWING_MODE_REGEX.test(line)) {
      tagMaps.push({ leadingTags: "", verbatim: line });
      cleanLines.push("");
      continue;
    }

    // 1. 提取行首的连续覆盖标签
    let leadingTags = "";
    let remaining = line;
    const leadingMatch = line.match(ASS_LEADING_TAGS_REGEX);
    if (leadingMatch) {
      leadingTags = leadingMatch[0];
      remaining = line.substring(leadingTags.length);
    }

    // 2. 分段断点(\N + 其后的标签串):记录原文,替身送出。必须排在剥离之前,
    //    否则 \N 后面的分段样式会先被当成普通内联标签删掉。
    const spans: string[] = [];
    remaining = remaining.replace(ASS_SEGMENT_BREAK_REGEX, (span) => {
      spans.push(span);
      return assSpanToken(spans.length - 1);
    });

    // 3. 剥离段内的内联覆盖标签(占位符不含花括号,不会被这一步碰到)
    remaining = remaining.replace(ASS_ALL_TAGS_REGEX, "");

    // 4. 无正文行(标签 + \N 之外没有任何文字):整行 verbatim,不送翻译。
    //    旧代码里这种行变成 "\n",trim 后是空行、两条批处理路径都不发送;
    //    换成占位符后它非空了 —— 送出去只会白花一次请求,还可能拿回被引擎
    //    改写的 token 垃圾(裸数字)直接进字幕。没有可翻译内容,原样保留即正确。
    if (remaining.replace(ASS_SPAN_TOKEN_REGEX, "").trim() === "") {
      tagMaps.push({ leadingTags: "", verbatim: line });
      cleanLines.push("");
      continue;
    }

    tagMaps.push({ leadingTags, spans });
    cleanLines.push(remaining);
  }

  return { cleanLines, tagMaps };
};

/** 原生 VTT 在本地保存说话人标注。只有一行中途切换说话人时才需要分段占位。 */
export const prepareSubtitleForTranslation = (contentLines: string[], fileType: string) => {
  if (fileType === "ass") return prepareAssForTranslation(contentLines);
  const tagMaps: SubtitleTagMap[] = [];
  if (fileType !== "vtt") return { cleanLines: contentLines, tagMaps };
  const cleanLines = contentLines.map((line, index) => {
    if (!line.includes("<")) return line;
    const spans: string[] = [];
    const literalIds = new Set(Array.from(line.matchAll(ASS_SPAN_TOKEN_REGEX), (match) => match[1]));
    let cursor = 0;
    let text = "";
    let leadingTags = "";
    let trailingTags = "";
    for (const tag of line.matchAll(VTT_VOICE_BOUNDARY)) {
      text += line.slice(cursor, tag.index);
      cursor = tag.index + tag[0].length;
      if (text === "") leadingTags += tag[0];
      else if (cursor === line.length) trailingTags = tag[0];
      else {
        let id = spans.length;
        while (literalIds.has(String(id))) id++;
        text += assSpanToken(id);
        spans[id] = tag[0];
      }
    }
    if (cursor === 0) return line;
    tagMaps[index] = { leadingTags, spans, trailingTags };
    return text + line.slice(cursor);
  });
  return { cleanLines, tagMaps };
};

const restoreVttVoices = (line: string, map: SubtitleTagMap): string => {
  if (!line.trim()) return line;
  const spans = map.spans ?? [];
  const wrap = (text: string) => map.leadingTags + text + (map.trailingTags ?? "");
  if (!spans.length) return wrap(line);
  const seen = new Set<number>();
  const restore = (token: string, digits: string) => {
    const id = Number(digits);
    if (!Object.hasOwn(spans, digits)) return token;
    if (seen.has(id)) return "";
    seen.add(id);
    return spans[id];
  };
  // 先切出完整占位符，再容忍引擎少写井号或插入空格。已还原的姓名不参与匹配。
  const restored = line.split(ASS_SPAN_TOKEN_SPLIT_REGEX).map((part) =>
    ASS_SPAN_TOKEN_EXACT_REGEX.test(part) ? restore(part, part.slice(3, -3)) : part.replace(ASS_SPAN_TOKEN_REGEX, restore),
  ).join("");
  // 引擎吞掉说话人边界时无法确定归属，只输出对白。
  return spans.some((_, id) => !seen.has(id)) ? stripVttInline(restored) : wrap(restored);
};

/**
 * 翻译后回填受保护的标签和分段。ASS 的真实换行还原为 \N。
 */
export const restoreSubtitleTags = (translatedLines: string[], tagMaps: SubtitleTagMap[], fileType: string): string[] => {
  if (tagMaps.length === 0) return translatedLines;
  return translatedLines.map((line, i) => {
    const map = tagMaps[i];
    if (!map) return line;
    if (fileType === "vtt") return restoreVttVoices(line, map);
    if (map.verbatim !== undefined) return map.verbatim;

    // 1. 将真实换行转回 ASS 硬换行 \N(LLM 自己插的换行也走这条)
    let restored = line.replace(/\r\n?|\n/g, "\\N");

    // 2. 回填行内保护槽。只在该行确实有槽时才跑,免得动到正文里的 "#1#" 之类。
    //    先按精确形态 ###n### 回填 —— 宽松网先跑会把「正文字面 #1 紧贴 token」
    //    (`Round #1###0###Fight`)从字面 # 起贪婪吞成半截假 token,槽回填不上还
    //    泄出 "0###"。宽松网只兜引擎塞空格/吞井号的残兵;已回填过的编号(引擎
    //    重复回传)与认不出的编号一律清掉,不留字面 token。
    const spans = map.spans;
    if (spans?.length) {
      const consumed = new Set<number>();
      spans.forEach((span, n) => {
        const exact = assSpanToken(n);
        if (restored.includes(exact)) {
          restored = restored.replace(exact, () => span);
          consumed.add(n);
        }
      });
      restored = restored.replace(ASS_SPAN_TOKEN_REGEX, (_, d: string) => {
        const n = Number(d);
        if (consumed.has(n) || spans[n] === undefined) return "";
        consumed.add(n);
        return spans[n];
      });
    }

    // 3. 还原行首覆盖标签
    if (map.leadingTags) {
      restored = map.leadingTags + restored;
    }

    return restored;
  });
};

export const restoreAssAfterTranslation = (translatedLines: string[], tagMaps: SubtitleTagMap[]): string[] =>
  restoreSubtitleTags(translatedLines, tagMaps, "ass");

/**
 * removeChars 的 ASS 版:跳过 ###n### 保护槽 token,只清理可见译文段
 * (与 markdown 的 applyRemoveCharsToMarkdown 同因同方)。通用版
 * applyRemoveCharsToLines 的 replaceAll 命中 token —— 用户删 `#`(字幕里
 * 常当音符用)会把 ###0### 削成裸 `0`,还原正则认不出,数字直接泄进字幕。
 * 必须在 restoreAssAfterTranslation【之前】调用(还原后清理会损坏 \N/标签)。
 * 跨 token 边界的多字符词删不到 —— 与 markdown 版同一个已接受语义。
 */
const ASS_SPAN_TOKEN_SPLIT_REGEX = /(###\d+###)/;
const ASS_SPAN_TOKEN_EXACT_REGEX = /^###\d+###$/;
export const applyRemoveCharsToSubtitleLines = (lines: string[], removeChars: string, vttMaps?: SubtitleTagMap[]): string[] => {
  if (!removeChars.trim()) return lines;
  const chars = splitBySpaces(removeChars);
  const clean = (text: string) => chars.reduce((result, char) => result.replaceAll(char, ""), text);
  return lines.map((line, i) => {
    const spans = vttMaps?.[i]?.spans;
    if (vttMaps && !spans?.length) return clean(line);
    let hasText = false;
    const cleaned = line.split(ASS_SPAN_TOKEN_SPLIT_REGEX).map((part) => {
      if (ASS_SPAN_TOKEN_EXACT_REGEX.test(part) && (!spans || Object.hasOwn(spans, part.slice(3, -3)))) return part;
      const text = clean(part);
      if (text.trim()) hasText = true;
      return text;
    }).join("");
    // 一行内的对白全被删除时，说话人边界本身不构成正文。
    return spans && cleaned !== line && !hasText ? "" : cleaned;
  });
};

export const applyRemoveCharsToAssLines = applyRemoveCharsToSubtitleLines;

/** 清理译文、记录有意清空的位置，再还原标签。失败行保留原文。 */
export function finishSubtitleLines(lines: string[], {
  softFilled, fileType, tagMaps, removeChars,
  applyRemoveChars = (values) => applyRemoveCharsToLines(values, removeChars),
}: {
  softFilled: Set<number>;
  fileType: string;
  tagMaps: SubtitleTagMap[];
  removeChars: string;
  applyRemoveChars?: (values: string[]) => string[];
}) {
  const cleaned = transformSkippingSoftFilled(lines, softFilled, (values) =>
    tagMaps.length
      ? applyRemoveCharsToSubtitleLines(values, removeChars, fileType === "vtt" ? tagMaps : undefined)
      : applyRemoveChars(values),
  );
  return {
    emptiedSlots: collectEmptiedSlots(lines, cleaned, softFilled),
    translatedLines: restoreSubtitleTags(cleaned, tagMaps, fileType),
  };
}


// ── ASS 样式辅助:颜色 / 双语字体解析 ────────────────────────────
// ASS 颜色是 &HAABBGGRR(BGR 顺序 + alpha);颜色拾取器用 #RRGGBB。AA=00 表示不透明。
export const hexToAssColor = (hex: string): string => {
  const h = hex.replace("#", "");
  const r = h.slice(0, 2);
  const g = h.slice(2, 4);
  const b = h.slice(4, 6);
  return `&H00${b}${g}${r}`.toUpperCase();
};

// 每个文字系统:默认字体 + 它能覆盖的文字系统集合(含自身) + 样式预览的示例句。
// CJK/复杂文字字体普遍含拉丁字母。
// ⚠ sample 与 font 必须同表:它俩都按 script 索引,分开放就会漂 —— 已经漂过一次
// (he 曾并进 arabic 桶,字体没事,预览却给希伯来语用户显示一句阿拉伯语)。
// 类型是必填字段,新增 script 时编译器会问你要示例句,不会再静默回落到拉丁句。
const SCRIPT_INFO: Record<string, { font: string; covers: string[]; sample: string }> = {
  latin: { font: "Arial", covers: ["latin"], sample: "The quick brown fox" },
  hans: { font: "Microsoft YaHei", covers: ["hans", "latin"], sample: "敏捷的棕色狐狸" },
  hant: { font: "Microsoft JhengHei", covers: ["hant", "latin"], sample: "敏捷的棕色狐狸" },
  jp: { font: "Yu Gothic", covers: ["jp", "latin"], sample: "すばやい茶色の狐" },
  kr: { font: "Malgun Gothic", covers: ["kr", "latin"], sample: "빠른 갈색 여우" },
  arabic: { font: "Arial", covers: ["arabic", "latin"], sample: "الثعلب البني السريع" },
  hebrew: { font: "Arial", covers: ["hebrew", "latin"], sample: "השועל החום הזריז" },
  devanagari: { font: "Nirmala UI", covers: ["devanagari", "latin"], sample: "तेज़ भूरी लोमड़ी" },
  thai: { font: "Leelawadee UI", covers: ["thai", "latin"], sample: "สุนัขจิ้งจอกสีน้ำตาล" },
};


// 语言码 → 文字系统;未列出(en/fr/ru/…)与 "auto" 一律 latin。
const LANG_SCRIPT: Record<string, string> = {
  zh: "hans",
  yue: "hans",
  "zh-hant": "hant",
  ja: "jp",
  ko: "kr",
  ar: "arabic",
  // 波斯语系/乌尔都语/普什图语/达里语/索拉尼库尔德语/维吾尔语都写阿拉伯字母。
  // 漏登记会落到 latin,跟中文配对时 resolveBilingualFonts 判定 YaHei 覆盖 latin
  // → 整条阿拉伯字母的字幕被指派 Microsoft YaHei(无阿拉伯字形)→ 导出即豆腐块。
  // kmr(库尔曼吉库尔德语)与 tr 写拉丁字母,不在此列。
  fa: "arabic",
  ur: "arabic",
  ps: "arabic",
  prs: "arabic",
  ckb: "arabic",
  ug: "arabic",
  // 希伯来文自成一系(意第绪语也写希伯来文)。字体两边都落在 Arial,
  // 但预览示例文字按 script 取 —— 混进 arabic 会让希伯来语用户看到阿拉伯语示例。
  he: "hebrew",
  yi: "hebrew",
  hi: "devanagari",
  th: "thai",
};

export const scriptOf = (lang: string): string => LANG_SCRIPT[lang] ?? "latin";
/** 样式预览用的示例句:按语言的文字系统取,让预览真正展示该字体的渲染。 */
export const sampleForLang = (lang: string): string => SCRIPT_INFO[scriptOf(lang)].sample;


// 双语字体解析(按角色):返回译文/原文各自字体。位置无关。
//  1) 用户填了具体字体 → 两者都用它
//  2) 否则译文按目标语言、原文按源语言取脚本字体;若一个字体能覆盖另一脚本 → 两者统一用它
//  3) 都覆盖不了 → 各用各自
export const resolveBilingualFonts = (
  sourceLang: string,
  targetLang: string,
  explicitFont: string
): { translation: string; original: string } => {
  const explicit = explicitFont.trim();
  if (explicit) return { translation: explicit, original: explicit };

  const ts = scriptOf(targetLang); // 译文
  const os = scriptOf(sourceLang); // 原文
  const ti = SCRIPT_INFO[ts];
  const oi = SCRIPT_INFO[os];

  if (ti.font === oi.font) return { translation: ti.font, original: oi.font };
  if (ti.covers.includes(os)) return { translation: ti.font, original: ti.font };
  if (oi.covers.includes(ts)) return { translation: oi.font, original: oi.font };
  return { translation: ti.font, original: oi.font };
};

// ── ASS 双语样式:结构化配置 + 头部生成器 ───────────────────────
// 样式按【角色】走:译文 → ASS Default 样式、原文 → Secondary 样式。
// 谁在上谁在下由 buildAssBilingualBody 按 isOriginalFirst 排绘制顺序,不影响样式。
export interface AssLineStyle {
  fontSize: number; // ASS Fontsize
  textColor: string; // hex #RRGGBB
  outlineColor: string; // hex #RRGGBB
  outline: number; // ASS Outline 宽度
  shadow: number; // ASS Shadow 粗细
  // 半透明底框:BorderStyle=3(不透明框),OutlineColour 当框填充色(我们固定
  // 用 ~50% 透明黑)。亮/杂背景下保证可读,而非靠描边。缺省 = 描边款。
  boxed?: boolean;
}

export interface AssStyleConfig {
  fontName: string; // 全局共用字体;空串 = 自动(随各自语言)
  alignment: number; // ASS Alignment(小键盘式,2=底部居中)
  marginV: number; // 底部边距
  // 样式按【角色】走:译文恒用 translation 样式、原文恒用 original 样式,与上下位置无关。
  translation: AssLineStyle; // 译文样式 → ASS Default
  original: AssLineStyle; // 原文样式 → ASS Secondary
}

export type AssStylePreset = "default" | "bilingual" | "cinematic" | "anime" | "streaming" | "boxed" | "large";

const line = (
  fontSize: number,
  textColor: string,
  outline: number,
  shadow: number,
  outlineColor = "#000000",
  boxed = false
): AssLineStyle => ({ fontSize, textColor, outlineColor, outline, shadow, ...(boxed ? { boxed: true } : {}) });

// 字号/描边按 1080p 中外双语【libass 实测 + 惯例】定:译文(主)~64、原文(副)~48
// (比值 ~1.33);58/44 实测偏小且描边 2 在亮背景上白字会糊边,故主行 64、描边 3。
// 大字号(80/60)给电视/远看:80px 配描边 2 在亮背景上几乎只剩空心轮廓,实测须 4。
// marginV 50(底部约 4.6% 屏高,常规透气量);顺序按现实常用度排列。
export const ASS_STYLE_PRESETS: Record<AssStylePreset, AssStyleConfig> = {
  default: { fontName: "", alignment: 2, marginV: 50, translation: line(64, "#FFFFFF", 3, 1), original: line(48, "#FFFFFF", 3, 1) },
  // 双色字幕组(人人影视/美剧/纪录片最常用):译文纯白耐看,原文暖黄一眼分层不串行。
  bilingual: { fontName: "", alignment: 2, marginV: 50, translation: line(64, "#FFFFFF", 3, 1), original: line(48, "#FFE066", 3, 1) },
  // 电影感:译文院线暖金为主视线,原文柔白降噪。
  cinematic: { fontName: "", alignment: 2, marginV: 50, translation: line(64, "#FFD700", 3, 1), original: line(48, "#E8E8E8", 3, 1) },
  // 番剧蓝边:日漫字幕组经典白字配深蓝描边,在明亮高饱和画面下比纯黑描边更柔和清晰。
  anime: { fontName: "", alignment: 2, marginV: 50, translation: line(64, "#FFFFFF", 3, 1, "#1B4F9C"), original: line(46, "#E6F0FF", 3, 1, "#1B4F9C") },
  // 流媒体(Netflix / Apple TV 现代风):略小字号、极细描边 + 柔和投影,原文浅灰降低画面干扰。
  streaming: { fontName: "", alignment: 2, marginV: 50, translation: line(60, "#FFFFFF", 1, 3), original: line(44, "#D4D4D8", 1, 3) },
  // 底框:白字 + 半透明黑框(BorderStyle=3),无描边无阴影(outline 当框内边距)。
  // 框色 = outlineColor「#0000009E」:黑、CSS alpha 0x9E≈62% 不透明(可在抽屉里改色+透明度)。
  boxed: { fontName: "", alignment: 2, marginV: 50, translation: line(64, "#FFFFFF", 4, 0, "#0000009E", true), original: line(48, "#FFFFFF", 4, 0, "#0000009E", true) },
  large: { fontName: "", alignment: 2, marginV: 50, translation: line(80, "#FFFFFF", 4, 1), original: line(60, "#FFFFFF", 4, 1) },
};

export const ASS_STYLE_PRESET_KEYS = Object.keys(ASS_STYLE_PRESETS) as AssStylePreset[];

// 单条 Style 行。Format 顺序见下方 [V4+ Styles] 的 Format: 行。font 按行(top/bottom)各传各的。
// boxed:BorderStyle=3(不透明框),OutlineColour 即框填充色 —— 取用户 outlineColor 的
// RGB +【它自带的 alpha 位】,所以底框颜色和透明度都可调。ASS 的 alpha 与 CSS 相反
// (00=不透明、FF=全透明)→ assAlpha = 255 − cssAlpha;无 alpha 位(纯 #RRGGBB)视为
// 不透明。其余款 BorderStyle=1(描边+阴影)。
const boxFill = (cssHex: string): string => {
  const h = cssHex.replace("#", "");
  const cssA = h.length >= 8 ? parseInt(h.slice(6, 8), 16) : 255;
  const assA = (255 - (Number.isFinite(cssA) ? cssA : 255)).toString(16).padStart(2, "0").toUpperCase();
  return `&H${assA}${hexToAssColor("#" + h.slice(0, 6)).slice(4)}`; // slice(4) 去掉 "&H00" 取 BBGGRR
};
const buildStyleLine = (name: "Default" | "Secondary", font: string, s: AssLineStyle, config: AssStyleConfig): string => {
  const borderStyle = s.boxed ? 3 : 1;
  const outlineColour = s.boxed ? boxFill(s.outlineColor) : hexToAssColor(s.outlineColor);
  return `Style: ${name},${font},${s.fontSize},${hexToAssColor(
    s.textColor
  )},&H000000FF,${outlineColour},&H00000000,0,0,0,0,100,100,0,0,${borderStyle},${s.outline},${s.shadow},${config.alignment},${ASS_STYLE_MARGIN_L},${ASS_STYLE_MARGIN_R},${config.marginV},1`;
};

export const buildAssHeader = (config: AssStyleConfig, sourceLang: string, targetLang: string): string => {
  const fonts = resolveBilingualFonts(sourceLang, targetLang, config.fontName);
  return `[Script Info]
Title: Bilingual Subtitles
ScriptType: v4.00+
WrapStyle: 0
ScaledBorderAndShadow: Yes
PlayResX: ${ASS_PLAY_RES_X}
PlayResY: ${ASS_PLAY_RES_Y}
Collisions: Normal

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${buildStyleLine(STYLE_TRANSLATION, fonts.translation, config.translation, config)}
${buildStyleLine(STYLE_ORIGINAL, fonts.original, config.original, config)}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;
};

// ── ASS 宽度自适应换行(#69) ───────────────────────────────
// 识别源(whisper/qwen-asr)经 VAD 切分后仍有少量 40-60 字长句,导出 ASS 后
// 单行超出画面安全区。今天这些行靠 libass 的 WrapStyle:0 在渲染期做智能
// 均衡软折,断点不可控;这里改为导出期插【确定性 \N 硬断点】:优先句末标点、
// 其次句读标点、再次空格/CJK 字间;闭合标点不落行首、开放标点不落行尾
// (避头尾/kinsoku,允许行尾小幅突出);尾行过短回拉;已有 \N 是强制断点,
// 逐段独立包折。只影响本工具生成头部的两条双语 ASS 路径(SRT/VTT→ASS 与
// 原生 ASS rebuild)—— in-place 沿用源样式的路径 PlayResX/Fontsize 未知,
// 不碰。宽度是估算(全角≈1em、拉丁大小写混合≈0.55em、Bold/ScaleX/Spacing
// 当前固定 0/100/0 与前提一致)。CJK 精确、普通大小写文本略保守(偶尔早折,
// 只是观感);但全大写拉丁实测低估约 20%(0.55 vs ~0.67em),偏差方向会反转为
// 溢出 —— 溢出的段仍有 WrapStyle:0 软折兜底,最坏情况是那几行退回渲染期
// 非确定软折(= 旧行为),不是出画硬伤。

// 与 buildAssHeader/buildStyleLine 共用的几何常量 —— 头部、Style 行、换行器
// 三处读同一份数字,改分辨率/边距不会漂。
export const ASS_PLAY_RES_X = 1920;
export const ASS_PLAY_RES_Y = 1080;
export const ASS_STYLE_MARGIN_L = 30;
export const ASS_STYLE_MARGIN_R = 30;

/** 每行容量(全角字数;UI「≈N 字/行」提示与换行共用同一公式)。 */
export const assCharsPerLine = (fontSize: number): number =>
  Math.floor((ASS_PLAY_RES_X - ASS_STYLE_MARGIN_L - ASS_STYLE_MARGIN_R) / Math.max(fontSize, 1));

// 断点语义档:句末 > 句读 > 空格 > 全角字间(同档取行内最后一个)。
const SENTENCE_PUNCT = new Set("。．｡！？‥…!.?");
const CLAUSE_PUNCT = new Set("，、；：·,;:");
// 避头尾:不得落行首(闭合类)/不得落行尾(开放类)。直引号 ' " 中立不进表
// (don't 的省字符被当引号会误伤)。
const NO_LINE_START = new Set("。．｡，、；：！？‥…·」』）］｝】》〉»›”’％‰℃%.,!?;:)]}");
const NO_LINE_END = new Set("‘“「『（［｛【《〈〔«‹([{");

// 组合记号/连字控制符:零宽黏前字(断点会让它脱离基字)。
const WRAP_MARK = /\p{M}|\u200D/u;
// 东南亚无词间空格的文字(泰/老/高棉/缅甸):词内没有空格,按基字断(无音节
// 词典的降级);天城体等用空格分词的文字走 \p{L} 词段规则,不在此列。
const WRAP_SEA = /[\u0E00-\u0E7F\u0E80-\u0EFF\u1780-\u17FF\u1000-\u109F]/;
// 全角区:CJK 标点(U+3001-303F;U+3000 空格单独处理)+ 全角形式(U+FF00-FFEF)。
const WRAP_FULLWIDTH = /[\u3001-\u303F\uFF00-\uFFEF]/;
const WRAP_WIDE_SCRIPT = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u;
const WRAP_EMOJI = /\p{Extended_Pictographic}/u;
// 符号(♪ ★ © …)按全角宽计、可断;货币符 \p{Sc}($ €)刻意不在内 —— 落到
// 「未知字符」类黏进 $100 这种词段,不会把 $ 和数字断开。
const WRAP_SYMBOL = /\p{So}|\p{Sm}/u;
// 阿拉伯/希伯来:连写体词中切断=字形错误,词内不可断(0.6 偏保守)。
const WRAP_ARABIC_HEBREW = /\p{Script=Arabic}|\p{Script=Hebrew}/u;
const WRAP_WORD_CHAR = /\p{L}|\p{N}/u;

type WrapAtom = {
  cp: string; // 原文片段(码点、{\…} 标签或 \h/\n 序列)
  w: number; // 宽度(em)
  cls: "tag" | "space" | "word" | "wide" | "mark";
  role?: "sentence" | "clause"; // 可断标点的语义档
  kinsokuStart?: boolean; // 不得落行首(闭合类)
  kinsokuEnd?: boolean; // 不得落行尾(开放类)
  consumable?: boolean; // ASCII 空格:断点处消费(行尾不留、下行不以空格开头)
};

const classifyWrapAtom = (ch: string): WrapAtom => {
  let atom: WrapAtom;
  if (ch === " ") atom = { cp: ch, w: 0.28, cls: "space", consumable: true };
  // 全角空格不消费(可能是作者有意的排版定位),前后皆可断。
  else if (ch === "\u3000") atom = { cp: ch, w: 1.0, cls: "space" };
  else if (WRAP_MARK.test(ch)) atom = { cp: ch, w: 0, cls: "mark" };
  else if (WRAP_SEA.test(ch)) atom = { cp: ch, w: 0.6, cls: "wide" };
  else if (WRAP_WIDE_SCRIPT.test(ch) || WRAP_FULLWIDTH.test(ch) || WRAP_EMOJI.test(ch) || WRAP_SYMBOL.test(ch)) atom = { cp: ch, w: 1.0, cls: "wide" };
  else if (WRAP_ARABIC_HEBREW.test(ch)) atom = { cp: ch, w: 0.6, cls: "word" };
  else if (WRAP_WORD_CHAR.test(ch)) atom = { cp: ch, w: 0.55, cls: "word" };
  // 其余(ASCII 标点、未列字符):并入不可断词段。宽度:ASCII 取 0.5,其余
  // 取保守的 1.0 —— 未知字符偏大会「提前换行」而不是溢出;不可断防切断
  // 未列出的连写文字(一个 48 字符无空格超长词在 1860px 内也放得下,真超
  // 了由硬切兜底)。
  else atom = { cp: ch, w: ch.codePointAt(0)! < 0x80 ? 0.5 : 1.0, cls: "word" };
  if (SENTENCE_PUNCT.has(ch)) atom.role = "sentence";
  else if (CLAUSE_PUNCT.has(ch)) atom.role = "clause";
  if (NO_LINE_START.has(ch)) atom.kinsokuStart = true;
  if (NO_LINE_END.has(ch)) atom.kinsokuEnd = true;
  return atom;
};

const atomizeAssSegment = (seg: string): WrapAtom[] => {
  const atoms: WrapAtom[] = [];
  for (let i = 0; i < seg.length; ) {
    // ASS 覆盖标签 {\i1}/{\an8}/…:零宽、原子不拆(未闭合的 { 当普通字符)。
    if (seg[i] === "{") {
      const close = seg.indexOf("}", i);
      if (close > i) {
        atoms.push({ cp: seg.slice(i, close + 1), w: 0, cls: "tag" });
        i = close + 1;
        continue;
      }
    }
    // \h = 不换行空格(黏词);\n = 软换行(渲染需要时才折)→ 按空格候选处理。
    // \N 在入口已 split 掉,不会到这里。
    if (seg[i] === "\\" && (seg[i + 1] === "h" || seg[i + 1] === "n")) {
      atoms.push(
        seg[i + 1] === "h"
          ? { cp: seg.slice(i, i + 2), w: 0.28, cls: "word" }
          : { cp: seg.slice(i, i + 2), w: 0.28, cls: "space", consumable: true }
      );
      i += 2;
      continue;
    }
    const ch = String.fromCodePoint(seg.codePointAt(i)!);
    atoms.push(classifyWrapAtom(ch));
    i += ch.length;
  }
  return atoms;
};

/** 尾行最小宽度(em):约「1 全角字 + 1 标点」,防行尾只剩一个字/一个标点。 */
const WRAP_MIN_TAIL_EM = 1.6;
/** 避头尾允许的行尾突出上限(em):连续闭合串(”。」)实际不超过 2-3 字。 */
const WRAP_PROTRUSION_MAX = 3;

/** 候选从标点顺延过其后紧贴的整个闭合串 —— 处理 ”。/。」 紧邻,断点落在串后。 */
const extendClosingRun = (atoms: WrapAtom[], i: number): number => {
  let j = i + 1;
  while (j < atoms.length && atoms[j].kinsokuStart) j++;
  return j - 1;
};

/** 硬切:整行被一个不可断词占满时的保命兜底,允许违反避头尾,至少前进 1 atom。 */
const hardCutAss = (atoms: WrapAtom[], start: number, maxEm: number): number => {
  let w = 0;
  let cut = start;
  for (let j = start + 1; j < atoms.length; j++) {
    if (w + atoms[j].w > maxEm) break;
    w += atoms[j].w;
    cut = j;
  }
  return cut;
};

const wrapAssSegment = (seg: string, maxEm: number): string => {
  const atoms = atomizeAssSegment(seg);
  if (atoms.length === 0) return seg;
  if (atoms.reduce((s, a) => s + a.w, 0) <= maxEm) return seg; // fit 段零改动
  const lines: WrapAtom[][] = [];
  let start = 0;
  while (start < atoms.length) {
    let sentenceCut = -1;
    let clauseCut = -1;
    let spaceCut = -1;
    let wideCut = -1;
    // 行内是否已有可见内容(非空白/零宽 atom)。空格断点不得登记在段首空白里:
    // 断在那儿会产出一个只有空白的首行(渲染成空行、两半行数错位)—— 段首
    // 缩进应黏住后文一起走,不单独成行。
    let lineHasContent = false;
    let width = 0;
    let protruded = 0;
    let i = start;
    while (i < atoms.length) {
      const a = atoms[i];
      if (i > start && width + a.w > maxEm) {
        // 避头尾「追込」:溢出 atom 是闭合标点则收入行尾(允许小幅突出,连续
        // 封顶 3em)—— 这同时是幂等性的关键:突出的标点重跑时仍被收入,
        // 不会再断第二次。
        if (a.kinsokuStart && protruded < WRAP_PROTRUSION_MAX && width + a.w <= maxEm + WRAP_PROTRUSION_MAX) protruded++;
        else break;
      }
      width += a.w;
      // 候选登记 =「在第 i 个 atom 之后断」。下一 atom 是组合记号时不可断
      // (会脱离基字);标签/记号自身不登记(标签黏后文)。
      const next = atoms[i + 1];
      if (a.cls !== "mark" && a.cls !== "tag" && next !== undefined && next.cls !== "mark") {
        if (a.role) {
          // ASCII 标点只在后随空格/全角字符时可断 —— 防切 1,000 / e.g. / 3.14
          // (全角标点在中文排印里就是这么断的,无此条件)。
          const ascii = a.cp.codePointAt(0)! < 0x80;
          if (!ascii || next.cls === "space" || next.cls === "wide") {
            const cut = extendClosingRun(atoms, i);
            if (a.role === "sentence") sentenceCut = cut;
            else clauseCut = cut;
          }
        } else if (a.cls === "space" && lineHasContent) spaceCut = i;
        else if (a.cls === "wide") wideCut = i;
      }
      if (a.cls !== "space" && a.cls !== "mark" && a.cls !== "tag") lineHasContent = true;
      i++;
    }
    if (i >= atoms.length) {
      lines.push(atoms.slice(start)); // 剩余全部装下(含受控突出)
      break;
    }
    let cut = sentenceCut >= 0 ? sentenceCut : clauseCut >= 0 ? clauseCut : spaceCut >= 0 ? spaceCut : wideCut;
    if (cut >= 0) {
      // 避头尾 ±1 修正(有界):闭合标点拉回上行尾(cut++),开放标点推下行(cut--)。
      let guard = 0;
      while (guard++ < 4 && cut >= start && cut < atoms.length - 1) {
        if (atoms[cut + 1].kinsokuStart) {
          cut++;
          continue;
        }
        if (atoms[cut].kinsokuEnd) {
          cut--;
          continue;
        }
        break;
      }
      if (cut < start) cut = -1; // 修正推过了头 → 放弃,走硬切
    }
    if (cut === -1) cut = hardCutAss(atoms, start, maxEm);
    // 断点处的 ASCII 空格消费掉(行尾不留、下行不以空格开头)。cut 落在空格上
    // 时空格本身不进任何一侧;cut 落在标点/字上时,其后紧跟的空格一并消费
    // (下行不以空格开头 —— "e.g.\N␣some" 这种)。
    lines.push(atoms[cut].cls === "space" && atoms[cut].consumable ? atoms.slice(start, cut) : atoms.slice(start, cut + 1));
    start = cut + 1;
    if (atoms[start]?.cls === "space" && atoms[start].consumable) start++;
  }
  // widow 回拉:尾行过短(约 1 字 + 1 标点)时从上一行尾搬 atom,至尾行达标
  // 或上一行搬空(合并成一行)。搬运不得制造新的避头尾违例 —— 会违例就停,
  // 接受短尾。不跨已有 \N:回拉只发生在本段的软断点上(入口已按 \N 分段)。
  while (lines.length >= 2) {
    const tail = lines[lines.length - 1];
    const prev = lines[lines.length - 2];
    if (tail.reduce((s, a) => s + a.w, 0) >= WRAP_MIN_TAIL_EM || prev.length === 0) break;
    const move = prev[prev.length - 1];
    if (move.kinsokuStart || prev[prev.length - 2]?.kinsokuEnd) break;
    tail.unshift(move);
    prev.pop();
    if (prev.length === 0) lines.splice(lines.length - 2, 1);
  }
  return lines.map((l) => l.map((a) => a.cp).join("")).join("\\N");
};

/**
 * 对一条 Dialogue 正文做宽度自适应硬换行:已有的字面 \N 全部保留为强制断点,
 * 逐段独立包折、互不相干;只对超过可用宽度((PlayResX-边距)/字号)的段插 \N。
 * fit 段零改动(幂等),全程只允许「插入 \N / 消费断点处 ASCII 空格」两种变化。
 */
export const wrapAssDialogueText = (text: string, fontSize: number): string => {
  if (!text) return text;
  const maxEm = (ASS_PLAY_RES_X - ASS_STYLE_MARGIN_L - ASS_STYLE_MARGIN_R) / fontSize;
  if (!Number.isFinite(maxEm) || maxEm < 1) return text; // 异常字号不包折
  return text.split("\\N").map((seg) => wrapAssSegment(seg, maxEm)).join("\\N");
};

// 剥【所有】行内覆盖标签(如 {\an8}/{\i1}/{\pos(..)}),使文本在干净 Default/Secondary 下渲染。
// 「重新排版」=放弃源样式,故行首/行中/行尾标签一律剥掉;\N 硬换行不在花括号内,不受影响。
const stripAllAssTags = (s: string): string => s.replace(/\{[^}]*\}/g, "");

/**
 * 原生 ASS「重新排版(放弃源样式)」:丢弃源 [Script Info]/[V4+ Styles],用 buildAssHeader
 * 重建头部,把每条可译 Dialogue 重排成 Default(译文)/Secondary(原文) 两行;非对白/verbatim
 * 行原样保留(它们引用的源具名样式已不存在 → libass 回退 Default)。仅用于双语。
 *
 * 时间取自源 Dialogue 行的字段 1/2(ASS/SSA 通用),无需转换。
 */
export const buildNativeAssRebuild = (
  lines: string[],
  contentIndices: number[],
  translatedLines: string[],
  verbatimIndices: Set<number>,
  config: AssStyleConfig,
  sourceLang: string,
  targetLang: string,
  isOriginalFirst: boolean,
  cleanedContents?: string[],
  // 末位可选:插在中间会让既有位置实参整体错位(tsc 已当场抓到一次)。
  softFilled?: ReadonlySet<number>,
  // removeChars 有意清空的槽位(collectEmptiedSlots):译文行留白、只出原文那一条。
  emptied?: ReadonlySet<number>,
  // 宽度自适应换行(#69):译文/原文按 config 各自字号包折(见 wrapAssDialogueText)。
  // 排在末位,避免位置实参错位。
  autoWrap?: boolean
): string => {
  const header = buildAssHeader(config, sourceLang, targetLang);

  // 源 [Events] 正文起点:[Events] 行后第一条 Format: 行之后。
  const evIdx = lines.findIndex((l) => /^\[Events\]/i.test(l.trim()));
  let bodyStart = 0;
  if (evIdx !== -1) {
    const fmtIdx = lines.findIndex((l, i) => i > evIdx && /^Format:/i.test(l.trim()));
    bodyStart = fmtIdx !== -1 ? fmtIdx + 1 : evIdx + 1;
  }

  // 行号 → {译文, 原文文本}
  const byIndex = new Map<number, { trans: string; orig: string; slot: number }>();
  // slot = translatedLines 的下标 —— 软填集合按它计,而外层循环走的是物理行号。
  contentIndices.forEach((idx, i) => {
    byIndex.set(idx, { trans: translatedLines[i], orig: cleanedContents?.[i] ?? lines[idx], slot: i });
  });

  const out: string[] = [];
  for (let i = bodyStart; i < lines.length; i++) {
    const entry = byIndex.get(i);
    if (entry && !verbatimIndices.has(i)) {
      const parts = lines[i].split(",");
      const start = parts[1]?.trim() ?? "0:00:00.00";
      const end = parts[2]?.trim() ?? "0:00:00.00";
      const origText = stripAllAssTags(entry.orig);
      const lineEmptied = isEmptiedSlot(entry.slot, emptied);
      // 有意清空(removeChars 删光)→ 译文文本留白,不许 orElseSource 填回带 ♪ 的原文。
      const transText = lineEmptied ? "" : orElseSource(stripAllAssTags(entry.trans), origText);
      // 宽度自适应换行:两半按各自字号独立包折;空译文(emptied)不折。
      const wrappedTrans = autoWrap && transText ? wrapAssDialogueText(transText, config.translation.fontSize) : transText;
      const wrappedOrig = autoWrap && origText ? wrapAssDialogueText(origText, config.original.fontSize) : origText;
      const transLine = `Dialogue: 0,${start},${end},${STYLE_TRANSLATION},NTP,0000,0000,0000,,${wrappedTrans}`;
      const origLine = `Dialogue: 0,${start},${end},${STYLE_ORIGINAL},NTP,0000,0000,0000,,${wrappedOrig}`;
      // 软填(未译出)或有意清空 → 只出一条,别复读/别出空 Dialogue(判据见两个判据函数)。
      out.push(isSoftFilledHalf(entry.slot, softFilled) || lineEmptied ? origLine : isOriginalFirst ? `${transLine}\n${origLine}` : `${origLine}\n${transLine}`);
    } else {
      out.push(lines[i]); // 非对白/verbatim 原样保留
    }
  }
  return `${header}\n${out.join("\n")}`;
};

/**
 * Assemble the final subtitle file from translated content lines. Pure —
 * extracted verbatim from SubtitleTranslator's generateSubtitle closure so the
 * CLI shares the exact same assembly (bilingual modes + ASS/LRC/SRT/VTT/SBV
 * quirks). removeChars/ASS-tag-restore happen BEFORE this (see callers).
 */
export const assembleSubtitleOutput = (input: {
  /** Reviewed timed cues keyed by source timecode line. Edits may change the number of text lines. */
  reviewedTimedCues?: ReadonlyMap<number, string>;
  /** All physical lines of the source file. */
  lines: string[];
  /** Physical index of each translatable content line (from filterSubLines). */
  contentIndices: number[];
  /** Source dialogue for each slot. Native VTT can retain voice annotations. */
  contentLines: string[];
  /** Translated text per content line — post removeChars + restoreAssAfterTranslation. */
  translatedLines: string[];
  fileType: string;
  assContentStartIndex: number;
  /** Protected ASS overrides or native VTT voice annotations, indexed by content line. */
  tagMaps: SubtitleTagMap[];
  isBilingual: boolean;
  isOriginalFirst: boolean;
  bilingualFormat: BilingualFormat;
  assNativeRebuild: boolean;
  assStyle: AssStyleConfig;
  sourceLanguage: string;
  exportLang: string;
  /**
   * 软填(保留原文)槽位下标 —— translatedLines 的下标,不是物理行号。
   * 双语装配据此决定哪些行只输出一半(判据见 isSoftFilledHalf)。
   * 省略时【一律拼两半】:宁可对真软失败的行复读,也不要把合法译成自身的
   * 行(专有名词/数字/♪)吃掉一半。
   */
  softFilledIndices?: ReadonlySet<number>;
  /**
   * 被 removeChars【有意清空】的槽位下标(collectEmptiedSlots,与 softFilledIndices
   * 同源同形)。这些槽位不能走「空译文回退原文」—— 用户明确要求删掉的字符
   * (典型:整行只有 ♪ 的音乐 cue)被回退原样还回去,功能在用户眼里就是失效。
   * 仅译文模式:cue 外壳保留(时间码在、正文留一个不可见空格,避免多行 cue
   * 被空行截断);双语模式:只出原文那一半(同软填的呈现)。
   */
  emptiedIndices?: ReadonlySet<number>;
  /**
   * ASS 宽度自适应换行(#69):对【本工具生成头部】的两条双语 ASS 路径
   * (SRT/VTT→ASS、原生 ASS rebuild)的超长 Dialogue 按 PlayResX/边距/字号
   * 估算插 \N(见 wrapAssDialogueText)。省略 = 不包折,输出与旧行为逐字节
   * 一致 —— 引擎层默认关,默认值由两个调用方各自从 SUBTITLE_DEFAULTS 解析
   * (与 contextAware 同款分层)。in-place 沿用源样式的 ASS 路径不受此参
   * 影响(源 Style 指标未知)。
   */
  assAutoWrap?: boolean;
}): string => {
  const { lines, contentIndices, contentLines, fileType, assContentStartIndex, tagMaps, isBilingual, isOriginalFirst, bilingualFormat, assNativeRebuild, assStyle, sourceLanguage, exportLang, softFilledIndices: softFilled, emptiedIndices: emptied, assAutoWrap } = input;
  // 每个槽位装配为一个物理行;ASS 的硬换行已由 restore 转成字面 \\N。
  let reviewed = input.reviewedTimedCues;
  if (reviewed && fileType === "vtt") {
    reviewed = new Map(Array.from(reviewed, ([i, text]) => [i, stripVttInline(text)]));
  }
  const convertVttToAss = isBilingual && fileType === "vtt" && bilingualFormat === "ass";
  const translatedLines = input.translatedLines.map((line) => (convertVttToAss ? stripVttInline(line) : line).replace(/\r\n?|\n/g, " "));
  if (isBilingual && fileType === "ass" && assNativeRebuild) {
    const verbatimIndices = new Set(contentIndices.filter((_, i) => tagMaps[i]?.verbatim !== undefined));
    return buildNativeAssRebuild(lines, contentIndices, translatedLines, verbatimIndices, assStyle, sourceLanguage, exportLang, isOriginalFirst, contentLines, softFilled, emptied, assAutoWrap);
  }
  if (isBilingual && bilingualFormat === "ass" && (fileType === "srt" || fileType === "vtt")) {
    const wrapText = fileType === "vtt" || assAutoWrap
      ? (text: string, role: "translation" | "original") => {
          const decoded = fileType === "vtt" ? decodeVttForExport(text, "ass") : text;
          return assAutoWrap ? wrapAssDialogueText(decoded, assStyle[role].fontSize) : decoded;
        }
      : undefined;
    // 同时导出原生 VTT 时，contentLines 仍保有说话人标注。
    const originals = fileType === "vtt" ? contentLines.map((line) => stripVttInline(line)) : contentLines;
    return `${buildAssHeader(assStyle, sourceLanguage, exportLang)}\n${buildAssBilingualBody(lines, contentIndices, translatedLines, isOriginalFirst, originals, softFilled, emptied, wrapText, reviewed)}`;
  }
  if (isBilingual && fileType === "vtt" && bilingualFormat === "srt") {
    // 按源 cue 结构生成 SRT，正文里形似时间码的行也属于当前 cue。
    return buildVttBilingualSrt(lines, contentIndices, translatedLines, isOriginalFirst, softFilled, emptied, reviewed);
  }

  // null = "drop from final join" sentinel,用于 SRT/VTT 多行 cue 聚合后跳过补位行
  const outputLines: (string | null)[] = [...lines];

  contentIndices.forEach((index, i) => {
    // 译文为空(VTT 纯内联标签行剥完即空、模型返空、软失败填空)时回退
    // 原文行(与失败面板"保留原文"同语义):仅译文模式下空行会让该 cue 失去
    // 唯一内容行 —— 重新解析丢 cue,对照校对面板源/译按序数硬配对整体后移
    // 错位,用户"修正"的译文写回到另一个 cue。
    // 双语模式走下面的分支单独处理(SRT/VTT 拼接时空译文同样会断掉 cue)。
    // ⚠ 唯一例外:removeChars 有意清空的槽位(整行 ♪ 被删光)绝不回退原文 ——
    // 回退就是把用户要求删除的字符还回去(字幕工具报过的"移除字符不生效")。
    if (!isBilingual && (isSoftFilledHalf(i, softFilled) || (translatedLines[i].trim() === "" && !isEmptiedSlot(i, emptied)))) {
      outputLines[index] = lines[index];
      return;
    }
    if (fileType === "ass") {
      const originalLine = lines[index];
      // verbatim 行(绘图模式 {\p1} 坐标等不可翻译行):双语装配会把坐标
      // 串复制两份,第二份在 {\p0} 后被 libass 当字面文本渲染上屏 ——
      // 原样单次输出,无双语配对(本就没有可翻译内容)。
      if (tagMaps[i]?.verbatim !== undefined) {
        outputLines[index] = originalLine;
        return;
      }
      const prefix = originalLine.substring(0, originalLine.split(",", assContentStartIndex).join(",").length + 1);
      if (isBilingual) {
        const translatedLine = translatedLines[i];
        // 空译文回退原文(判据见 orElseSource,此处回退目标是整条 Dialogue 而非
        // 译文半区,故就地早退):拼上去会多出一个尾随 \\N 硬换行,libass 渲染出
        // 一行空白并把文字挤位。
        if (translatedLine.trim() === "") {
          outputLines[index] = originalLine;
          return;
        }
        // restoreAssAfterTranslation 给 translatedLine 重新补了行首覆盖标签(如 {\an8})。
        // 双语拼接时,leading tags 应该只在 \N 前的那一半出现一次——后半部分剥离避免标签重叠。
        const stripLeadingAssTags = (s: string) => s.replace(/^(\{[^}]*\})+/, "");
        const originalContent = originalLine.split(",").slice(assContentStartIndex).join(",").trim();
        // 软填(未译出)→ 原样输出这一条,别拼成 `原文\N原文`(判据见 isSoftFilledHalf)。
        if (isSoftFilledHalf(i, softFilled)) {
          outputLines[index] = originalLine;
          return;
        }
        outputLines[index] = isOriginalFirst
          ? `${originalLine}\\N${stripLeadingAssTags(translatedLine)}`
          : `${prefix}${translatedLine}\\N${stripLeadingAssTags(originalContent)}`;
      } else {
        outputLines[index] = `${prefix}${translatedLines[i]}`;
      }
    } else if (fileType === "lrc") {
      const originalLine = lines[index];
      // 提取原始行中的所有时间标记
      const timeMatches = originalLine.match(LRC_TIME_REGEX_GLOBAL) || [];
      const timePrefix = timeMatches.join("");

      if (isBilingual) {
        const translatedLine = translatedLines[i];
        const originalContent = originalLine.replace(LRC_TIME_REGEX_GLOBAL, "").trim();
        // 空译文回退原文(判据见 orElseSource,此处回退目标带时间戳前缀,故就地
        // 早退):拼上去会留下一个孤零零的 " / " 和空的一半。
        if (translatedLine.trim() === "") {
          outputLines[index] = `${timePrefix} ${originalContent}`;
          return;
        }
        // 软填(未译出)→ 只出一次,别写成 `原文 / 原文`(判据见 isSoftFilledHalf)。
        if (isSoftFilledHalf(i, softFilled)) {
          outputLines[index] = `${timePrefix} ${originalContent}`;
          return;
        }
        // LRC 是行内 / 分隔(非真上下),"原文在上"映射为"原文在前"(同 SRT/VTT 多行 cue 视觉一致)
        outputLines[index] = isOriginalFirst
          ? `${timePrefix} ${originalContent} / ${translatedLine}`
          : `${timePrefix} ${translatedLine} / ${originalContent}`;
      } else {
        outputLines[index] = `${timePrefix} ${translatedLines[i]}`;
      }
    } else {
      // SRT/VTT 双语:isOriginalFirst=true 时原文在上,反之译文在上
      if (isBilingual) {
        const orig = lines[index];
        const trans = translatedLines[i];
        // 译文为空时【只输出原文】,绝不能拼一个空半行:`${trans}\n${orig}` 在
        // 译文为空时会在时间轴后紧跟一个空行,而空行是 SRT/VTT 的 cue 分隔符
        // —— 所有解析器都会就此结束这条 cue,于是它渲染成空白,原文变成一个
        // 孤立块,其后整份文件错位。上面那句"双语模式原文仍在,不受影响"只对
        // ASS 成立(ASS 一行一 Dialogue,没有空行分隔语义)。
        // 空译文、以及软填槽位都只输出原文那一条 —— 判据见 isSoftFilledHalf,
        // 与其余五个装配点同一条规则:同一轮翻译不该因为源是 .srt 还是 .ass
        // 而产生不同行为。
        outputLines[index] = trans.trim() === "" || isSoftFilledHalf(i, softFilled) ? orig : isOriginalFirst ? `${orig}\n${trans}` : `${trans}\n${orig}`;
      } else {
        // 有意清空(removeChars 删光,如整行 ♪):不能回退原文,也不能写真空串 —
        // 多行 cue 里的内部空物理行会被 SRT/VTT/SBV 解析器当成 cue 结束,其后同
        // cue 的译文变成孤立块、整份错位。填空格:视觉不可见,结构不断 cue。
        outputLines[index] = isEmptiedSlot(i, emptied) && translatedLines[i].trim() === "" ? " " : translatedLines[i];
      }
    }
  });

  // 同一个 cue 的原文和译文各自成组，避免多行字幕逐行交错。
  if (isBilingual && (fileType === "srt" || fileType === "vtt" || fileType === "sbv")) {
    const cueGroups = groupCues(lines, contentIndices, translatedLines, softFilled, emptied, fileType === "sbv" ? SBV_TIME_REGEX : undefined);
    cueGroups.forEach((group, timeIndex) => {
      // cue 内非首行从输出中移除:内容并进首行的双语体。
      for (const idx of group.indices.slice(1)) outputLines[idx] = null;
      // 空译文回退原文以保持行对齐。removeChars 主动清空的行用空格占位，整组清空时只出原文。
      const allOrig = group.origs.join("\n");
      const allTrans = fillEmptyTranslations(group.trans, group.origs, group.emptiedFlags).join("\n");
      const edit = reviewed?.get(timeIndex);
      outputLines[group.firstIndex] = joinBilingualHalves(allOrig, edit ?? allTrans, isOriginalFirst, "\n", edit === undefined ? group.originalOnly : !edit.trim());
    });
  }

  return outputLines.filter((line): line is string => line !== null).join("\n");
};
