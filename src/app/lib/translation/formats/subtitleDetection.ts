// 用于匹配 VTT/SRT 时间行（支持默认小时省略、多位数小时以及 1 到 3 位毫秒值）。
// 分隔符两侧按 WebVTT 规范允许「一个或多个空格/Tab」—— 单空格硬编码曾把
// Tab/双空格分隔的合法 VTT 整文件判为"无内容"。
export const VTT_SRT_TIME = /^(?:\d+:)?\d{2}:\d{2}[,.]\d{1,3}[ \t]+-->[ \t]+(?:\d+:)?\d{2}:\d{2}[,.]\d{1,3}(?=[ \t]|$)/;
// LRC 以累计分钟计时，识别、提取和校对写回共用标签语法。
export const LRC_TIME_TAG = /\[\d{1,3}:\d{2}(?:\.\d{1,3})?\]/;
export const LRC_TIME_REGEX = new RegExp("^" + LRC_TIME_TAG.source);
export const LRC_METADATA_REGEX = /^\[(ar|ti|al|au|by|offset|re|ve|length|id|la):/i;
// YouTube SBV 时间行:`0:00:01.000,0:00:03.500`(逗号分隔 start,end,无 --> 箭头)。
// 整行锚定 —— cue 文本里出现类似片段不会误判;ms 容忍 1-3 位(YouTube 固定输出 3 位)。
export const SBV_TIME_REGEX = /^\d+:\d{2}:\d{2}\.\d{1,3}[ \t]*,[ \t]*\d+:\d{2}:\d{2}\.\d{1,3}$/;
// 「纯秒」时间行:`0.00 --> 29.98`、`60.00 --> 89.98`、`90 --> 120`(部分语音转写/
// 剪辑工具导出的 SRT 变体,时间码是裸秒数而非 HH:MM:SS,mmm)。标准时间码含冒号,
// 此分支不会碰到;尾部允许 VTT 风格 cue settings。
export const BARE_SECONDS_TIME_REGEX = /^\d+(?:\.\d+)?[ \t]+-->[ \t]+\d+(?:\.\d+)?(?:[ \t].*)?$/;
// 一端或两端都可能省略毫秒。带小数的端点仍要求两位分钟。
const COLON_ENDPOINT = /(?:\d+:)?(?:\d{1,2}:\d{2}|\d{2}:\d{2}[,.]\d{1,3})/.source;
export const COLON_TIME_REGEX = new RegExp("^" + COLON_ENDPOINT + "[ \\t]+-->[ \\t]+" + COLON_ENDPOINT + "(?=[ \\t]|$)");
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

    // SSA v4 的首列为 Marked=0/1，粘贴对白时可能没有 [Script Info]。
    if (/^dialogue:\s*(?:marked\s*=\s*)?\d+,[^,]*,[^,]*,/i.test(trimmed)) {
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
    } else if (COLON_TIME_REGEX.test(trimmed)) {
      srtCount++;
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
