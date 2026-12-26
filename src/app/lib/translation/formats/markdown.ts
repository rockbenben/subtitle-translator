import { splitTextIntoLines, splitBySpaces } from "@/app/utils/textUtils";
import { mapSkippingSoftFilled } from "../softFill";

/**
 * Markdown 翻译选项配置
 */
export interface MarkdownOptions {
  /** 是否翻译 YAML frontmatter */
  translateFrontmatter: boolean;
  /** 是否翻译多行代码块 */
  translateMultilineCode: boolean;
  /** 是否翻译 LaTeX 公式 */
  translateLatex: boolean;
  /** 是否翻译链接文本 */
  translateLinkText: boolean;
}

/**
 * Markdown 翻译的默认值 —— 网页端(MDTranslator 的 useLocalStorage 初值)与
 * CLI(cliFormat 的 markdown handler,flag 只做显式覆盖)共用的单一来源。
 * contextAware 默认关:Markdown 结构化保护(占位符)与上下文批处理互斥,
 * 开上下文即隐含 raw,不该是默认。
 */
export const MARKDOWN_DEFAULTS: { contextAware: boolean; options: MarkdownOptions } = {
  contextAware: false,
  options: {
    translateFrontmatter: false,
    translateMultilineCode: false,
    translateLatex: false,
    translateLinkText: true,
  },
};

/**
 * 占位符类型模式（单一来源，修改此处即可更新所有正则）
 */
const placeholderPattern =
  "FRONTMATTER_\\d+|MULTILINE_CODE_\\d+|LATEX_BLOCK_\\d+|CODE_\\d+|LATEX_INLINE_\\d+|LINK_PRE_\\d+|LINK_SUF_\\d+|LINK_\\d+|HEADING_\\d+|LIST_\\d+|BLOCKQUOTE_\\d+|HTML_\\d+";

/**
 * 预编译的正则表达式（基于 placeholderPattern 创建，模块加载时初始化一次）
 */
/** 分割文本与占位符（保留分隔符） */
const PLACEHOLDER_SPLIT_REGEX = new RegExp(`(<<<(?:${placeholderPattern})>>>)`);
/** 完全匹配占位符 */
const PLACEHOLDER_TEST_REGEX = new RegExp(`^<<<(?:${placeholderPattern})>>>$`);
/** 全局替换占位符 */
export const PLACEHOLDER_REPLACE_REGEX = new RegExp(`<<<(?:${placeholderPattern})>>>`, "g");
/**
 * 跨占位符配对守卫:HTML 注释 / LaTeX 块的内容类逐字符回火,禁止跨越先行
 * pass 产出的占位符 token(围栏占位符行【不含】反引号也不含空行,裸内容类
 * 会让两个散落定界符跨占位符配对,中间散文整段被吞)。按【精确占位符形态】
 * 回火而非裸 "<<<":字面 <<<(shell here-string、heredoc 示例)中止匹配会
 * 让注释失保护、尾部还被开标签 pass 熔成 "<<<<<HTML_n>>>" 形态的假 token。
 */
const NOT_PLACEHOLDER_LOOKAHEAD = `(?!<<<(?:${placeholderPattern})>>>)`;

/**
 * HTML 注释保护:线性扫描(语义与旧正则
 * `<!--(?:NOT_PLACEHOLDER[^`])*?-->` 完全一致)。旧正则对【未闭合】的
 * `<!--` 是二次方:每个开标记的惰性中段都要扫到文档末尾才放弃 —— 16k 行
 * 无闭合注释的文件(grep 输出、注释模板清单)让主线程冻死 4 秒+,每翻倍
 * ×4(围栏 pass 同病已改行扫描,这里同方)。
 * 配对规则:最近的 `-->`;中段含反引号或占位符 token 则该开标记永远配不上
 * (更远的闭标记必然包含同一坏字符),按字面保留。三个游标(闭标记/反引号/
 * 占位符)单调前移,整体 O(n)。
 */
