/** 只读合并原记录，不复制活动、不产生待办，也不从历史作者取得权限。 */
import type { CorePrincipal } from "@rental-os/core-contracts";
import { CrmError, CrmIdSchema } from "./contracts";
import { CrmCustomerHistoryQuerySchema, CrmCustomerHistoryPageSchema,
  type CrmCustomerHistoryQuery, type CrmCustomerHistoryEntry, type CrmHistoryCategory } from "./customer-history-contracts";

export interface CrmCustomerHistoryExecution {
  read(principal: CorePrincipal, customerId: string, query: CrmCustomerHistoryQuery & { asOf: string }): Promise<{
    entries: CrmCustomerHistoryEntry[]; categories: CrmHistoryCategory[]; serviceHistoryAvailable: boolean;
  }>;
}
export class CrmCustomerHistoryService {
  constructor(private readonly execution: CrmCustomerHistoryExecution, private readonly clock: () => Date = () => new Date()) {}
  async list(principal: CorePrincipal, customerId: string, input: unknown) {
    if (principal.audience !== "operator") throw new CrmError("denied", "客户时间线只接受租户后台身份");
    const query = CrmCustomerHistoryQuerySchema.parse(input), now = this.clock().toISOString(), asOf = query.asOf ?? now;
    for (const value of [asOf, query.from, query.until, query.before?.at].filter((value): value is string => value !== undefined)) {
      if (!Number.isFinite(new Date(value).valueOf()) || new Date(value).toISOString() !== value)
        throw new CrmError("state_conflict", "时间线查询时间无效");
    }
    if (asOf > now || query.from && query.until && query.from >= query.until || query.before && !query.asOf)
      throw new CrmError("state_conflict", "请保持原分页观察时间，并核对起止范围");
    const result = await this.execution.read(principal, CrmIdSchema.parse(customerId), { ...query, asOf });
    const rows = result.entries.slice(0, query.limit), last = rows.at(-1);
    return CrmCustomerHistoryPageSchema.parse({ rows, asOf, categories: result.categories,
      serviceHistoryAvailable: result.serviceHistoryAvailable,
      next: result.entries.length > query.limit && last ? { at: last.at, key: last.key } : undefined });
  }
}
