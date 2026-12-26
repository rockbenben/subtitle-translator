type FileTypeDefinition = {
  extensions: readonly string[];
  displayExtensions?: readonly string[];
};

const fileTypes = {
  text: {
    extensions: [".txt"],
  },
  markdown: {
    extensions: [".md", ".markdown", ".mdown", ".mkd", ".mkdn", ".mdwn"],
    displayExtensions: [".md", ".markdown"],
  },
  // Kept pure `.json` on purpose — strict JSON parsers (json-* tools, flare)
  // share this category and would choke on newline-delimited variants, which
  // live in `data` instead.
  json: {
    extensions: [".json"],
  },
  subtitle: {
    extensions: [".srt", ".ass", ".ssa", ".vtt", ".sbv", ".lrc"],
  },
  data: {
    extensions: [".csv", ".tsv", ".xml", ".jsonl", ".ndjson", ".jsonc", ".json5", ".rss", ".atom"],
    displayExtensions: [".csv", ".tsv", ".xml", ".jsonl"],
  },
  yaml: {
    extensions: [".yaml", ".yml"],
  },
  config: {
    extensions: [".ini", ".log", ".conf", ".cfg", ".toml", ".env", ".properties", ".editorconfig", ".hcl", ".tf"],
    displayExtensions: [".ini", ".conf", ".toml", ".env", ".log"],
  },
  web: {
    extensions: [".html", ".htm", ".css", ".scss", ".sass", ".less", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".vue", ".svelte", ".astro", ".svg", ".graphql", ".gql"],
    displayExtensions: [".html", ".css", ".js", ".ts", ".tsx"],
  },
  code: {
    extensions: [".py", ".java", ".sql", ".c", ".cpp", ".cc", ".cxx", ".h", ".hpp", ".hh", ".hxx", ".cs", ".go", ".rs", ".rb", ".php", ".sh", ".bash", ".zsh", ".ps1", ".psm1", ".psd1", ".bat", ".kt", ".kts", ".swift", ".lua", ".pl", ".pm", ".r", ".scala", ".dart", ".gradle", ".groovy", ".clj", ".ex", ".exs", ".heex", ".erl", ".hs", ".jl", ".vb", ".fs", ".m", ".mm", ".zig", ".nim", ".proto", ".prisma", ".sol", ".mts", ".cts", ".asm", ".s", ".diff", ".patch"],
    displayExtensions: [".py", ".java", ".go", ".rs", ".sql"],
  },
  markup: {
    extensions: [".rst", ".tex", ".adoc", ".asciidoc", ".org", ".mdx"],
    displayExtensions: [".rst", ".tex"],
  },
} as const satisfies Record<string, FileTypeDefinition>;

export type FileTypeCategory = keyof typeof fileTypes;

const fileTypePresets = {
  jsonText: ["text", "json"],
  markdownText: ["text", "markdown"],
  subtitle: ["subtitle"],
  flare: ["web", "json", "yaml", "text"],
  richText: ["text", "markdown", "json", "subtitle", "data", "yaml", "config", "web", "code", "markup"],
} as const satisfies Record<string, readonly FileTypeCategory[]>;

export type FileTypePreset = keyof typeof fileTypePresets;

type FileTypeLabelOptions = {
  maxVisible?: number;
  separator?: string;
};

const formatExtensions = (extensions: string[], { maxVisible, separator = ", " }: FileTypeLabelOptions = {}) =>
  !maxVisible || extensions.length <= maxVisible ? extensions.join(separator) : `${extensions.slice(0, maxVisible).join(separator)}...`;

const getFileTypeConfig = (...categories: FileTypeCategory[]) => {
  const extensions = Array.from(new Set(categories.flatMap((category) => fileTypes[category].extensions)));
  const displayExtensions = Array.from(
    new Set(
      categories.flatMap((category) => {
        const definition: FileTypeDefinition = fileTypes[category];
        return definition.displayExtensions ?? definition.extensions;
      }),
    ),
  );
  return {
    accept: extensions.join(","),
    label: formatExtensions(displayExtensions),
    fullLabel: formatExtensions(extensions),
    formatLabel: (options?: FileTypeLabelOptions) => formatExtensions(displayExtensions, options),
  };
};

export const getFileTypePresetConfig = (preset: FileTypePreset) => getFileTypeConfig(...fileTypePresets[preset]);

/** Check whether a File matches a comma-separated HTML `accept` string. */
export const isAcceptedFile = (file: Pick<File, "name" | "type">, accept?: string): boolean => {
  if (!accept?.trim()) return true;
  const name = file.name.toLowerCase();
  const mime = (file.type || "").toLowerCase();
  return accept.split(",").some((raw) => {
    const token = raw.trim().toLowerCase();
    if (!token) return false;
    if (token === "*" || token === "*/*") return true;
    if (token.startsWith(".")) return name.endsWith(token);
    if (token.endsWith("/*")) return mime.startsWith(token.slice(0, -1));
    return mime === token;
  });
};

/** Partition files into accepted and rejected arrays according to `accept`. */
export const partitionAcceptedFiles = <T extends Pick<File, "name" | "type">>(files: readonly T[], accept?: string): { accepted: T[]; rejected: T[] } => {
  const accepted: T[] = [];
  const rejected: T[] = [];
  for (const file of files) {
    if (isAcceptedFile(file, accept)) accepted.push(file);
    else rejected.push(file);
  }
  return { accepted, rejected };
};

/** Format up to 3 rejected file names for user warnings, appending `(+N)` when truncated. */
export const formatRejectedFileNames = (files: readonly Pick<File, "name">[]): string => {
  const names = files.slice(0, 3).map((f) => f.name);
  return files.length > 3 ? `${names.join(", ")} (+${files.length - 3})` : names.join(", ");
};