const protectHtmlComments = (text: string, store: (span: string) => string): string => {
  if (!text.includes("<!--")) return text;
  const phRe = new RegExp(`<<<(?:${placeholderPattern})>>>`, "g");
  let out = "";
  let emitFrom = 0;
  let searchFrom = 0;
  let close = -2; // 缓存的最近 "-->" 下标(-2 = 未计算)
  let tick = -2; // 缓存的最近 "`" 下标
  let ph = -2; // 缓存的最近占位符 token 起点
  for (;;) {
    const open = text.indexOf("<!--", searchFrom);
    if (open === -1) break;
    const mid = open + 4;
    if (close !== -1 && close < mid) close = text.indexOf("-->", mid);
    if (close === -1) break;
    if (tick !== -1 && tick < mid) tick = text.indexOf("`", mid);
    if (ph !== -1 && ph < mid) {
      phRe.lastIndex = mid;
      const m = phRe.exec(text);
      ph = m ? m.index : -1;
    }
    const valid = (tick === -1 || tick >= close) && (ph === -1 || ph >= close);
    if (valid) {
      out += text.slice(emitFrom, open) + store(text.slice(open, close + 3));
      emitFrom = close + 3;
      searchFrom = close + 3;
    } else {
      searchFrom = mid;
    }
  }
  return out + text.slice(emitFrom);
};
// 第四道守卫 (?!\n[ \t]*#{1,6}[ \t]):内容不跨 ATX 标题行 —— 真公式不会包含
// markdown 标题,而无空行的 CJK 散文(粘贴文本常见)里两个孤立 $$ 会连同
// 中间的标题/正文整段冻成假公式,段落守卫(依赖空行)帮不上。
const LATEX_BLOCK_RE = new RegExp(`\\$\\$(?:(?!\\n[ \\t]*\\n)(?!\\n[ \\t]*#{1,6}[ \\t])${NOT_PLACEHOLDER_LOOKAHEAD}[^\`])*?\\$\\$`, "g");

// HTML 自闭合/开始标签。未引号属性段同样按占位符回火(注释/LaTeX 同款):
// 裸 [^>"'] 会吃进先行 pass 产出的 <<<CODE_n / <<<LATEX_INLINE_n 字符,标签的
// 收尾 > 恰好熔断占位符 token 的第一个 >("T<U requires `compare()`" 的行内
// 代码占位符被吞进 HTML 占位符,行里残留孤立 ">>",译模型不逐字回传时还原出
// 字面 <<<CODE_n> 垃圾且代码内容丢失)。引号分支不需要回火 —— 引号内的完整
// token 是合法嵌套,restorePlaceholders 的定点迭代会逐层展开。
const HTML_SELF_CLOSING_RE = new RegExp(`<([a-zA-Z][a-zA-Z0-9-]*)(?:\\s+[a-zA-Z_:@#{](?:${NOT_PLACEHOLDER_LOOKAHEAD}[^>"']|"[^"]*"|'[^']*')*?|\\s*)\\/>`, "g");
const HTML_OPEN_TAG_RE = new RegExp(`<([a-zA-Z][a-zA-Z0-9-]*)(?:\\s+[a-zA-Z_:@#](?:${NOT_PLACEHOLDER_LOOKAHEAD}[^>"']|"[^"]*"|'[^']*')*|\\s*\\/|\\s+)?>`, "g");

/**
 * 解析 Markdown 文本，将特殊元素替换为占位符以保护其不被翻译
 *
 * 处理的元素包括：
 * - Frontmatter (YAML)
 * - 多行代码块 (```)
 * - 内联代码 (`)
 * - LaTeX 公式 ($ 和 $$)
 * - 链接和图片
 * - 标题 (#)
 * - 列表 (- * 1.)
 * - 引用 (>)
 *
 * @param lines - 源文本的行数组
 * @param mdOptions - Markdown 翻译选项
 * @returns 包含处理后的行和各类占位符映射的对象
 */
/**
 * 行内代码配对:手写线性扫描。CommonMark 规则是「N 个反引号开启、恰好 N 个
 * 反引号关闭」—— 用嵌套量词正则((?:[^`]+|(?!\1)`+)+?)表达会在【未配对】
 * 反引号上指数回溯:一个漏写的闭合反引号就把标签页冻死(对抗审查实测
 * 28 字符尾文 ~1.8s,每 +2 字符 ×4)。线性扫描 O(n),未配对 run 按字面保留。
 */
const protectInlineCode = (line: string, store: (span: string) => string): string => {
  if (!line.includes("`")) return line;
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      const next = line.indexOf("`", i);
      if (next === -1) return out + line.slice(i);
      out += line.slice(i, next);
      i = next;
      continue;
    }
    // 反引号 run:量长度 n
    let n = 0;
    while (i + n < line.length && line[i + n] === "`") n++;
    // 向后找下一个【恰好 n 长】的 run 作为闭合
    let j = i + n;
    let closeStart = -1;
    while (j < line.length) {
      if (line[j] !== "`") {
        j++;
        continue;
      }
      let m = 0;
      while (j + m < line.length && line[j + m] === "`") m++;
      if (m === n) {
        closeStart = j;
        break;
      }
      j += m;
    }
    if (closeStart === -1) {
      out += line.slice(i, i + n); // 未配对:字面保留
      i += n;
    } else {
      out += store(line.slice(i, closeStart + n));
      i = closeStart + n;
    }
  }
  return out;
};

type BlockContainer = "quote" | number; // List continuation indentation in columns.

