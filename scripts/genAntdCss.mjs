import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import * as antd from "antd";
import { extractStyle } from "@ant-design/static-style-extract";
import postcss from "postcss";
import ts from "typescript";
import { antdThemeFor, ANTD_CSS_VAR_KEY } from "../src/app/antdTheme.ts";

// static-style-extract 2.1 still renders Input.Group in its preview. Use the
// supported compact layout for that preview without modifying the app's antd.
const extractionAntd = { ...antd, Input: { ...antd.Input, Group: antd.Space.Compact } };

const appDir = fileURLToPath(new URL("../src/app/", import.meta.url));
const output = fileURLToPath(new URL("../src/app/antd.generated.css", import.meta.url));
const nonComponents = new Set(["ConfigProvider", "Grid", "theme", "version"]);
const requiredFamilies = {
  Button: ["btn"],
  Select: ["select", "select-rtl"],
  Input: ["input"],
  Listy: ["listy-item"],
  Drawer: ["drawer"],
  Modal: ["modal-confirm"],
  Tooltip: ["tooltip"],
  message: ["message"],
};

function collectComponents() {
  // App.useApp().message has no direct import. The extractor already renders
  // Modal.confirm when Modal is included.
  const components = new Set(["message"]);
  for (const file of globSync("**/*.{ts,tsx}", {
    cwd: appDir,
    exclude: (name) => /(?:^|[\\/])__tests__(?:[\\/]|$)/.test(name),
  })) {
    const source = ts.createSourceFile(file, readFileSync(join(appDir, file), "utf8"), ts.ScriptTarget.Latest);
    const inputImports = new Set();
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== "antd") continue;
      const clause = statement.importClause;
      if (!clause || clause.isTypeOnly || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
      for (const specifier of clause.namedBindings.elements) {
        const name = (specifier.propertyName ?? specifier.name).text;
        if (specifier.isTypeOnly) continue;
        if (!nonComponents.has(name)) components.add(name);
        if (name === "Input") inputImports.add(specifier.name.text);
      }
    }
    if (inputImports.size) {
      function checkInputGroup(node) {
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && inputImports.has(node.expression.text)) {
          assert(node.name.text !== "Group", `${file} uses Input.Group. Use Space.Compact so its styles are extracted.`);
        }
        ts.forEachChild(node, checkInputGroup);
      }
      ts.forEachChild(source, checkInputGroup);
    }
  }
  return [...components].sort();
}

function extractTheme(components, isDark) {
  const root = postcss.parse(extractStyle({
    includes: components,
    antdInstance: extractionAntd,
    customTheme: (children) => createElement(antd.ConfigProvider, {
      theme: { ...antdThemeFor(isDark), cssVar: { key: ANTD_CSS_VAR_KEY } },
    }, children),
  }));
  const variables = [];

  root.walkRules((rule) => {
    // Some extractor demos create providers with React-generated scope IDs.
    // Those IDs belong to the extraction tree and never match the app.
    if (rule.selectors.every((selector) => selector.includes(".css-var-")) || rule.selector === ".data-ant-cssinjs-cache-path") {
      rule.remove();
    } else if (rule.selector.includes(`.${ANTD_CSS_VAR_KEY}`)) {
      assert(rule.selectors.every((selector) => selector.includes(`.${ANTD_CSS_VAR_KEY}`)), `Mixed antd variable scopes: ${rule.selector}`);
      assert(rule.parent === root, `Unexpected nested antd variable rule: ${rule.selector}`);
      variables.push(rule.remove());
    } else {
      assert(!rule.selector.includes(".css-var-"), `Unresolved antd variable scope: ${rule.selector}`);
    }
  });

  assert(variables.some((rule) => (
    rule.selectors.includes(`.${ANTD_CSS_VAR_KEY}`) && rule.nodes.some((node) => node.prop === "--ant-color-primary")
  )), "Missing global antd theme variables. Check that antd and the extractor share one cssinjs instance.");
  return { rules: root.toString(), variables };
}

function scopeVariables(rules, scope) {
  return rules.map((rule) => rule.clone({ selector: rule.selectors.map((selector) => `${scope} ${selector}`).join(",") }).toString()).join("\n");
}

const components = collectComponents();
const light = extractTheme(components, false);
const dark = extractTheme(components, true);
assert(light.rules === dark.rules, "antd component rules differ between light and dark themes");

for (const component of components) {
  for (const family of requiredFamilies[component] ?? []) {
    assert(light.rules.includes(`.ant-${family}`), `Missing .ant-${family} styles. Check extraction and cssinjs dependency resolution.`);
  }
}

// A stable scope also applies to portal components. The html selector outranks
// the variable rules antd may register on the client, including its first render.
// The media query covers system dark before next-themes runs (and without JS).
const css = [
  "/* Generated by scripts/genAntdCss.mjs */",
  light.rules,
  scopeVariables(light.variables, "html"),
  scopeVariables(dark.variables, "html.dark"),
  `@media (prefers-color-scheme: dark) {\n${scopeVariables(dark.variables, "html:not(.light)")}\n}`,
  "",
].join("\n");

if (!existsSync(output) || readFileSync(output, "utf8") !== css) {
  const temporary = `${output}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, css);
    renameSync(temporary, output);
  } finally {
    rmSync(temporary, { force: true });
  }
}
console.log(`[antd-css] ${components.length} components, ${(Buffer.byteLength(css) / 1024).toFixed(0)} KiB`);
