import { useQuery } from "@tanstack/react-query";
import { useCoreRequest } from "@rental-os/platform-admin/core";
import { CrmTaskScheduleContextSchema } from "@rental-os/crm-core/contracts";

export function useCrmTaskSchedule() {
  const { request, queryKey } = useCoreRequest();
  return useQuery({ queryKey: [...queryKey, "crm-task-schedule"], retry: false, queryFn: async ({ signal }) =>
    CrmTaskScheduleContextSchema.parse(await request("/task-reminders/schedule-context", { signal })) });
}

export function taskWallTime(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3 }).formatToParts(new Date(iso));
  const p = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}.${p.fractionalSecond}`;
}

export function taskTimeFromZone(local: string, timeZone: string, prior?: string): string {
  const seconds = local.length === 16 ? local + ":00" : local;
  if (!/^[1-9][0-9]{3}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?$/.test(seconds)) throw Error("invalid task schedule");
  const canonical = seconds.includes(".") ? seconds.padEnd(23, "0") : seconds + ".000";
  const wall = Date.parse(canonical + "Z");
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, -1) !== canonical) throw Error("invalid task schedule");
  if (prior && taskWallTime(prior, timeZone) === canonical) return prior;
  const possible = new Set<number>();
  // 读取转换前后的偏移，再逐项往返核对。重复时刻使用较早时刻，跳过的时刻拒绝保存。
  for (const days of [-2, 0, 2]) {
    const probe = wall + days * 86400000;
    const offset = Date.parse(taskWallTime(new Date(probe).toISOString(), timeZone) + "Z") - probe;
    const candidate = wall - offset;
    if (taskWallTime(new Date(candidate).toISOString(), timeZone) === canonical) possible.add(candidate);
  }
  if (!possible.size) throw Error("task schedule falls outside the time zone clock");
  return new Date(Math.min(...possible)).toISOString();
}