// Match only the containers already open. A new list item or the end of a
// quote terminates an unclosed fence in the previous container.
function continueContainers(line: string, containers: BlockContainer[]) {
  let offset = 0;
  let depth = 0;
  for (const container of containers) {
    if (container === "quote") {
      const mark = /^ {0,3}> ?/.exec(line.slice(offset));
      if (!mark) break;
      offset += mark[0].length;
    } else {
      if (!line.startsWith(" ".repeat(container), offset)) break;
      offset += container;
    }
    depth++;
  }
  return { offset, depth };
}

function protectCodeBlocks(text: string, protect: (source: string) => string): string {
  const lines = text.split("\n");
  // Tabs advance to four-column stops. Only the recognition copy is expanded.
  const expanded = lines.map(line => {
    let extra = 0;
    return line.replace(/\t/g, (_, index: number) => {
      const width = 4 - (index + extra) % 4;
      extra += width - 1;
      return " ".repeat(width);
    });
  });
  const output: string[] = [];
  let containers: BlockContainer[] = [];
  let inParagraph = false;
  for (let i = 0; i < lines.length; i++) {
    const line = expanded[i];
    if (/^ *$/.test(line)) {
      inParagraph = false;
      output.push(lines[i]);
      continue;
    }
    const { offset, depth } = continueContainers(line, containers);
    if (depth < containers.length) inParagraph = false;
    containers = containers.slice(0, depth);
    let body = line.slice(offset);
    // Four columns of indentation after the container introduce code, so a
    // marker inside that code must never open another container.
    for (;;) {
      const quote = /^ {0,3}> ?/.exec(body);
      const item = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?: {1,4}(?=\S)| |$)/.exec(body);
      const marker = quote ?? item;
      if (!marker) break;
      containers.push(quote ? "quote" : marker[0].length);
      body = body.slice(marker[0].length);
      inParagraph = false;
    }
    if (!inParagraph && body.startsWith("    ")) {
      output.push(protect(lines[i]));
      continue;
    }
    const fence = /^ {0,3}(`{3,})(?!`)[^`]*$|^ {0,3}(~{3,})/.exec(body);
    if (!fence) {
      inParagraph = !!body.trim() && !/^ {0,3}(?:#{1,6}(?: |$)|(?:[-*_] *){3,}$|=+ *$)/.test(body);
      output.push(lines[i]);
      continue;
    }
    const marker = fence[1] ?? fence[2];
    const close = new RegExp("^ {0,3}" + marker[0] + "{" + marker.length + ",} *$");
    let end = i + 1;
    for (; end < lines.length; end++) {
      const next = expanded[end];
      const continued = continueContainers(next, containers);
      if (continued.depth < containers.length) {
        if (/^ *$/.test(next) && containers.slice(continued.depth).every(c => c !== "quote")) continue;
        break;
      }
      if (close.test(next.slice(continued.offset))) {
        end++;
        break;
      }
    }
    output.push(protect(lines.slice(i, end).join("\n")));
    i = end - 1;
    inParagraph = false;
  }
  return output.join("\n");
}

// Match balanced link delimiters once per line. This also keeps an earlier
// standalone [word] from being consumed as part of a later inline link.
function protectLinks(
  line: string, images: boolean, referenceIds: Set<string>,
  replace: (prefix: string, label: string, suffix: string, implicitId: boolean) => string,
): string {
  const brackets: number[] = [];
  const parentheses: number[] = [];
  const end = new Map<number, number>();
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === "\\") { i++; continue; }
    if (char === "[") brackets.push(i);
    if (char === "(") parentheses.push(i);
    if (char === "]" && brackets.length) end.set(brackets.pop()!, i);
    if (char === ")" && parentheses.length) end.set(parentheses.pop()!, i);
  }
  let start = 0;
  const parts: string[] = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") { i++; continue; }
    const image = line.startsWith("![", i);
    if (images !== image || (!image && line[i] !== "[")) continue;
    const open = image ? i + 1 : i;
    const close = end.get(open);
    if (close === undefined) continue;
    const tail = close + 1;
    let last = close;
    let implicit = false;
    if (line[tail] === "(" && end.has(tail)) {
      last = end.get(tail)!;
    } else {
      const idEnd = line[tail] === "[" ? end.get(tail) : undefined;
      if (!referenceIds.size) continue;
      implicit = idEnd === undefined || idEnd === tail + 1;
      const idStart = implicit ? open + 1 : tail + 1;
      const idStop = implicit ? close : idEnd!;
      // CommonMark caps reference labels at 999 characters.
      if (idStop - idStart > 999 || !referenceIds.has(normalizeReferenceId(line.slice(idStart, idStop)))) continue;
      last = idEnd ?? close;
    }
    const label = line.slice(open + 1, close);
    parts.push(line.slice(start, i), replace(image ? "![" : "[", label, line.slice(close, last + 1), implicit));
    i = last;
    start = last + 1;
  }
  return parts.length ? parts.join("") + line.slice(start) : line;
}

const normalizeReferenceId = (id: string) => id.trim().replace(/\s+/g, " ").toLowerCase();

export const filterMarkdownLines = (lines: string[], mdOptions: MarkdownOptions) => {
  const contentLines: string[] = [];
  const contentIndices: number[] = [];

  const frontmatterPlaceholders: { [key: string]: string } = {};
  const codePlaceholders: { [key: string]: string } = {};
  const linkPlaceholders: { [key: string]: string } = {};
  const headingPlaceholders: { [key: string]: string } = {};
  const listPlaceholders: { [key: string]: string } = {};
  const blockquotePlaceholders: { [key: string]: string } = {};
  const latexBlockPlaceholders: { [key: string]: string } = {};
  const latexInlinePlaceholders: { [key: string]: string } = {};
  const htmlPlaceholders: { [key: string]: string } = {};

  // 计数器从源文里已有的字面占位符形态文本之后起算:粘贴过"复制占位符
  // 文本"的输出、讲解本管线的文档里会出现字面 <<<CODE_100>>> —— 若新分配
  // 的占位符与之同名,还原时 all.get 命中真实映射,把用户的字面 token 静默
  // 替换成无关内容(数据损坏)。避让后字面 token 不进映射,restorePlaceholders
  // 的 `?? match` 兜底让它原样留在输出里。
  // 序号限 1-9 位:更长的数字(如字面 <<<CODE_99999999999999999999>>>)解析
  // 成浮点会让模板字符串产出 "1e+21" 形态的不合规占位符、且自增失效全员同名;
  // 而计数器从 100 起每文档至多加几千,永远到不了 10^9 —— 超长序号不避让也
  // 不可能碰撞,直接忽略。
  let counterSeed = 100;
  for (const m of lines.join("\n").matchAll(/<<<[A-Z_]+_(\d{1,9})>>>/g)) {
    counterSeed = Math.max(counterSeed, Number(m[1]) + 1);
  }

  // 序号按【家族】共享:CODE 与 MULTILINE_CODE、LINK 与 LINK_PRE/LINK_SUF 各用同一个序号池。
  const counters = { frontmatter: counterSeed, code: counterSeed, link: counterSeed, heading: counterSeed, list: counterSeed, blockquote: counterSeed, latexBlock: counterSeed, latexInline: counterSeed, html: counterSeed };
  // 分配一个占位符并登记它替换掉的原文,返回占位符(曾经在 14 处各手写四行)。
  const store = (map: Record<string, string>, kind: string, family: keyof typeof counters, value: string): string => {
    const placeholder = `<<<${kind}_${counters[family]++}>>>`;
    map[placeholder] = value;
    return placeholder;
  };

  // 合并所有行，处理多行 frontmatter 和代码块
  let fullText = lines.join("\n");

  if (!mdOptions.translateFrontmatter) {
    // 前置区域：使用明显的 <<<FRONTMATTER_x>>> 占位符
    fullText = fullText.replace(/^---\n([\s\S]*?)\n---/, (match, body: string) => {
      // 文档以 "---" 主题分隔线(HR)开头时不是 frontmatter:盲吞会把首个
      // "---" 到下一个 "---" 之间的正文整段静默不译。仅当块内首个非空行
      // 长得像 YAML(key: 形式)才按 frontmatter 处理。
      const firstLine = (body.split("\n").find((l) => l.trim() !== "") ?? "").trim();
      // YAML 注释行(#…)开头的 frontmatter 也合法 —— 只认 key: 会把整块
      // frontmatter 误判成正文送翻译(YAML 键被翻译、# 注释被改写)。
      if (!/^["'\w-]+\s*:|^#/.test(firstLine)) return match;
      return store(frontmatterPlaceholders, "FRONTMATTER", "frontmatter", match);
    });
  }

  if (!mdOptions.translateMultilineCode) {
    fullText = protectCodeBlocks(fullText, block => store(codePlaceholders, "MULTILINE_CODE", "code", block));
  }

  // HTML 注释:必须在整文阶段处理 —— <!-- --> 常跨多行([\s\S] 写对了但旧代码
  // 按行应用,跨行注释永远匹配不上,注释正文被翻译并污染输出)。
  // 【先于 LaTeX 块】:注释是更外层的文档区域 —— 反过来跑时,注释内的
  // "$$"(<!-- TODO: fix $$ rendering -->)会与后文散文里的 $$ 配对,注释
  // 正文被送翻、可见散文被冻结。
  // [^`] 而非 [\s\S]:本扫描跑在行内代码保护之前,反引号包裹的 `<!--` 代码
  // span 曾开出幻影注释吞掉后续正文(含反引号的真实注释罕见,按字面保留)。
  // 占位符回火(NOT_PLACEHOLDER_LOOKAHEAD,定义见顶部):围栏等先行 pass 的
  // 占位符行【不含】反引号/空行,裸 [^`] 会让 "<!--" + 围栏占位符 + "-->"
  // 跨占位符配对,中间散文整段被吞 —— 输出与源文逐字节相同却报成功
  // (LaTeX 块同款守卫,见下)。
  fullText = protectHtmlComments(fullText, (match) => {
    return store(htmlPlaceholders, "HTML", "html", match);
  });

  // latex 公式块。三道 guard,皆因真实公式不会包含这些:
  // 1. 内容不跨【空白行】(?!\n[ \t]*\n) —— 不是只挡字面 \n\n,编辑器留的
  //    行尾空格曾绕过段落边界检查,两个孤立 $$ 重新冻结跨段散文;
  // 2. 内容不含反引号 —— 本扫描跑在行内代码保护之前,文档里两个 `$$`
  //    代码 span 之间的散文曾被冻成假公式;
  // 3. 内容不跨占位符(NOT_PLACEHOLDER_LOOKAHEAD)—— 围栏占位符行无反引号
  //    也无空行,讲解 math 语法的文档("Wrap display math in $$" + 围栏示例
  //    + "A closing $$")曾跨围栏配对,两段散文连同围栏被吞进假公式。
  if (!mdOptions.translateLatex) {
    fullText = fullText.replace(LATEX_BLOCK_RE, (match) => {
      return store(latexBlockPlaceholders, "LATEX_BLOCK", "latexBlock", match);
    });
  }

  // 按行处理
  const processedLines = splitTextIntoLines(fullText);

  const referenceIds = new Set<string>();
  const definitionLines = new Set<number>();
  const definition = /^ {0,3}\[((?:\\.|[^\[\]\\])+)\]:[ \t]*(.*)$/;
  const destination = /^(?:<[^<>\n]*>|[^\s<>]+)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/;
  const title = /^[ \t]*(?:"[^"]*"|'[^']*'|\([^)]*\))[ \t]*$/;
  for (let i = 0; i < processedLines.length; i++) {
    const match = definition.exec(processedLines[i]);
    if (!match || match[1].length > 999 || match[1].startsWith("^")) continue;
    const end = match[2] ? i : i + 1;
    const target = match[2] || processedLines[end]?.trimStart();
    if (!target || !destination.test(target)) continue;
    referenceIds.add(normalizeReferenceId(match[1]));
    definitionLines.add(i);
    definitionLines.add(end);
    if (title.test(processedLines[end + 1] ?? "")) definitionLines.add(end + 1);
    i = end;
  }
  const implicitLinks: Record<string, { label: string; original: string }> = {};
  processedLines.forEach((line, index) => {
    if (definitionLines.has(index)) {
      contentLines.push(store(linkPlaceholders, "LINK", "link", line));
      contentIndices.push(index);
      return;
    }
    let modifiedLine = line;

    // 内联代码(线性扫描,见 protectInlineCode 注释 —— 不能用嵌套量词正则)
    modifiedLine = protectInlineCode(modifiedLine, (span) => {
      return store(codePlaceholders, "CODE", "code", span);
    });

    // 处理内联 LaTeX 公式，但避免识别货币符号
    if (!mdOptions.translateLatex) {
      // pandoc 行内公式完整规则:开 $ 后紧跟非空白、闭 $ 前紧跟非空白、且
      // 【闭 $ 后不能紧跟数字】—— 没有最后一条,"价格$100,优惠$50" 会把
      // 两个价格之间的 CJK 文本冻结成假公式(CJK 无空格,trailing-space
      // 检查帮不上)。(?<!\\) 排除反斜杠转义的字面 \$。
      modifiedLine = modifiedLine.replace(/(?<!\\)\$([^\s$][^$]*?)\$(?!\d)/g, (match, content: string) => {
        if (/\s$/.test(content)) return match; // 闭 $ 前是空白 → 非公式
        // 简单的启发式检测：如果只包含数字、逗号和小数点，可能是货币
        if (/^[\s\d,.]+$/.test(content) && !content.includes("\\")) {
          return match; // 保持货币符号不变
        }
        return store(latexInlinePlaceholders, "LATEX_INLINE", "latexInline", match);
      });
    }

    // HTML 标签(开始/结束/自闭合;跨行注释已在整文阶段处理)
    // 匹配自闭合标签 <tag ... /> 或 <tag/>。属性段与开始标签同款双守卫:
    //   1. 必须以合法属性名字符开头 —— 裸 \s*[^>]* 会把 "i<n 时…<item/>" 的
    //      中间散文整段吞进占位符(开始标签 pass 修过的同一 bug,这条跑在它
    //      之前,不守卫等于白修);
    //   2. 引号内的 > 不终结属性段(CommonMark 明文允许)—— 否则标签在引号
    //      中间截断,残尾被当散文送翻,还原后属性被写坏。
    // \{ 在属性起始集里:JSX/MDX 的展开属性 <Component {...props}/> 在守卫
    // 加固前是受保护的,不放行会把它当散文送翻。
    modifiedLine = modifiedLine.replace(HTML_SELF_CLOSING_RE, (match) => {
      return store(htmlPlaceholders, "HTML", "html", match);
    });
    // 匹配结束标签 </tag>
    modifiedLine = modifiedLine.replace(/<\/([a-zA-Z][a-zA-Z0-9-]*)>/g, (match) => {
      return store(htmlPlaceholders, "HTML", "html", match);
    });
    // 匹配开始标签 <tag ...> 或 <tag>。属性段必须以合法属性名字符
    // ([a-zA-Z_:],外加 @/# 容纳 Vue 的 @click / #slot 速记)或自闭合 /
    // 开头(CommonMark 原始 HTML 规则)—— 裸 [^>]* 会把 "如果 a<b 且 c>d"
    // 的比较句吞成假标签,"且 c" 整段冻结不译(渲染器把它当字面文本显示,
    // 是可见散文)。第三分支 \s+ 兜住「标签名后只有空白」的 <div >。
    // 属性尾用引号感知的交替而非裸 [^>]*:title="a>b" 的引号内 > 曾把标签
    // 截断在引号中间,残尾 b"> 被当散文送翻 —— 译模型不逐字回传时还原出
    // 损坏的属性(CommonMark 明文允许引号值内出现 >)。未闭合引号按规范
    // 不是标签,整段保持可译散文。
    modifiedLine = modifiedLine.replace(HTML_OPEN_TAG_RE, (match) => {
      return store(htmlPlaceholders, "HTML", "html", match);
    });

    const protect = (prefix: string, label: string, suffix: string, implicit: boolean) => {
      const original = prefix + label + suffix;
      if (!label.trim() || (prefix === "[" && !mdOptions.translateLinkText)) {
        return store(linkPlaceholders, "LINK", "link", original);
      }
      const id = counters.link++;
      const pre = `<<<LINK_PRE_${id}>>>`;
      const post = `<<<LINK_SUF_${id}>>>`;
      linkPlaceholders[pre] = prefix;
      linkPlaceholders[post] = implicit ? `][${label}]` : suffix;
      if (implicit) implicitLinks[pre] = { label, original };
      return pre + label + post;
    };
    // Protect images first so an image can itself be an inline link's label.
    if (modifiedLine.includes("![")) modifiedLine = protectLinks(modifiedLine, true, referenceIds, protect);
    if (modifiedLine.includes("[")) modifiedLine = protectLinks(modifiedLine, false, referenceIds, protect);

    // 标题（保留标题内容，仅将前缀替换成占位符）
    modifiedLine = modifiedLine.replace(/^(#{1,6}\s)(.*)/, (_, prefix, content) => {
      return `${store(headingPlaceholders, "HEADING", "heading", prefix)}${content}`;
    });

    // 列表
    modifiedLine = modifiedLine.replace(/^(\s*(?:[-*]|\d+\.)\s+)(.*)/, (_, prefix, content) => {
      return `${store(listPlaceholders, "LIST", "list", prefix)}${content}`;
    });

    // 引用
    modifiedLine = modifiedLine.replace(/^(>\s)(.*)/, (_, prefix, content) => {
      return `${store(blockquotePlaceholders, "BLOCKQUOTE", "blockquote", prefix)}${content}`;
    });

    // 加粗文本不需要保护：** 不会被翻译模型当作可翻译内容剥离，
    // 保护反而会切断句子，让模型失去上下文。保留为内联标记。

    contentLines.push(modifiedLine);
    contentIndices.push(index);
  });

  // 每个 contentLine 对应的 1-based【源文件物理行号】。contentIndices 是对
  // 占位符折叠后文档的行索引 —— frontmatter/多行代码块/跨行 HTML 注释/LaTeX
  // 块各折叠成一行,其后所有行的索引都小于真实源行号,直接 +1 会把失败面板
  // 指向错误位置。按折叠占位符内嵌的换行数累计还原:只有整文阶段的四类映射
  // 可能存多行原文(行内占位符原文无换行,贡献 0);源文里字面的占位符形态
  // 文本不在映射中(counterSeed 避让),查不到按 0 处理。
  const sourceLineNumbers: number[] = [];
  {
    const countNewlines = (token: string): number => {
      const original = frontmatterPlaceholders[token] ?? codePlaceholders[token] ?? htmlPlaceholders[token] ?? latexBlockPlaceholders[token];
      if (!original) return 0;
      let n = 0;
      for (let at = original.indexOf("\n"); at !== -1; at = original.indexOf("\n", at + 1)) n++;
      return n;
    };
    let srcLine = 1;
    for (const line of contentLines) {
      sourceLineNumbers.push(srcLine);
      srcLine += 1;
      for (const m of line.matchAll(/<<<[A-Z_]+_\d{1,9}>>>/g)) srcLine += countNewlines(m[0]);
    }
  }

  return {
    contentLines,
    contentIndices,
    implicitLinks,
    sourceLineNumbers,
    frontmatterPlaceholders,
    codePlaceholders,
    linkPlaceholders,
    headingPlaceholders,
    listPlaceholders,
    blockquotePlaceholders,
    latexBlockPlaceholders,
    latexInlinePlaceholders,
    htmlPlaceholders,
  };
};

