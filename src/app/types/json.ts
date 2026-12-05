// JSON-safe value types (the four aliases type-fest used to supply).
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonArray;
export type JsonObject = { [key: string]: JsonValue };
export type JsonArray = JsonValue[];

// JSONPath node shape used when `resultType: "all"` is requested.
export type JsonPathNode = {
  path: string;
  value: JsonValue;
  parent: Record<string, JsonValue>;
  parentProperty: string;
};

// Mapping configuration used in UI (includes a stable id).
export type KeyMapping = { inputKey: string; outputKey: string; id: number };
