/** 本人已生成的站内提醒。已读按原提醒编号提交，由服务端核准后刷新。 */
import { useRef, useState, type ComponentType } from "react";
import { useQuery } from "@tanstack/react-query";
import { resolveCorePageLocation, type CoreAdminContribution, type CorePageLocation } from "@rental-os/core-contracts";
import { CorePage, useCorePageHost, useCoreRequest, useLocale } from "@rental-os/platform-admin/core";
import { Alert, Button, DataTableText, ListSection, QueryState, Table } from "@rental-os/platform-admin/ui";
import { CRM_CORE_ID, CrmTaskReminderPageSchema, CrmTaskReminderSchema, type CrmTaskReminder } from "@rental-os/crm-core/contracts";

const permissions = [{ resource: "task", action: "read" }, { resource: "customer", action: "read" }];
type Cursor = { generatedAt: string; id: string };

function ReminderList() {
  const host = useCorePageHost(), { request, queryKey } = useCoreRequest(), { locale } = useLocale();
  const text = (zh: string, en: string) => locale === "en-US" ? en : zh;
  const [before, setBefore] = useState<Cursor>(), [saving, setSaving] = useState(false), [uncertain, setUncertain] = useState(false);
  const inFlight = useRef(false);
  const query = useQuery({ queryKey: [...queryKey, "task-reminders", before], retry: false,
    queryFn: async ({ signal }) => CrmTaskReminderPageSchema.parse(await request("/task-reminders/query", {
      method: "post", data: { before }, signal, retryAuthentication: false
    })) });

  const markRead = async (id: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setUncertain(false);
    try {
      CrmTaskReminderSchema.parse(await request(`/task-reminders/${encodeURIComponent(id)}/read`, {
        method: "post", retryAuthentication: false
      }));
    } catch {
      setUncertain(true);
    } finally {
      await query.refetch();
      inFlight.current = false;
      setSaving(false);
    }
  };
  const to = (row: CrmTaskReminder): CorePageLocation => row.kind === "lead"
    ? { coreId: CRM_CORE_ID, pageId: "lead-tasks", params: { leadId: row.parentId } } : row.kind === "customer"
    ? { coreId: CRM_CORE_ID, pageId: "customer-tasks", params: { customerId: row.customerId } }
    : { coreId: CRM_CORE_ID, pageId: "customer-opportunity", params: { customerId: row.customerId, opportunityId: row.parentId } };
  const disabled = query.isFetching || saving;

  return <CorePage actions={[{ id: "refresh", kind: "command", intent: "review", label: text("重新读取", "Reload"),
    disabled, execute: async () => { setUncertain(false); await query.refetch(); } }]}>
    {uncertain && <Alert type="warning" title={text("已读操作未确认，请核对当前状态", "Read status was not confirmed. Check the current status.")} />}
    <QueryState loading={query.isPending} error={query.error} onRetry={() => query.refetch()}>
      {!query.error && query.data && <>
        {!query.data.workerConfigured && <Alert type="info" title={text("当前宿主未启用提醒生成", "Reminder generation is disabled in this host")} />}
        <ListSection title={text("站内提醒", "Reminders")}>
          <Table<CrmTaskReminder> rowKey="id" dataSource={query.data.rows} pagination={false} columns={[
            { title: text("待办", "Task"), render: (_, row) => <DataTableText primary={row.title}
              secondary={row.kind === "lead" ? text("线索待办", "Lead task") : row.kind === "customer" ? text("客户待办", "Customer task") : text("商机待办", "Opportunity task")} /> },
            { title: text("提醒时间", "Reminded at"), render: (_, row) => new Date(row.generatedAt).toLocaleString(locale) },
            { title: text("状态", "Status"), render: (_, row) => <DataTableText
              primary={row.state === "processed" ? text("已处理", "Resolved") : text("待处理", "Pending")}
              secondary={row.readAt ? text("已读", "Read") : text("未读", "Unread")} /> },
            { title: text("操作", "Actions"), render: (_, row) => <>
              <Button disabled={disabled} onClick={() => host.navigate(resolveCorePageLocation(host.pages, to(row)))}>{text("查看待办", "Open task")}</Button>
              {!row.readAt && <Button disabled={disabled} onClick={() => void markRead(row.id)}>{text("标为已读", "Mark as read")}</Button>}
            </> }
          ]} />
        </ListSection>
        {before && <Button disabled={disabled} onClick={() => setBefore(undefined)}>{text("第一页", "First page")}</Button>}
        {query.data.next && <Button disabled={disabled} onClick={() => setBefore(query.data?.next)}>{text("下一页", "Next page")}</Button>}
      </>}
    </QueryState>
  </CorePage>;
}

function CrmTaskRemindersPage() {
  const host = useCorePageHost();
  return <ReminderList key={host.lifetimeKey} />;
}

export function crmTaskReminderPages(): CoreAdminContribution<ComponentType>["pages"] {
  return [{ id: "task-reminders", path: "/task-reminders", menu: { order: 40 },
    title: { default: "待办提醒", translations: { "en-US": "Task reminders" } }, permissions, component: CrmTaskRemindersPage },
  { id: "lead-task-reminders", path: "/leads/task-reminders", title: { default: "线索待办提醒", translations: { "en-US": "Lead task reminders" } },
    permissions: [{ resource: "lead", action: "read" }, { resource: "task", action: "read" }], component: CrmTaskRemindersPage }];
}