/** filterMarkdownLines 返回值中所有 placeholder map 字段的子集 */
export type PlaceholderMaps = Pick<
  ReturnType<typeof filterMarkdownLines>,
  | "frontmatterPlaceholders"
  | "codePlaceholders"
  | "latexBlockPlaceholders"
  | "linkPlaceholders"
  | "headingPlaceholders"
  | "listPlaceholders"
  | "blockquotePlaceholders"
  | "latexInlinePlaceholders"
  | "htmlPlaceholders"
> & { implicitLinks?: Record<string, { label: string; original: string }> };

/**
 * 把翻译后文本中的占位符还原成原始内容。单次正则扫描 + Map.get 查表,
 * 复杂度 O(text.length)。函数形式的 String.replace callback 返回值是字面量,
 * 不会触发 `$&`/`$$` 解析,因此 LaTeX 块的 `$$` 也能安全还原。
 */
export const restorePlaceholders = (text: string, maps: PlaceholderMaps): string => {
  const all = new Map<string, string>([
    ...Object.entries(maps.frontmatterPlaceholders),
    ...Object.entries(maps.codePlaceholders),
    ...Object.entries(maps.latexBlockPlaceholders),
    ...Object.entries(maps.linkPlaceholders),
    ...Object.entries(maps.headingPlaceholders),
    ...Object.entries(maps.listPlaceholders),
    ...Object.entries(maps.blockquotePlaceholders),
    ...Object.entries(maps.latexInlinePlaceholders),
    ...Object.entries(maps.htmlPlaceholders),
  ]);
  // 迭代到不动点:占位符会嵌套 —— 行内代码先替换,HTML 标签/注释随后包住
  // 含占位符的文本,存储值里就带着内层占位符。单趟还原会把字面
  // <<<CODE_100>>> 留在最终输出里。passes 上限防御病态自引用。
  let out = maps.implicitLinks && Object.keys(maps.implicitLinks).length
    ? text.replace(/(<<<LINK_PRE_\d+>>>)((?:(?!<<<LINK_(?:PRE|SUF)_)[^\n])*)<<<LINK_SUF_\d+>>>/g,
      (match, pre: string, label: string) => {
        const ref = maps.implicitLinks?.[pre];
        return ref?.label === label ? ref.original : match;
      })
    : text;
  for (let pass = 0; pass < 10; pass++) {
    const next = out.replace(PLACEHOLDER_REPLACE_REGEX, (match) => all.get(match) ?? match);
    if (next === out) break;
    out = next;
  }
  return out;
};

