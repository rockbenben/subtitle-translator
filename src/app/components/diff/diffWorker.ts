import { computeDiff, type DiffOptions, type DiffResult } from "./diffEngine";

export interface DiffWorkerRequest {
  id: number;
  a: string;
  b: string;
  opts: DiffOptions;
  force?: boolean;
}

export interface DiffWorkerResponse {
  id: number;
  result: DiffResult;
}

const workerScope = globalThis as unknown as {
  addEventListener: (type: "message", listener: (event: MessageEvent<DiffWorkerRequest>) => void) => void;
  postMessage: (message: DiffWorkerResponse) => void;
};

workerScope.addEventListener("message", (event) => {
  const { id, a, b, opts, force } = event.data;
  const result = computeDiff(a, b, opts, force);
  workerScope.postMessage({ id, result });
});
