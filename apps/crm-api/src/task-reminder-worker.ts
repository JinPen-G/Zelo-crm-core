/** 独立 CRM 宿主按原任务修订生成站内提醒。并发实例由原排期唯一键协调。 */
import { Logger } from "@nestjs/common";
import type { CrmPlatformHost } from "@rental-os/crm-core/platform-host";
import type { PublicDatabaseTransaction } from "@rental-os/platform-api/database";

type Generation = CrmPlatformHost<PublicDatabaseTransaction>["reminderGeneration"];
type Kind = Parameters<Generation["candidates"]>[0];
type Cursor = Parameters<Generation["candidates"]>[2];

export class CrmTaskReminderWorker {
  private readonly logger = new Logger(CrmTaskReminderWorker.name);
  private readonly cursors: Partial<Record<Kind, Cursor>> = {};
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private started = false;
  private stopped = false;

  constructor(private readonly generation: Generation) {}

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  private schedule(delay: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.run().catch(() => {
        this.logger.warn("CRM_REMINDER_SCAN_FAILED");
      }).finally(() => {
        this.running = undefined;
        this.schedule(15_000);
      });
    }, delay);
    this.timer.unref();
  }

  private async run(): Promise<void> {
    for (const kind of ["customer", "opportunity", "lead"] as const) {
      if (this.stopped) return;
      const asOf = new Date();
      const candidates = await this.generation.candidates(kind, asOf, this.cursors[kind]);
      for (const candidate of candidates) {
        if (this.stopped) return;
        try {
          await this.generation.generate(kind, candidate, asOf);
        } catch {
          // 下一次完整扫描复用原排期键。单项失败不能阻塞后续候选。
          this.logger.warn("CRM_REMINDER_GENERATION_FAILED");
        }
        this.cursors[kind] = candidate;
      }
      if (candidates.length < 25) this.cursors[kind] = undefined;
    }
  }
}