/** 一行拆出的片段回填计划:占位符/空白原样返回,text 片段按 index 取译文。 */
export type MarkdownLineSegments = {
  mapping: ({ type: "placeholder" | "empty"; value: string } | { type: "text"; index: number; leading: string; trailing: string })[];
};

/**
 * 结构化模式的 removeChars:【逐片段】清理译文,软填片段原样保留。
 *
 * 在【合并之前】做,而不是清理合并后的行。合并后那个字符串里已经没法定位软填
 * 片段的边界(它的内容可能与同行别的片段重复),只能整行豁免 —— 于是一行里
 * 一个片段瞬时 5xx,同行其它【成功译出】的片段也跟着保留 removeChars 字符,
 * 用户明确要求删掉的东西留在产物里,且没有任何迹象表明这跟另一个片段的失败有关。
 *
 * 逐片段与整行清理【输出等价】(所以这不是行为变更,只是把豁免范围收窄到该
 * 豁免的那一个片段):合并后的行 = 占位符 + 首尾空白 + 译文片段,而占位符本就
 * 不清理、空白也永远不会被清理(splitBySpaces 决定了 removeChars 的 token 不含
 * 空白)。Markdown 语法(`## `、`- ` 等)在 trim 后属于 text 片段本身,照样清到。
 *
 * 走 mapSkippingSoftFilled(softFill.ts)而不是自己写跳过:那条「软填槽位不加工」
 * 的规则收在一处,五个消费者共用。
 */
