import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type Database from "better-sqlite3";
import { canStartGeneration } from "./resources.js";

type QueuedJob = {
  id: string;
  config_json: string;
  max_attempts: number;
  attempted: number;
  accepted: number;
  rejected_multiple: number;
  rejected_no_solution: number;
  rejected_duplicate: number;
  rejected_budget: number;
};
type WorkerMessage = {
  type: "progress" | "done";
  attempted: number;
  accepted: number;
  rejectedMultiple: number;
  rejectedNoSolution: number;
  rejectedDuplicate: number;
  rejectedBudget: number;
  stopped?: "attempt-limit" | "timeout" | "pause" | "cancel";
};

export class GenerationJobRunner {
  private timer: NodeJS.Timeout | null = null;
  private lastTickAt = 0;
  private active: {
    id: string;
    worker: Worker;
    control: Int32Array;
    initialAttempted: number;
    initialAccepted: number;
    initialRejectedMultiple: number;
    initialRejectedNoSolution: number;
    initialRejectedDuplicate: number;
    initialRejectedBudget: number;
    final: WorkerMessage | null;
    error: string | null;
  } | null = null;
  private stopping = false;

  constructor(
    private readonly database: Database.Database,
    private readonly workerPath = join(__dirname, "worker.js"),
  ) {}

  start() {
    if (this.timer) return;
    const now = Date.now();
    this.database
      .prepare(
        "UPDATE generation_jobs SET status='failed',failure_reason='interrupted by service restart',finished_at=?,updated_at=? WHERE status='running'",
      )
      .run(now, now);
    this.stopping = false;
    this.lastTickAt = Date.now();
    this.timer = setInterval(() => this.tick(), 100);
    this.timer.unref();
    this.tick();
  }

  async stop() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.active) return;
    const { id, worker, control } = this.active;
    this.active = null;
    Atomics.store(control, 0, 2);
    await worker.terminate();
    const now = Date.now();
    this.database
      .prepare(
        "UPDATE generation_jobs SET status='failed',failure_reason='service stopped during generation',finished_at=?,updated_at=? WHERE id=? AND status='running'",
      )
      .run(now, now, id);
  }

  private tick() {
    if (this.stopping) return;
    const now = Date.now();
    const lag = Math.max(0, now - this.lastTickAt - 100);
    this.lastTickAt = now;
    if (this.active) {
      const row = this.database
        .prepare("SELECT status FROM generation_jobs WHERE id=?")
        .get(this.active.id) as { status: string } | undefined;
      if (row?.status === "paused") Atomics.store(this.active.control, 0, 1);
      else if (row?.status === "cancelled")
        Atomics.store(this.active.control, 0, 2);
      return;
    }
    if (!canStartGeneration(process.memoryUsage().rss, lag)) return;
    const job = this.database
      .prepare(
        "SELECT id,config_json,max_attempts,attempted,accepted,rejected_multiple,rejected_no_solution,rejected_duplicate,rejected_budget FROM generation_jobs WHERE status='queued' ORDER BY created_at,id LIMIT 1",
      )
      .get() as QueuedJob | undefined;
    if (!job) return;
    const claimed = this.database
      .prepare(
        "UPDATE generation_jobs SET status='running',started_at=COALESCE(started_at,?),updated_at=? WHERE id=? AND status='queued'",
      )
      .run(now, now, job.id);
    if (claimed.changes !== 1) return;
    const config = JSON.parse(job.config_json) as { size: number };
    const control = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(this.workerPath, {
      workerData: {
        size: config.size,
        attempts: job.max_attempts - job.attempted,
        deadlineMs: now + 30000,
        control: control.buffer,
      },
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    const active = {
      id: job.id,
      worker,
      control,
      initialAttempted: job.attempted,
      initialAccepted: job.accepted,
      initialRejectedMultiple: job.rejected_multiple,
      initialRejectedNoSolution: job.rejected_no_solution,
      initialRejectedDuplicate: job.rejected_duplicate,
      initialRejectedBudget: job.rejected_budget,
      final: null as WorkerMessage | null,
      error: null as string | null,
    };
    this.active = active;
    worker.on("message", (message: WorkerMessage) => {
      if (this.active !== active) return;
      if (message.type === "done") active.final = message;
      const attempted = active.initialAttempted + message.attempted;
      const accepted = active.initialAccepted + message.accepted;
      const rejectedMultiple =
        active.initialRejectedMultiple + message.rejectedMultiple;
      const rejectedNoSolution =
        active.initialRejectedNoSolution + message.rejectedNoSolution;
      const rejectedDuplicate =
        active.initialRejectedDuplicate + message.rejectedDuplicate;
      const rejectedBudget =
        active.initialRejectedBudget + message.rejectedBudget;
      this.database
        .prepare(
          "UPDATE generation_jobs SET attempted=?,accepted=?,rejected_multiple=?,rejected_no_solution=?,rejected_duplicate=?,rejected_budget=?,stop_reason=COALESCE(?,stop_reason),updated_at=? WHERE id=? AND status IN ('running','paused','cancelled')",
        )
        .run(
          attempted,
          accepted,
          rejectedMultiple,
          rejectedNoSolution,
          rejectedDuplicate,
          rejectedBudget,
          message.stopped ?? null,
          Date.now(),
          job.id,
        );
    });
    worker.on("error", (error: Error) => {
      active.error = error.message.slice(0, 500);
    });
    worker.on("exit", (code: number) => {
      if (this.active !== active) return;
      this.active = null;
      const row = this.database
        .prepare("SELECT status FROM generation_jobs WHERE id=?")
        .get(job.id) as { status: string } | undefined;
      if (row?.status !== "running") return;
      const succeeded =
        code === 0 &&
        active.final !== null &&
        active.final.stopped === "attempt-limit";
      const reason = succeeded
        ? null
        : active.error ||
          (active.final?.stopped === "timeout"
            ? "generation time budget exceeded"
            : `worker exited with code ${code}`);
      const finished = Date.now();
      this.database
        .prepare(
          "UPDATE generation_jobs SET status=?,failure_reason=?,finished_at=?,updated_at=? WHERE id=? AND status='running'",
        )
        .run(
          succeeded ? "completed" : "failed",
          reason,
          finished,
          finished,
          job.id,
        );
      this.tick();
    });
  }
}
