/** 客户下一步行动使用真实领域命令。只持久保存原操作编号，身份和对象变化卸载原编辑。 */
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CoreAdminContribution } from "@rental-os/core-contracts";
import { Alert, Button, CorePage, Form, Input, QueryState, Select, UnsavedChangesGuard,
  useCoreForm, useCorePageHost, useCoreRequest, useLocale, type CoreAdminPageAction } from "@rental-os/platform-admin/core";
import { DataTableStatus, DataTableText, FormSection, ListFilterBar, ListSection, Table } from "@rental-os/platform-admin/ui";
import { useAdminSession } from "@rental-os/platform-admin/runtime";
import { clearSettingsReference, readSettingsReference, retainSettingsReference } from "@rental-os/platform-admin/forms";
import { CRM_CORE_ID, CrmIdSchema, CrmCustomerSchema, CreateCrmCustomerTaskSchema, ChangeCrmCustomerTaskSchema,
  CrmCustomerTaskPageSchema, CrmCustomerTaskHistorySchema, CrmCustomerTaskReceiptSchema, CrmCustomerTaskReceiptLookupSchema,
  type CrmCustomerTask, type CrmCustomerTaskVersion, type CrmCustomerTaskReceipt } from "@rental-os/crm-core/contracts";
import { taskTimeFromZone, taskWallTime, useCrmTaskSchedule } from "./task-schedule-time";