export const applyRemoveCharsToSegments = (translatedTexts: string[], softFilled: Set<number>, removeChars: string): string[] =>
  mapSkippingSoftFilled(translatedTexts, softFilled, (text) => applyRemoveCharsToMarkdown(text, removeChars));

/**
 * 结构化模式第一步:把每个内容行按占位符切开,只把【普通文本片段】收进待翻译
 * 列表。占位符(代码/链接/LaTeX/HTML …)与纯空白片段不进 wire —— 送去翻译会
 * 被模型改写或吞掉,还原时就对不上了。不拆加粗等行内格式:对语义伤害更大。
 *
 * textLineNumbers 与 textsToTranslate 平行:同一行拆出的多个片段共享源行号,
 * 失败面板据此指向真实物理行(片段序数与行号无关 —— 一行可拆多段,折叠占位符
 * 一行又可顶多行)。
 *
 * 组件与 CLI 共用,避免两处各写一份切分/回填(错位只会在其中一处显形)。
 */
export const splitMarkdownSegments = (contentLines: string[], sourceLineNumbers: number[]): { textsToTranslate: string[]; textLineNumbers: number[]; lineSegments: MarkdownLineSegments[] } => {
  const textsToTranslate: string[] = [];
  const textLineNumbers: number[] = [];
  const lineSegments: MarkdownLineSegments[] = [];

  contentLines.forEach((line, lineIdx) => {
    const segments = line.split(PLACEHOLDER_SPLIT_REGEX);
    const mapping: MarkdownLineSegments["mapping"] = [];
    for (const segment of segments) {
      if (PLACEHOLDER_TEST_REGEX.test(segment)) {
        mapping.push({ type: "placeholder", value: segment });
      } else {
        const leadingSpace = segment.match(/^\s*/)?.[0] || "";
        const trailingSpace = segment.match(/\s*$/)?.[0] || "";
        const trimmedSegment = segment.trim();
        if (!trimmedSegment) {
          mapping.push({ type: "empty", value: segment });
        } else {
          mapping.push({ type: "text", index: textsToTranslate.length, leading: leadingSpace, trailing: trailingSpace });
          textLineNumbers.push(sourceLineNumbers[lineIdx]);
          textsToTranslate.push(trimmedSegment);
        }
      }
    }
    // 只留 mapping:原实现同时存了 segments,但回填只读 mapping,从未被使用。
    lineSegments.push({ mapping });
  });

  return { textsToTranslate, textLineNumbers, lineSegments };
};

