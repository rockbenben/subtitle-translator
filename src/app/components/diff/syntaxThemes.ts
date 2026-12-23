// Token colors adapted from MicroLighter 2.2.0 (MIT, Dave Rupert).
// Keep the report backgrounds and adjust contrast for tinted change rows.
// Each pair is light/dark. Only syntax colors change, never the diff markers.
const tokens = ["cm", "kw", "st", "cn", "fn", "ty", "vr", "pr", "tg", "sl"] as const;
const themes = {
  "GitHub": "656d77/8b949e cf222e/ff7b72 0a3069/a5d6ff 0550ae/79c0ff 7f4edb/d2a8ff 7f4edb/d2a8ff 953800/ffa657 0550ae/79c0ff 116329/7ee787 7f4edb/d2a8ff",
  "Cobalt2": "006bbf/1c95ff ab5400/ff9d00 287a15/a5ff90 c51f5d/ff628c 966200/ffc600 b70068/ff68b8 193549/e1efff 007878/9effff 007878/9effff 287a15/3ad900",
  "Dracula": "5c6b9a/8692b9 c21872/ff79c6 7f6b00/f1fa8c 714cac/bd93f9 147c39/50fa7b 087884/8be9fd 282a36/f8f8f2 087884/8be9fd c21872/ff79c6 147c39/50fa7b",
  "Flexoki": "6c6b65/939391 5d740a/889b3b 217971/3aa99f 896701/d0a215 b34e14/dc7939 a02f6f/d574a6 205ea6/6199c8 205ea6/6199c8 205ea6/6199c8 217971/3aa99f",
  "Gruvbox": "766a5e/9e9183 9d0006/fb5d4a 746f0d/b8bb26 af3a03/fe8019 407755/fabd2f 8f3f71/d3869b 3c3836/ebdbb2 076678/83a598 9d0006/fb5d4a 407755/83a598",
  "Min": "6b6b6c/8d939a cd2e2e/f97583 1f7b35/ffab70 176dc1/f8f8f8 6f42c1/b392f0 6f42c1/b392f0 176dc1/79b8ff 176dc1/79b8ff 1f7b35/ffab70 6f42c1/b392f0",
  "Monokai": "706c5a/969385 c6004f/fa5691 7b6d00/e6db74 7040b0/ae81ff 587600/a6e22e 00777f/66d9ef 272822/f8f8f2 587600/a6e22e c6004f/fa5691 587600/a6e22e",
  "Night Owl": "676c78/879696 964abf/c792ea a55453/ecc48d aa0982/f78c6c 4069be/82aaff 0a787c/addb67 403f53/d6deeb 4069be/82aaff 0a787c/7fdbca 4069be/82aaff",
  "Solarized Light": "646d6d/85959a 647300/b8c927 207972/58c7bd c23278/e26aa5 1f71aa/5eb7e5 886700/d9b72f 5c7077/93a1a1 1f71aa/5eb7e5 1f71aa/5eb7e5 1f71aa/5eb7e5",
  "Tokyo Night": "6a6c73/8c92af 65359d/bb9af7 385f0d/9ece6a 965027/ff9e64 2959aa/7aa2f7 65359d/bb9af7 343b58/c0caf5 33635c/73daca 8c4351/f7768e 2959aa/7aa2f7",
  "Vesper": "6c6c6c/939393 606060/a0a0a0 007a61/99ffe4 9a5b24/ffc799 9a5b24/ffc799 9a5b24/ffc799 101010/ffffff 101010/ffffff 9a5b24/ffc799 9a5b24/ffc799",
  "VSCode Plus": "007f00/719e5e af00db/c586c0 a31515/ce9178 087b51/b5cea8 795e26/dcdcaa 23758d/4ec9b0 001080/9cdcfe 001080/9cdcfe 800000/569cd6 800000/d7ba7d",
};

export const syntaxThemeNames = ["Diff", ...Object.keys(themes)];

export function normalizeSyntaxTheme(value: unknown) {
  return typeof value === "string" && syntaxThemeNames.includes(value) ? value : "Diff";
}

function paletteVars(palette: string, mode?: "light" | "dark") {
  return Object.fromEntries(palette.split(" ").map((pair, index) => {
    const [light, dark] = pair.split("/");
    const color = mode === "light" ? `#${light}` : mode === "dark" ? `#${dark}` : `light-dark(#${light},#${dark})`;
    return [`--hl-${tokens[index]}`, color];
  }));
}

const palettes = new Map(Object.entries(themes).map(([name, palette]) => [name, paletteVars(palette)]));

export function syntaxThemeStyle(name: string) {
  return palettes.get(name);
}

export function syntaxThemePicker(escapedLabel: string, current?: string) {
  const options = syntaxThemeNames
    .map(name => `<option${name === current ? " selected" : ""}>${name}</option>`)
    .join("");
  return `<select class="syntax-theme" aria-label="${escapedLabel}" title="${escapedLabel}">${options}</select>`;
}

// Use explicit screen rules here. WebKit can retain dark light-dark() values
// on white paper when switching a dark document to print media.
function themeRules(mode: "light" | "dark") {
  return Object.values(themes).map((palette, index) => {
    const vars = Object.entries(paletteVars(palette, mode)).map(([key, value]) => `${key}:${value}`);
    return `.header:has(option:nth-child(${index + 2}):checked)+.content{${vars.join(";")}}`;
  }).join("\n    ");
}

// Native keyboard navigation updates :checked without scripts. Printing uses
// the selected palette's light colors, with the control itself hidden.
export function syntaxThemeCss() {
  return `
  .syntax-theme { display: none; }
  @supports selector(:has(option:checked)) {
    @media screen {
      .syntax-theme {
        display: block;
        max-width: 100%;
        padding: 4px 8px;
        font: inherit;
        color: var(--text);
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 6px;
      }
    }
    ${themeRules("light")}
    @media screen and (prefers-color-scheme: dark) {
      ${themeRules("dark")}
    }
  }`;
}