type Reference = { operationId: string };
type Values = { title: string; dueAt: string; remindAt: string; reason: string };
type Draft = { action: "create" } | { action: "reschedule" | "complete" | "cancel"; task: CrmCustomerTask };
type State = "all" | CrmCustomerTask["state"];
const permissions = [{ resource: "customer", action: "read" }, { resource: "task", action: "read" }];
const storage = () => { try { return window.localStorage; } catch { return undefined; } };
function parseReference(value: unknown): Reference | null {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1 || !("operationId" in value)) return null;
  const result = CrmIdSchema.safeParse(value.operationId);
  return result.success ? { operationId: result.data } : null;
}
function rejected(error: unknown) {
  const response = (error as { response?: { status?: number; data?: { code?: string } } })?.response;
  return response?.status === 400 && response.data?.code === "input_invalid"
    || response?.status === 403 && response.data?.code === "denied"
    || response?.status === 404 && response.data?.code === "not_found"
    || response?.status === 409 && ["revision_conflict", "state_conflict"].includes(response.data?.code ?? "");
}
export function CrmCustomerTasksPage() {
  const host = useCorePageHost(), session = useAdminSession(), customer = CrmIdSchema.safeParse(host.params?.customerId);
  if (!customer.success || !session.user?.id || !session.tenant?.tenantId) return <CorePage><p>客户待办入口不可用。</p></CorePage>;
  return <CustomerTasks key={JSON.stringify([host.lifetimeKey, session.tenant.tenantId, session.user.id, customer.data])}
    customerId={customer.data} tenantId={session.tenant.tenantId} userId={session.user.id} />;
}
function CustomerTasks({ customerId, tenantId, userId }: { customerId: string; tenantId: string; userId: string }) {
  const host = useCorePageHost(), { request, queryKey } = useCoreRequest(), client = useQueryClient(), { locale } = useLocale();
  const schedule = useCrmTaskSchedule(), [draftZone, setDraftZone] = useState<string>();
  const text = (zh: string, en: string) => locale === "en-US" ? en : zh;
  const at = (value: string) => new Date(value).toLocaleString(locale, { timeZone: schedule.data?.timeZone });
  const actionName = (action: CrmCustomerTaskReceipt["action"]) => action === "created" ? text("建立", "Created")
    : action === "rescheduled" ? text("改期", "Rescheduled") : action === "transferred" ? text("交接", "Transferred")
    : action === "completed" ? text("完成", "Completed") : text("取消", "Cancelled");
  const base = `/customers/${encodeURIComponent(customerId)}/tasks`, pageKey = [...queryKey, "customer-tasks", customerId];
  const journalKey = JSON.stringify(["core-operation", tenantId, userId, CRM_CORE_ID, "customer-task", customerId]);
  const readJournal = () => readSettingsReference(storage(), journalKey, parseReference);
  const [journal, setJournal] = useState(readJournal), [busy, setBusy] = useState(false), [failure, setFailure] = useState(false);
  const [draft, setDraft] = useState<Draft>(), [confirmed, setConfirmed] = useState<CrmCustomerTaskReceipt>();
  const [state, setState] = useState<State>("all"), [after, setAfter] = useState<{ dueAt: string; id: string }>();
  const [includeArchived, setIncludeArchived] = useState(false), [selected, setSelected] = useState<string>(), [historyBefore, setHistoryBefore] = useState<number>();
  const [form] = Form.useForm<Values>(), active = useRef(false);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === null || event.key === journalKey) setJournal(readJournal()); };
    window.addEventListener("storage", sync); return () => window.removeEventListener("storage", sync);
  }, [journalKey]);
  const can = (action: string) => host.canAccess(CRM_CORE_ID, [{ resource: "task", action }]);
  const parent = useQuery({ queryKey: [...pageKey, "parent"], retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false },
    queryFn: async ({ signal }) => {
      const customer = CrmCustomerSchema.parse(await request(`/customers/${encodeURIComponent(customerId)}`, { signal }));
      if (customer.id !== customerId || customer.tenantId !== tenantId || customer.ownerId !== userId) throw Error("CRM task parent unavailable");
      return customer;
    } });
  const query = useQuery({ queryKey: [...pageKey, "list", state, after, includeArchived], enabled: parent.isSuccess,
    retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false }, queryFn: async ({ signal }) => {
      const result = CrmCustomerTaskPageSchema.parse(await request(`${base}/query`, { method: "post", data: { state, after, includeArchived }, signal }));
      if (result.rows.some(row => row.customerId !== customerId || row.state === "pending" && row.assigneeId !== userId)) throw Error("CRM task scope mismatch");
      return result;
    } });
  const history = useQuery({ queryKey: [...pageKey, "history", selected, historyBefore], enabled: Boolean(selected) && parent.isSuccess,
    retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false }, queryFn: async ({ signal }) => {
      const result = CrmCustomerTaskHistorySchema.parse(await request(`${base}/records/${encodeURIComponent(selected!)}/history`, {
        method: "post", data: { before: historyBefore }, signal }));
      if (result.entries.some(row => row.task.customerId !== customerId || row.task.id !== selected)) throw Error("CRM task history mismatch");
      return result;
    } });
  const clear = (reference: Reference) => { clearSettingsReference(storage(), journalKey, reference); if (active.current) setJournal(readJournal()); };
  const withLock = async <T,>(work: () => Promise<T>) => {
    setBusy(true); setFailure(false);
    try {
      if (!navigator.locks) throw Error("CRM operation lock unavailable");
      return await navigator.locks.request(journalKey, { ifAvailable: true }, async lock => {
        if (!lock || !active.current) throw Error("CRM task operation busy");
        return work();
      });
    } catch (error) { if (active.current) setFailure(true); throw error; }
    finally { if (active.current) setBusy(false); }
  };
  const confirm = async (receipt: CrmCustomerTaskReceipt, reference: Reference) => {
    if (receipt.operationId !== reference.operationId || receipt.customerId !== customerId) throw Error("CRM task receipt mismatch");
    if (!active.current) return receipt;
    clear(reference); setConfirmed(receipt); setDraft(undefined); setAfter(undefined); setSelected(receipt.taskId); setHistoryBefore(undefined);
    await client.invalidateQueries({ queryKey: pageKey });
    return receipt;
  };
  const save = (values: Values) => withLock(async () => {
    const original = readJournal();
    if (original.blocked || original.pending || !draft || !parent.isSuccess || parent.data.archived) throw Error("CRM task cannot be dispatched");
    const reference = { operationId: crypto.randomUUID() };
    const scheduling = draft.action === "create" || draft.action === "reschedule";
    if (scheduling && !draftZone) throw Error("CRM task schedule is unavailable");
    const scheduleTime = (value: string, prior?: string) => taskTimeFromZone(value, draftZone!, prior);
    const previous = draft.action === "reschedule" ? draft.task : undefined;
    const dueAt = scheduling ? scheduleTime(values.dueAt, previous?.dueAt) : undefined;
    const remindAt = scheduling && values.remindAt ? scheduleTime(values.remindAt, previous?.remindAt) : undefined;
    if (remindAt && dueAt && remindAt > dueAt) throw Error("CRM task reminder is after deadline");
    const reminder = remindAt === undefined ? {} : { remindAt };
    const command = draft.action === "create" ? CreateCrmCustomerTaskSchema.parse({ operationId: reference.operationId, title: values.title, dueAt, ...reminder })
      : ChangeCrmCustomerTaskSchema.parse({ operationId: reference.operationId, expectedRevision: draft.task.revision,
        action: draft.action, reason: values.reason, ...(scheduling ? { title: values.title, dueAt, ...reminder } : {}) });
    const path = draft.action === "create" ? base : `${base}/records/${encodeURIComponent(draft.task.id)}/${draft.action === "reschedule" ? "change" : "resolve"}`;
    const expectedAction = draft.action === "create" ? "created" : draft.action === "reschedule" ? "rescheduled" : draft.action === "complete" ? "completed" : "cancelled";
    retainSettingsReference(storage(), journalKey, reference); setJournal(readJournal()); setConfirmed(undefined);
    let result: CrmCustomerTaskReceipt;
    try {
      result = CrmCustomerTaskReceiptSchema.parse(await request(path, { method: "post", data: command, retryAuthentication: false }));
      if (result.action !== expectedAction || draft.action !== "create" && result.taskId !== draft.task.id) throw Error("CRM task result mismatch");
    } catch (error) { if (rejected(error) && active.current) clear(reference); throw error; }
    return confirm(result, reference);
  });
  const disabled = busy || journal.blocked || Boolean(journal.pending) || !parent.data || parent.isError || parent.data.archived;
  const draftPermission = draft?.action === "create" ? "create" : draft?.action === "reschedule" ? "update" : "process";
  const editor = useCoreForm({ form, onSave: save, permissions: [{ resource: "task", action: draftPermission }], disabled });
  useEffect(() => { if (confirmed && !draft && !editor.busy) { form.resetFields(); editor.markClean(); } }, [confirmed, draft, editor.busy, form]);
  const begin = (value: Draft) => {
    const zone = schedule.data?.timeZone;
    if ((value.action === "create" || value.action === "reschedule") && (!zone || schedule.isError)) return;
    setDraftZone(zone);
    setConfirmed(undefined); setFailure(false); form.resetFields(); setDraft(value);
    form.setFieldsValue(value.action === "create" ? { title: "", dueAt: "", remindAt: "", reason: "" }
      : { title: value.task.title, dueAt: zone ? taskWallTime(value.task.dueAt, zone) : "",
        remindAt: zone && value.task.remindAt ? taskWallTime(value.task.remindAt, zone) : "", reason: "" });
    editor.markClean();
  };
  const reload = async () => { setJournal(readJournal()); await schedule.refetch(); await parent.refetch(); await query.refetch(); if (selected) await history.refetch(); };
  const reconcile = () => withLock(async () => {
    const reference = readJournal().pending;
    if (!reference) throw Error("CRM original task reference unavailable");
    const result = CrmCustomerTaskReceiptLookupSchema.parse(await request(`${base}/operations/${encodeURIComponent(reference.operationId)}`, { retryAuthentication: false }));
    if (result.status !== "recorded") throw Error("CRM original task result unavailable");
    return confirm(result.receipt, reference);
  });
  const actions: CoreAdminPageAction<Values>[] = [
    { id: "back", kind: "navigate", label: text("客户资料", "Customer"), to: { coreId: CRM_CORE_ID, pageId: "customer-detail", params: { customerId } } },
    { id: "reload", kind: "command", intent: "review", label: text("重新读取", "Reload"), disabled: busy || editor.busy || Boolean(draft), execute: reload }
  ];
  if (journal.pending) actions.push({ id: "reconcile", kind: "command", intent: "review", emphasis: "primary", label: text("核对原操作", "Read original operation"), disabled: busy, execute: reconcile });
  else if (draft) {
    actions.push({ id: "save", kind: "save", emphasis: "primary", label: draft.action === "create" ? text("保存待办", "Save task")
      : draft.action === "reschedule" ? text("保存改期", "Save changes") : draft.action === "complete" ? text("记录已完成", "Record completion") : text("确认取消", "Confirm cancellation"),
      form, onSave: editor.submit, disabled: disabled || editor.busy });
    actions.push({ id: "cancel", kind: "command", intent: "review", label: text("取消编辑", "Cancel editing"), disabled: busy || editor.busy,
      confirmation: editor.dirty ? text("放弃未保存的修改？", "Discard unsaved changes?") : undefined,
      execute: async () => { setDraft(undefined); form.resetFields(); editor.markClean(); } });
  } else if (can("create") && can("process")) actions.push({ id: "create", kind: "command", intent: "review", emphasis: "primary", label: text("新建待办", "New task"),
    disabled: disabled || !schedule.isSuccess,
    execute: async () => begin({ action: "create" }) });
  return <Form form={form} layout="vertical" {...editor.formProps}>
    <UnsavedChangesGuard dirty={editor.dirty || Boolean(journal.pending)} busy={busy || editor.busy} />
    <CorePage<Values> summary={parent.data?.name} actions={actions}>
      {schedule.isError && <Alert type="warning" title={text("排期时区暂不可用", "Scheduling time zone is unavailable")} />}
      {journal.blocked && <Alert type="error" title={text("无法保存原操作编号，已暂停提交", "Operation reference storage is unavailable; submission is paused")} />}
      {journal.pending && <Alert type="warning" title={text("待办结果待核对", "Task result needs confirmation")} description={journal.pending.operationId} />}
      {(failure || Boolean(editor.error)) && <Alert type="warning" title={text("操作未确认，请检查输入、权限或核对原操作", "Check input, access or the original operation")} />}
      {confirmed && <Alert type="success" title={`${actionName(confirmed.action)}${text("已确认", " confirmed")}`} />}
      <QueryState loading={parent.isPending} error={parent.error} onRetry={reload}>
        {parent.data?.archived && <Alert type="info" title={text("客户已归档，待办只读", "Archived customer tasks are read-only")} />}
        {parent.data?.archived && <Button disabled={busy || Boolean(draft) || includeArchived} onClick={() => { setIncludeArchived(true); setAfter(undefined); }}>
          {text("读取归档待办", "Read archived tasks")}</Button>}
        <QueryState loading={query.isPending} error={query.error} onRetry={() => query.refetch()}>
          <ListSection title={text("客户待办", "Customer tasks")}>
            <ListFilterBar><Select<State> aria-label={text("待办状态", "Task status")} value={state} disabled={busy || Boolean(draft)}
              options={[{ value: "all", label: text("全部待办", "All tasks") }, { value: "pending", label: text("待处理", "Pending") },
                { value: "completed", label: text("已完成", "Completed") }, { value: "cancelled", label: text("已取消", "Cancelled") }]}
              onChange={value => { setState(value); setAfter(undefined); }} /></ListFilterBar>
            <Table<CrmCustomerTask> rowKey="id" dataSource={query.data?.rows ?? []} pagination={false}
            columns={[
              { title: text("下一步行动", "Next action"), render: (_, row) => <DataTableText primary={row.title} secondary={row.resolution?.note} /> },
              { title: text("截止时间", "Due"), render: (_, row) => at(row.dueAt) },
              { title: text("状态", "Status"), render: (_, row) => {
                const overdue = row.state === "pending" && Boolean(query.data?.asOf && row.dueAt < query.data.asOf);
                return <DataTableStatus tone={row.state === "completed" ? "success" : overdue ? "warning" : "neutral"}>
                  {row.state === "completed" ? text("已完成", "Completed") : row.state === "cancelled" ? text("已取消", "Cancelled") : overdue ? text("已逾期", "Overdue") : text("待处理", "Pending")}
                </DataTableStatus>;
              } },
              { title: text("操作", "Actions"), render: (_, row) => <>
                <Button disabled={busy || Boolean(draft)} onClick={() => { setSelected(row.id); setHistoryBefore(undefined); }}>{text("历史", "History")}</Button>
                {row.state === "pending" && !parent.data?.archived && <>
                  {can("update") && <Button disabled={disabled || !schedule.isSuccess || Boolean(draft) || query.isFetching} onClick={() => begin({ action: "reschedule", task: row })}>{text("修改与改期", "Edit")}</Button>}
                  {can("process") && <>
                    <Button disabled={disabled || Boolean(draft) || query.isFetching} onClick={() => begin({ action: "complete", task: row })}>{text("记录完成", "Complete")}</Button>
                    <Button disabled={disabled || Boolean(draft) || query.isFetching} onClick={() => begin({ action: "cancel", task: row })}>{text("取消待办", "Cancel task")}</Button>
                  </>}
                </>}
              </> }
            ]} /></ListSection>
          {after && <Button disabled={busy || Boolean(draft)} onClick={() => setAfter(undefined)}>{text("第一页", "First page")}</Button>}
          {query.data?.next && <Button disabled={busy || Boolean(draft)} onClick={() => setAfter(query.data?.next)}>{text("下一页", "Next page")}</Button>}
        </QueryState>
      </QueryState>
      {draft && <FormSection title={draft.action === "create" ? text("安排下一步行动", "Plan the next action")
        : draft.action === "reschedule" ? text("修改待办", "Edit task") : draft.action === "complete" ? text("记录实际完成", "Record completion") : text("取消待办", "Cancel task")}>
        {(draft.action === "create" || draft.action === "reschedule") && <>
          <Form.Item name="title" label={text("下一步行动", "Next action")} rules={[{ required: true, whitespace: true, max: 160 }]}>
            <Input maxLength={160} disabled={disabled || editor.busy} /></Form.Item>
          <Form.Item name="dueAt" label={`${text("截止时间", "Due at")} (${draftZone})`} rules={[{ required: true },
            { validator: async (_, value: string) => { try { taskTimeFromZone(value, draftZone!); }
              catch { throw Error(text("请输入有效截止时间", "Enter a valid deadline")); } } }]}>
            <Input type="datetime-local" step="0.001" disabled={disabled || editor.busy} /></Form.Item>
          <Form.Item name="remindAt" label={text("提醒时间（选填，默认在截止时提醒）", "Remind at (optional, defaults to the deadline)")}
            dependencies={["dueAt"]} rules={[{ validator: async (_, value: string | undefined) => {
              if (!value) return;
              const previous = draft.action === "reschedule" ? draft.task : undefined;
              try { if (taskTimeFromZone(value, draftZone!, previous?.remindAt) >
                taskTimeFromZone(form.getFieldValue("dueAt"), draftZone!, previous?.dueAt)) throw Error(); }
              catch { throw Error(text("提醒时间须有效且不晚于截止时间", "Enter a valid time at or before the deadline")); }
            } }]}>
            <Input type="datetime-local" step="0.001" disabled={disabled || editor.busy} /></Form.Item>
        </>}
        {draft.action !== "create" && <Form.Item name="reason" label={draft.action === "complete" ? text("实际完成情况", "Completion note")
          : draft.action === "cancel" ? text("取消原因", "Cancellation reason") : text("修改原因", "Change reason")} rules={[{ required: true, whitespace: true, max: 240 }]}>
          <Input maxLength={240} disabled={disabled || editor.busy} /></Form.Item>}
      </FormSection>}
      {selected && <QueryState loading={history.isPending} error={history.error} onRetry={() => history.refetch()}>
        <ListSection title={text("待办历史", "Task history")}><Table<CrmCustomerTaskVersion> rowKey={row => String(row.task.revision)} dataSource={history.data?.entries ?? []} pagination={false}
          columns={[
            { title: text("修订", "Revision"), render: (_, row) => row.task.revision },
            { title: text("变动", "Change"), render: (_, row) => actionName(row.action) },
            { title: text("行动", "Action"), render: (_, row) => row.task.title },
            { title: text("当时截止时间", "Deadline"), render: (_, row) => at(row.task.dueAt) },
            { title: text("原因", "Reason"), dataIndex: "reason" },
            { title: text("登记时间", "Recorded"), render: (_, row) => at(row.at) },
            { title: text("记录人", "Recorded by"), dataIndex: "actorId" }
          ]} /></ListSection>
        {historyBefore && <Button disabled={busy || Boolean(draft)} onClick={() => setHistoryBefore(undefined)}>{text("最新版本", "Latest versions")}</Button>}
        {history.data?.next && <Button disabled={busy || Boolean(draft)} onClick={() => setHistoryBefore(history.data?.next)}>{text("更早版本", "Earlier versions")}</Button>}
      </QueryState>}
    </CorePage>
  </Form>;
}
export function crmCustomerTaskPages(): CoreAdminContribution<ComponentType>["pages"] {
  return [{ id: "customer-tasks", path: "/customers/:customerId/tasks", title: { default: "客户待办", translations: { "en-US": "Customer tasks" } },
    permissions, component: CrmCustomerTasksPage }];
}