/** 结构化模式第三步:按切分计划回填译文,原样保留占位符与首尾空白。 */
export const mergeMarkdownSegments = (lineSegments: MarkdownLineSegments[], translatedTexts: string[]): string[] =>
  lineSegments.map(({ mapping }) =>
    mapping
      .map((entry) => {
        if (entry.type === "text") return entry.leading + translatedTexts[entry.index] + entry.trailing;
        return entry.value;
      })
      .join(""),
  );

/**
 * removeChars 的 Markdown 版:跳过 <<<…>>> 占位符 token,只清理可见译文段。
 * 网页端(MDTranslator)与 CLI 共用同一份 —— 字符命中占位符会毁掉 token,
 * restorePlaceholders 匹配不上,受保护块整块丢失且字面 token 泄漏进输出。
 * 必须在 restorePlaceholders【之前】调用(还原后清理会损坏受保护正文)。
 */
export const applyRemoveCharsToMarkdown = (text: string, removeChars: string): string => {
  if (!removeChars.trim()) return text;
  const charsToRemove = splitBySpaces(removeChars);
  return text
    .split(PLACEHOLDER_SPLIT_REGEX)
    .map((seg) => {
      if (PLACEHOLDER_TEST_REGEX.test(seg)) return seg;
      let cleaned = seg;
      charsToRemove.forEach((char) => {
        cleaned = cleaned.replaceAll(char, "");
      });
      return cleaned;
    })
    .join("");
};

/** Clean translated slots before restoring protected Markdown, leaving failed slots intact. */
export function finishMarkdownSegments(
  parsed: PlaceholderMaps,
  segments: MarkdownLineSegments[],
  translations: string[],
  softFilled: Set<number>,
  removeChars: string,
): string {
  const cleaned = applyRemoveCharsToSegments(translations, softFilled, removeChars);
  return restorePlaceholders(mergeMarkdownSegments(segments, cleaned).join("\n"), parsed);
}
