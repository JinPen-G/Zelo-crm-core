/** 客户事件只读列表；范围变化卸载旧页，查询失败不保留上一页业务明文。 */
import { useState, type ComponentType } from "react";
import { useQuery } from "@tanstack/react-query";
import { corePageKey, resolveCorePageLocation, type CoreAdminContribution } from "@rental-os/core-contracts";
import { CorePage, useCorePageHost, useCoreRequest, useLocale } from "@rental-os/platform-admin/core";
import { Alert, Button, DataTableText, Input, ListFilterBar, ListSection, QueryState, Select, Table } from "@rental-os/platform-admin/ui";
import { CRM_CORE_ID, CrmCustomerHistoryPageSchema, type CrmCustomerHistoryEntry, type CrmCustomerHistoryQuery,
  type CrmHistoryCategory } from "@rental-os/crm-core/contracts";

const categories = { customer: ["客户", "Customer"], activity: ["活动", "Activity"], task: ["待办", "Task"],
  opportunity: ["商机", "Opportunity"], service: ["服务协作", "Service collaboration"] } as const;
const actions = { created: ["创建", "Created"], corrected: ["修正", "Corrected"], revoked: ["撤销", "Revoked"],
  rescheduled: ["改期", "Rescheduled"], completed: ["完成", "Completed"], cancelled: ["取消", "Cancelled"],
  moved: ["阶段调整", "Stage changed"], migrated: ["流程迁移", "Pipeline migrated"], reopened: ["重新打开", "Reopened"],
  won: ["赢单", "Won"], lost: ["失单", "Lost"], transferred: ["交接", "Transferred"] } as const;
const permissions = [{ resource: "customer", action: "read" }];

