/** CRM原服务记录和跟进只读页；业务事实来自当前受权HTTP，刷新不会补发协作步骤。 */
import { useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CoreAdminContribution } from "@rental-os/core-contracts";
import { CorePage, useCorePageHost, useCoreRequest, useLocale } from "@rental-os/platform-admin/core";
import { ActionButton, Alert, Button, DataTableStatus, ListSection, QueryState, RecordFacts, Table } from "@rental-os/platform-admin/ui";
import { CrmTimelinePageSchema, CrmTimelineReceiptLookupSchema, type CrmActivity, type CrmFollowUpTask,
  type CrmTimelineReceipt } from "@rental-os/crm-core/timeline-contracts";

function Timeline() {
  const host = useCorePageHost(), { request, queryKey } = useCoreRequest(), { locale } = useLocale();
  const text = (zh: string, en: string) => locale === "en-US" ? en : zh;
  const [offset, setOffset] = useState(0), [receipt, setReceipt] = useState<CrmTimelineReceipt>(), [unknown, setUnknown] = useState(false);
  const active = useRef(false);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const customerId = host.params?.customerId;
  const query = useQuery({ queryKey: [...queryKey, "timeline", customerId, offset], retry: false, refetchOnWindowFocus: false,
    meta: { liveRefresh: false }, queryFn: async ({ signal }) => CrmTimelinePageSchema.parse(await request("/timeline/query", {
      method: "post", data: { customerId, offset, limit: 30 }, signal, retryAuthentication: false })) });
  const readReceipt = async (operationId: string) => {
    const value = CrmTimelineReceiptLookupSchema.parse(await request(`/timeline-operations/${encodeURIComponent(operationId)}`, { retryAuthentication: false }));
    if (!active.current) return;
    if (value.status === "recorded" && (value.receipt.operationId !== operationId || value.receipt.customerId !== customerId))
      throw new Error("crm_timeline_receipt_mismatch");
    setReceipt(value.status === "recorded" ? value.receipt : undefined); setUnknown(value.status !== "recorded");
  };
  return <CorePage summary={text("已发生的服务记录与本人跟进", "Recorded services and follow-ups assigned to you")}>
    <QueryState loading={query.isPending} error={query.error} onRetry={() => query.refetch()}>
      <ListSection title={text("服务记录", "Service records")}><Table<CrmActivity> rowKey="id" dataSource={query.data?.activities ?? []} pagination={false} columns={[
        { title: text("记录", "Record"), dataIndex: "summary" }, { title: text("完成时间", "Completed"), dataIndex: "occurredAt" },
        { title: text("来源订单", "Source order"), render: (_, row) => row.source.reference.objectId },
        { title: text("协作编号", "Collaboration"), dataIndex: "collaborationId" },
        { title: text("原结果", "Original result"), render: (_, row) => <ActionButton variant="secondary" label={text("核对原记录", "Read original receipt")}
          onAction={() => readReceipt(row.operationId)} /> }
      ]} /></ListSection>
      <ListSection title={text("后续跟进", "Follow-up tasks")}><Table<CrmFollowUpTask> rowKey="id" dataSource={query.data?.tasks ?? []} pagination={false} columns={[
        { title: text("跟进", "Follow-up"), dataIndex: "title" }, { title: text("截止时间", "Due"), dataIndex: "dueAt" },
        { title: text("状态", "State"), render: (_, row) => <DataTableStatus tone={row.state === "completed" ? "success" : "neutral"}>
          {row.state === "pending" ? text("待跟进", "Pending") : row.state === "completed" ? text("已完成", "Completed") : text("已取消", "Cancelled")}</DataTableStatus> },
        { title: text("原服务记录", "Original service record"), dataIndex: "activityId" },
        { title: text("原结果", "Original result"), render: (_, row) => <ActionButton variant="secondary" label={text("核对原待办", "Read original task receipt")}
          onAction={() => readReceipt(row.operationId)} /> }
      ]} /></ListSection>
      <Button disabled={offset === 0} onClick={() => setOffset(0)}>{text("返回首页", "First page")}</Button>
      <Button disabled={query.data?.nextOffset == null} onClick={() => setOffset(query.data!.nextOffset!)}>{text("下一页", "Next page")}</Button>
    </QueryState>
    {unknown && <Alert type="warning" title={text("原结果暂不可用", "Original result unavailable")}
      description={text("保留协作和原操作编号，从协作页面核对；不会重新创建服务记录或待办。", "Keep the collaboration and original operation IDs. Check the collaboration page before continuing.")} />}
    {receipt && <ListSection title={text("已确认原收据", "Confirmed original receipt")}><RecordFacts items={[
      { key: "action", label: text("动作", "Action"), value: receipt.action }, { key: "operation", label: text("原操作", "Original operation"), value: receipt.operationId },
      { key: "object", label: text("结果对象", "Result object"), value: receipt.objectId }, { key: "revision", label: text("版本", "Revision"), value: receipt.revision }
    ]} /></ListSection>}
  </CorePage>;
}
export function CrmTimelinePage() {
  const host = useCorePageHost(); return <Timeline key={JSON.stringify([host.lifetimeKey, host.params?.customerId])} />;
}
export function crmTimelinePages(): CoreAdminContribution<ComponentType>["pages"] {
  return [{ id: "customer-timeline", path: "/customers/:customerId/timeline", title: { default: "服务记录与跟进", translations: { "en-US": "Services and follow-ups" } },
    permissions: [{ resource: "customer", action: "read" }, { resource: "activity", action: "read" }, { resource: "task", action: "read" }], component: CrmTimelinePage }];
}
