"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Spin } from "antd";
import { useTranslations } from "next-intl";
import { TaskRunner } from "@/app/lib/computation/runner";
import { WorkerUnavailableError } from "@/app/lib/computation/workerChannel";
import { shouldComputeInWorker } from "@/app/lib/largeTextPolicy";
import type { TaskName, Input, Output } from "@/app/lib/computation/tasks";

// Standalone builds may omit the JSON validator from their TaskName union.
function canRetryLocally(name: string, error: unknown) {
  return name === "validateJson" && error instanceof WorkerUnavailableError;
}

export function useTaskRunner() {
  const [runner] = useState(() => new TaskRunner());
  useEffect(() => () => runner.dispose(), [runner]);
  return runner;
}

// Click actions keep the small-input path synchronous. Cancel in-flight work
// when the memoized source/options change, including during file replacement.
export function useComputationAction<K extends TaskName>(
  name: K, run: (input: Input<K>) => Output<K>, input: Input<K> & { source: string },
) {
  const runner = useTaskRunner();
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const t = useTranslations("common");
  const cancel = useCallback(() => {
    if (!active.current) return;
    active.current.abort();
    active.current = null;
    setBusy(false);
  }, []);
  useEffect(() => () => {
    cancel();
    runner.dispose();
  }, [cancel, runner, input]);
  const execute = (apply: (value: Output<K>) => void, fail: (message: string) => void) => {
    if (active.current) return;
    if (!shouldComputeInWorker(input.source)) {
      apply(run(input));
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    void runner.run(name, input, controller.signal).then((value) => {
      if (!controller.signal.aborted) apply(value);
    }, (error) => {
      if (!controller.signal.aborted && !(error instanceof DOMException && error.name === "AbortError")) {
        fail(t("computationFailed"));
      }
    }).finally(() => {
      if (active.current !== controller) return;
      active.current = null;
      setBusy(false);
    });
  };
  return { busy, execute, cancel };
}

// Callers memoize the input, including all options. Never expose the previous
// output under a different request, even during the render before effect cleanup.
export function useComputation<K extends TaskName>(
  name: K,
  run: (input: Input<K>) => Output<K>,
  input: Input<K> & { source: string; target?: string },
  regex = false,
) {
  const t = useTranslations("common");
  const runner = useTaskRunner();
  const [attempt, retry] = useState(0);
  const background = regex || shouldComputeInWorker(input.source, input.target);
  const request = useMemo(() => background ? { name, input, attempt, regex } : null, [background, name, input, attempt, regex]);
  const [done, setDone] = useState<{ request: typeof request; value?: Output<K>; failed?: "computationFailed" | "computationTimeout" } | null>(null);
  const initial = useMemo(() => run(background ? { ...input, source: "", target: "" } : input), [run, input, background]);

  useEffect(() => {
    if (!request) {
      runner.dispose();
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void runner.run(request.name, request.input, signal, { regex: request.regex }).then(
      (value) => { if (!signal.aborted) setDone({ request, value }); },
      (error) => {
        if (signal.aborted) return;
        // Native JSON validation can still gate downloads under a restrictive CSP.
        // Never replay arbitrary transformations or user regexes on the UI thread.
        if (canRetryLocally(request.name, error)) {
          setDone({ request, value: run(request.input) });
          return;
        }
        setDone({ request, failed: error instanceof DOMException && error.name === "TimeoutError" ? "computationTimeout" : "computationFailed" });
      },
    );
    return () => controller.abort();
  }, [runner, request, run]);

  if (done && done.request !== request) setDone(null);
  const current = request && done?.request === request ? done : null;
  const pending = !!request && !current;
  const notice = pending ? (
    <div role="status"><Spin size="small" /> {t("pleaseWait")}</div>
  ) : current?.failed ? (
    <Alert type="error" showIcon title={t(current.failed)}
      action={<Button size="small" onClick={() => retry((n) => n + 1)}>{t("startProcess")}</Button>} />
  ) : null;
  return { data: current && !current.failed ? current.value! : initial, pending, notice };
}