function History() {
  const host = useCorePageHost(), { request, queryKey } = useCoreRequest(), { locale } = useLocale();
  const text = (zh: string, en: string) => locale === "en-US" ? en : zh, customerId = host.params!.customerId;
  const label = (value: readonly [string, string]) => text(value[0], value[1]);
  const [queryInput, setQueryInput] = useState<Partial<CrmCustomerHistoryQuery>>({});
  const [category, setCategory] = useState<CrmHistoryCategory | "all">("all"), [from, setFrom] = useState(""), [until, setUntil] = useState("");
  const [filterError, setFilterError] = useState(false);
  const query = useQuery({ queryKey: [...queryKey, "customer-history", customerId, queryInput], retry: false, refetchOnWindowFocus: false,
    meta: { liveRefresh: false }, queryFn: async ({ signal }) => CrmCustomerHistoryPageSchema.parse(await request(
      `/customers/${encodeURIComponent(customerId)}/history/query`, { method: "post", data: { ...queryInput, limit: 30 }, signal, retryAuthentication: false })) });
  const apply = () => {
    try {
      const first = from ? new Date(from).toISOString() : undefined, last = until ? new Date(until).toISOString() : undefined;
      if (first && last && first >= last) throw Error("date_range");
      setQueryInput({ category: category === "all" ? undefined : category, from: first, until: last }); setFilterError(false);
    } catch { setFilterError(true); }
  };
  const target = (row: CrmCustomerHistoryEntry) => ({ coreId: CRM_CORE_ID,
    pageId: row.subject.type === "opportunity" ? "customer-opportunity" : "customer-detail",
    params: { customerId, ...(row.subject.type === "opportunity" ? { opportunityId: row.subject.id } : {}) } });
  const canOpen = (row: CrmCustomerHistoryEntry) => {
    const page = host.pages.get(corePageKey(CRM_CORE_ID, target(row).pageId));
    return Boolean(page && host.canAccess(CRM_CORE_ID, page.definition.permissions));
  };
  const time = (value: string) => new Date(value).toLocaleString(locale === "en-US" ? "en-US" : "zh-CN", { hour12: false });
  return <CorePage summary={text("按发生时间查看当前可见的活动、待办与销售变化", "Activities, tasks and sales changes you can currently access")} actions={[
    { id: "back", kind: "navigate", label: text("客户详情", "Customer"), to: { coreId: CRM_CORE_ID, pageId: "customer-detail", params: { customerId } } },
    { id: "refresh", kind: "command", intent: "review", label: text("重新读取", "Reload"), disabled: query.isFetching,
      execute: async () => { if (queryInput.before || queryInput.asOf) setQueryInput({ ...queryInput, before: undefined, asOf: undefined }); else await query.refetch(); } }
  ]}>
    <ListFilterBar>
      <Select<CrmHistoryCategory | "all"> aria-label={text("记录类型", "Record type")} value={category} onChange={setCategory}
        options={[{ value: "all", label: text("全部记录", "All records") }, ...Object.entries(categories).map(([value, names]) => ({ value, label: label(names) }))]} />
      <Input aria-label={text("起始时间（本地时间）", "From (local time)")} type="datetime-local" value={from} onChange={event => setFrom(event.target.value)} />
      <Input aria-label={text("结束时间（本地时间）", "Until (local time)")} type="datetime-local" value={until} onChange={event => setUntil(event.target.value)} />
      <Button disabled={query.isFetching} onClick={apply}>{text("查询", "Apply")}</Button>
    </ListFilterBar>
    {filterError && <Alert type="error" title={text("请填写有效的起止时间", "Enter a valid time range")} />}
    <QueryState loading={query.isPending} error={query.error} onRetry={() => query.refetch()}>
      {!query.error && query.data && <>
        {queryInput.category === "service" && !query.data.serviceHistoryAvailable && <Alert type="info"
          title={text("当前环境未接入服务协作记录", "Service collaboration is not connected in this environment")} />}
        <ListSection title={text("客户时间线", "Customer history")}>
          <Table<CrmCustomerHistoryEntry> rowKey="key" dataSource={query.data.rows} pagination={false} columns={[
            { title: text("发生时间", "Occurred"), render: (_, row) => <DataTableText primary={time(row.at)}
              secondary={row.recordedAt !== row.at ? `${text("录入", "Recorded")}: ${time(row.recordedAt)}` : undefined} /> },
            { title: text("事件", "Event"), render: (_, row) => <DataTableText primary={`${label(categories[row.category])} · ${label(actions[row.action])}`}
              secondary={row.subject.type === "opportunity" ? text("关联商机", "Linked opportunity") : undefined} /> },
            { title: text("内容", "Details"), render: (_, row) => <DataTableText primary={row.title ?? row.summary ?? label(actions[row.action])}
              secondary={[row.title ? row.summary : undefined, row.stageName, row.dueAt ? `${text("截止", "Due")}: ${time(row.dueAt)}` : undefined].filter(Boolean).join(" · ") || undefined} /> },
            { title: text("操作", "Actions"), render: (_, row) => <Button disabled={!canOpen(row) || query.isFetching}
              onClick={() => { if (canOpen(row)) host.navigate(resolveCorePageLocation(host.pages, target(row))); }}>{text("查看关联", "Open record")}</Button> }
          ]} />
        </ListSection>
        {queryInput.before && <Button disabled={query.isFetching} onClick={() => setQueryInput({ ...queryInput, before: undefined })}>{text("第一页", "First page")}</Button>}
        {query.data.next && <Button disabled={query.isFetching} onClick={() => setQueryInput({ ...queryInput, asOf: query.data!.asOf, before: query.data!.next })}>{text("下一页", "Next page")}</Button>}
      </>}
    </QueryState>
  </CorePage>;
}
export function CrmCustomerHistoryPage() {
  const host = useCorePageHost(); return <History key={JSON.stringify([host.lifetimeKey, host.params?.customerId])} />;
}
export function crmCustomerHistoryPages(): CoreAdminContribution<ComponentType>["pages"] {
  return [{ id: "customer-history", path: "/customers/:customerId/history", title: { default: "客户时间线", translations: { "en-US": "Customer history" } },
    permissions, component: CrmCustomerHistoryPage }];
}
