import { parentPort, workerData } from "node:worker_threads";
import { generateCandidate } from "@grid-fun/core/generator";
import { canonicalRegions } from "@grid-fun/core/canonical";
import { solve } from "@grid-fun/core/solver";
import type { BoardSize } from "@grid-fun/core/board";

type Input = {
  size: number;
  attempts: number;
  deadlineMs: number;
  control: SharedArrayBuffer;
};
const input = workerData as Input;
if (!Number.isInteger(input.size) || input.size < 4 || input.size > 10)
  throw new Error("invalid worker board size");
const control = new Int32Array(input.control);
const seen = new Set<string>();
let attempted = 0;
let accepted = 0;
let rejectedMultiple = 0;
let rejectedNoSolution = 0;
let rejectedDuplicate = 0;
let rejectedBudget = 0;
let stopped: "attempt-limit" | "timeout" | "pause" | "cancel" = "attempt-limit";
function report(type: "progress" | "done") {
  parentPort?.postMessage({
    type,
    attempted,
    accepted,
    rejectedMultiple,
    rejectedNoSolution,
    rejectedDuplicate,
    rejectedBudget,
    ...(type === "done" ? { stopped } : {}),
  });
}

for (; attempted < input.attempts; ) {
  const signal = Atomics.load(control, 0);
  if (signal !== 0) {
    stopped = signal === 1 ? "pause" : "cancel";
    break;
  }
  if (Date.now() >= input.deadlineMs) {
    stopped = "timeout";
    break;
  }
  const candidate = generateCandidate(input.size as BoardSize);
  attempted++;
  const key = canonicalRegions(candidate.board.regions);
  if (seen.has(key)) rejectedDuplicate++;
  else {
    seen.add(key);
    const result = solve(candidate.board, {
      maxNodes: 100000,
      deadlineMs: input.deadlineMs,
      cancelled: () => Atomics.load(control, 0) !== 0,
    });
    if (!result.exhaustive) rejectedBudget++;
    else if (result.count === 0) rejectedNoSolution++;
    else if (result.count === 2) rejectedMultiple++;
    else accepted++;
  }
  if (attempted % 25 === 0) report("progress");
}
report("done");
