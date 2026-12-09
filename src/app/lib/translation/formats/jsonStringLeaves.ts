import type { JsonValue } from "@/app/types/json";

interface StringLeaf {
  path: string;
  value: string;
  write: (translation: string) => void;
}

// Keep Web preview and retry slot order: direct strings first, then each
// child container in document order. Paths are only used for display.
export function collectJsonStringLeaves(holder: { v: JsonValue }): StringLeaf[] {
  if (typeof holder.v === "string") {
    return [{ path: "$", value: holder.v, write: (value) => { holder.v = value; } }];
  }
  const leaves: StringLeaf[] = [];
  function visit(node: JsonValue, path: string) {
    if (node === null || typeof node !== "object") return;
    const children = Object.entries(node);
    const childPath = (key: string) => Array.isArray(node)
      ? path + "[" + key + "]"
      : path + "['" + key.replace(/['\\]/g, "\\$&") + "']";
    for (const [key, value] of children) {
      if (typeof value === "string") {
        leaves.push({ path: childPath(key), value, write: (translated) => {
          if (Array.isArray(node)) node[Number(key)] = translated;
          else node[key] = translated;
        } });
      }
    }
    for (const [key, value] of children) {
      if (value !== null && typeof value === "object") visit(value, childPath(key));
    }
  }
  visit(holder.v, "$");
  return leaves;
}
