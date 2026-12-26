// Keep each tool in its own lazy chunk. The main bundle only imports the types here.
export const loaders = {
  diff: () => import("../../components/diff/diffWorker"),
  extractSubtitle: () => import("../../[locale]/extractTask"),
  readFile: () => import("./readFileTask"),
  subtitle: () => import("../../[locale]/task"),
};

export type TaskName = keyof typeof loaders;
type Handler<K extends TaskName> = Awaited<ReturnType<typeof loaders[K]>>["run"];
export type Input<K extends TaskName> = Parameters<Handler<K>>[0];
export type Output<K extends TaskName> = Awaited<ReturnType<Handler<K>>>;
