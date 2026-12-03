/** 手工活动页面共用原对象权限、修订和原操作。浏览器只保存不透明操作编号，
 * 会话/对象变化卸载整页；未知结果保留原键，确认收据与重新读取分别处理。 */
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CoreAdminContribution } from "@rental-os/core-contracts";
import { Alert, Button, CorePage, Form, Input, QueryState, Select, UnsavedChangesGuard,
  useCoreForm, useCorePageHost, useCoreRequest, useLocale, type CoreAdminPageAction } from "@rental-os/platform-admin/core";
import { DataTableStatus, FormSection, ListSection, RecordFacts, Table } from "@rental-os/platform-admin/ui";
import { useAdminSession } from "@rental-os/platform-admin/runtime";
import { clearSettingsReference, readSettingsReference, retainSettingsReference } from "@rental-os/platform-admin/forms";
import { CRM_CORE_ID, CrmCustomerSchema, CrmLeadSchema, CrmIdSchema, ChangeCrmManualActivitySchema, CreateCrmManualActivitySchema,
  CrmManualActivityScopeSchema, CrmManualActivityPageSchema, CrmManualActivityHistorySchema,
  CrmManualActivityReceiptSchema, CrmManualActivityReceiptLookupSchema, type CrmManualActivity,
  type CrmManualActivityVersion, type CrmManualActivityScope, type CrmManualActivityReceipt } from "@rental-os/crm-core/contracts";
import { CrmOpportunityDetailSchema } from "@rental-os/crm-core/opportunity-contracts";
import { CrmActivityAttachments } from "./activity-attachments";

const readPermissions = [{ resource: "customer", action: "read" }, { resource: "activity", action: "read" }];
const storage = () => { try { return window.localStorage; } catch { return undefined; } };
type Reference = { operationId: string };
type Values = { kind: CrmManualActivity["kind"]; occurredAt: string; summary: string; participantsText?: string; reason: string };
type Draft = { action: "create" } | { action: "correct" | "revoke"; activity: CrmManualActivity };
const sameScope = (left: CrmManualActivityScope, right: CrmManualActivityScope) =>
  left.objectType === right.objectType && left.objectId === right.objectId;
function parseReference(value: unknown): Reference | null {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1 || !("operationId" in value)) return null;
  const parsed = CrmIdSchema.safeParse(value.operationId);
  return parsed.success ? { operationId: parsed.data } : null;
}
function rejected(error: unknown) {
  const response = (error as { response?: { status?: number; data?: { code?: string } } })?.response;
  return response?.status === 400 && response.data?.code === "input_invalid"
    || response?.status === 403 && response.data?.code === "denied"
    || response?.status === 404 && response.data?.code === "not_found"
    || response?.status === 409 && ["revision_conflict", "state_conflict"].includes(response.data?.code ?? "");
}

export function CrmManualActivitiesPage() {
  const host = useCorePageHost(), session = useAdminSession();
  const customer = CrmIdSchema.safeParse(host.params?.customerId);
  const opportunity = CrmIdSchema.optional().safeParse(host.params?.opportunityId);
  if (!customer.success || !opportunity.success || !session.user?.id || !session.tenant?.tenantId)
    return <CorePage><p>活动主关联不可用。</p></CorePage>;
  const scope: CrmManualActivityScope = opportunity.data
    ? { objectType: "opportunity", objectId: opportunity.data } : { objectType: "customer", objectId: customer.data };
  return <ManualActivities key={JSON.stringify([host.lifetimeKey, session.tenant.tenantId, session.user.id, customer.data, scope])}
    scope={scope} customerId={customer.data} tenantId={session.tenant.tenantId} userId={session.user.id} />;
}
export function CrmLeadActivitiesPage() {
  const host = useCorePageHost(), session = useAdminSession(), lead = CrmIdSchema.safeParse(host.params?.leadId);
  if (!lead.success || !session.user?.id || !session.tenant?.tenantId) return <CorePage><p>线索活动入口不可用。</p></CorePage>;
  return <ManualActivities key={JSON.stringify([host.lifetimeKey, session.tenant.tenantId, session.user.id, "lead", lead.data])}
    scope={{ objectType: "lead", objectId: lead.data }} tenantId={session.tenant.tenantId} userId={session.user.id} />;
}

function ManualActivities({ scope, customerId, tenantId, userId }: {
  scope: CrmManualActivityScope; customerId?: string; tenantId: string; userId: string;
}) {
  const host = useCorePageHost(), { request, queryKey } = useCoreRequest(), client = useQueryClient(), { locale } = useLocale();
  const text = (zh: string, en: string) => locale === "en-US" ? en : zh;
  const at = (value: string) => new Date(value).toLocaleString(locale);
  const kindName = (value: CrmManualActivity["kind"]) => value === "call" ? text("电话", "Call")
    : value === "meeting" ? text("会议", "Meeting") : text("沟通", "Communication");
  const actionName = (value: CrmManualActivityReceipt["action"]) => value === "created" ? text("登记", "Recorded")
    : value === "corrected" ? text("修正", "Corrected") : text("撤销", "Revoked");
  const base = `/activities/manual/${scope.objectType}/${encodeURIComponent(scope.objectId)}`;
  const pageKey = [...queryKey, "manual-activities", scope.objectType, scope.objectId, customerId];
  const journalKey = JSON.stringify(["core-operation", tenantId, userId, CRM_CORE_ID, "manual-activity", scope]);
  const readJournal = () => readSettingsReference(storage(), journalKey, parseReference);
  const [journal, setJournal] = useState(readJournal), [busy, setBusy] = useState(false), [failure, setFailure] = useState(false);
  const [draft, setDraft] = useState<Draft>(), [confirmed, setConfirmed] = useState<CrmManualActivityReceipt>();
  const [before, setBefore] = useState<{ occurredAt: string; id: string }>(), [includeRevoked, setIncludeRevoked] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false), [selected, setSelected] = useState<string>(), [historyBefore, setHistoryBefore] = useState<number>();
  const [attachmentOf, setAttachmentOf] = useState<string>();
  const [form] = Form.useForm<Values>(), active = useRef(false);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === null || event.key === journalKey) setJournal(readJournal()); };
    window.addEventListener("storage", sync); return () => window.removeEventListener("storage", sync);
  }, [journalKey]);
  const can = (action: string) => host.canAccess(CRM_CORE_ID, [{ resource: "activity", action }]);
  const canReadAttachments = host.canAccess(CRM_CORE_ID, [{ resource: "attachment", action: "read" }]);
  const context = useQuery({ queryKey: [...pageKey, "parent"], retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false },
    queryFn: async ({ signal }) => {
      if (scope.objectType === "lead") {
        const lead = CrmLeadSchema.parse(await request(`/leads/${encodeURIComponent(scope.objectId)}`, { signal }));
        if (lead.id !== scope.objectId || lead.tenantId !== tenantId || lead.ownerId !== userId) throw Error("CRM activity lead unavailable");
        return { title: lead.name, archived: lead.archived, readOnly: lead.archived || !["new", "following"].includes(lead.state) };
      }
      if (!customerId) throw Error("CRM activity customer unavailable");
      const customer = CrmCustomerSchema.parse(await request(`/customers/${encodeURIComponent(customerId)}`, { signal }));
      if (customer.id !== customerId || customer.tenantId !== tenantId || customer.ownerId !== userId) throw Error("CRM activity parent unavailable");
      if (scope.objectType === "customer") return { title: customer.name, archived: customer.archived, readOnly: customer.archived };
      const detail = CrmOpportunityDetailSchema.parse(await request(`/customers/${encodeURIComponent(customerId)}/opportunities/records/${encodeURIComponent(scope.objectId)}`, { signal }));
      if (detail.opportunity.id !== scope.objectId || detail.opportunity.customerId !== customerId || detail.opportunity.ownerId !== userId)
        throw Error("CRM activity opportunity mismatch");
      return { title: detail.opportunity.title, archived: customer.archived, readOnly: customer.archived };
    } });
  const query = useQuery({ queryKey: [...pageKey, "list", before, includeRevoked, includeArchived], enabled: context.isSuccess,
    retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false }, queryFn: async ({ signal }) => {
      const page = CrmManualActivityPageSchema.parse(await request(`${base}/query`, {
        method: "post", data: { before, includeRevoked, includeArchived, limit: 30 }, signal }));
      if (page.rows.some(row => !sameScope(row.scope, scope))) throw Error("CRM activity scope mismatch");
      return page;
    } });
  const attachmentActivity = !context.isError && !query.isError && canReadAttachments
    ? query.data?.rows.find(row => row.id === attachmentOf) : undefined;
  const history = useQuery({ queryKey: [...pageKey, "history", selected, historyBefore], enabled: Boolean(selected) && context.isSuccess,
    retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false }, queryFn: async ({ signal }) => {
      const page = CrmManualActivityHistorySchema.parse(await request(`${base}/records/${encodeURIComponent(selected!)}/history`, {
        method: "post", data: { before: historyBefore, limit: 30 }, signal }));
      if (page.entries.some(row => row.activity.id !== selected || !sameScope(row.activity.scope, scope))) throw Error("CRM activity history mismatch");
      return page;
    } });
  const clear = (reference: Reference) => { clearSettingsReference(storage(), journalKey, reference); if (active.current) setJournal(readJournal()); };
  const withLock = async <T,>(work: () => Promise<T>) => {
    setBusy(true); setFailure(false);
    try {
      if (!navigator.locks) throw Error("CRM operation lock unavailable");
      return await navigator.locks.request(journalKey, { ifAvailable: true }, async lock => {
        if (!lock || !active.current) throw Error("CRM activity operation busy");
        return work();
      });
    } catch (error) { if (active.current) setFailure(true); throw error; }
    finally { if (active.current) setBusy(false); }
  };
  const confirm = async (receipt: CrmManualActivityReceipt, reference: Reference) => {
    if (receipt.operationId !== reference.operationId || !sameScope(receipt.scope, scope)) throw Error("CRM activity receipt mismatch");
    if (!active.current) return receipt;
    clear(reference); setConfirmed(receipt); setDraft(undefined);
    setBefore(undefined); setSelected(receipt.id); setHistoryBefore(undefined);
    await client.invalidateQueries({ queryKey: pageKey });
    return receipt;
  };
  const save = (values: Values) => withLock(async () => {
    const original = readJournal();
    if (original.blocked || original.pending || !draft || !context.isSuccess || context.data.readOnly) throw Error("CRM activity cannot be dispatched");
    const reference = { operationId: crypto.randomUUID() };
    const command = draft.action === "create" ? CreateCrmManualActivitySchema.parse({ operationId: reference.operationId,
      kind: values.kind, occurredAt: new Date(values.occurredAt).toISOString(), summary: values.summary,
      participants: (values.participantsText ?? "").split(/[,，、\n]/).map(value => value.trim()).filter(Boolean) })
      : ChangeCrmManualActivitySchema.parse({ operationId: reference.operationId, action: draft.action,
        expectedRevision: draft.activity.revision, reason: values.reason, ...(draft.action === "correct" ? { summary: values.summary } : {}) });
    const url = draft.action === "create" ? base : `${base}/records/${encodeURIComponent(draft.activity.id)}/change`;
    retainSettingsReference(storage(), journalKey, reference); setJournal(readJournal()); setConfirmed(undefined);
    let result: CrmManualActivityReceipt;
    try {
      result = CrmManualActivityReceiptSchema.parse(await request(url, { method: "post", data: command, retryAuthentication: false }));
      if (result.action !== (draft.action === "create" ? "created" : draft.action === "correct" ? "corrected" : "revoked")
        || draft.action !== "create" && result.id !== draft.activity.id) throw Error("CRM activity result mismatch");
    } catch (error) { if (rejected(error) && active.current) clear(reference); throw error; }
    // 收据核对之后才清除引用；刷新失败只影响读取，不再派发活动。
    return confirm(result, reference);
  });
  const disabled = busy || journal.blocked || Boolean(journal.pending) || context.isError || context.isFetching || query.isError || !context.data;
  const editor = useCoreForm({ form, onSave: save, permissions: [{ resource: "activity", action: draft?.action === "create" ? "create" : "update" }], disabled });
  useEffect(() => {
    // 保存钩子先核对原表单快照，再清理已经关闭的编辑区，避免把重置误报为未保存输入。
    if (confirmed && !draft && !editor.busy) { form.resetFields(); editor.markClean(); }
  }, [confirmed, draft, editor.busy, form]);
  const reconcile = () => withLock(async () => {
    const reference = readJournal().pending;
    if (!reference) throw Error("CRM original activity reference unavailable");
    const result = CrmManualActivityReceiptLookupSchema.parse(await request(`${base}/operations/${encodeURIComponent(reference.operationId)}`, { retryAuthentication: false }));
    if (result.status !== "recorded") throw Error("CRM original activity result unavailable");
    return confirm(result.receipt, reference);
  });
  const begin = (value: Draft) => {
    form.resetFields(); setConfirmed(undefined); setFailure(false); setDraft(value);
    form.setFieldsValue(value.action === "create" ? { kind: "communication", summary: "", occurredAt: "", participantsText: "", reason: "" }
      : { summary: value.activity.summary, reason: "" });
    editor.markClean();
  };
  const reload = async () => { setJournal(readJournal()); await context.refetch(); await query.refetch(); if (selected) await history.refetch(); };
  const actions: CoreAdminPageAction<Values>[] = [{ id: "back", kind: "navigate", label: text("返回对象", "Back to record"),
    to: { coreId: CRM_CORE_ID, pageId: scope.objectType === "lead" ? "lead-detail" : scope.objectType === "customer" ? "customer-detail" : "customer-opportunity",
      params: scope.objectType === "lead" ? { leadId: scope.objectId }
        : { customerId: customerId!, ...(scope.objectType === "opportunity" ? { opportunityId: scope.objectId } : {}) } } },
    { id: "reload", kind: "command", intent: "review", label: text("重新读取", "Reload"), disabled: busy || editor.busy || Boolean(draft), execute: reload }];
  if (journal.pending) actions.push({ id: "reconcile", kind: "command", intent: "review", emphasis: "primary",
    label: text("核对原操作", "Read original operation"), disabled: busy, execute: reconcile });
  else if (draft) {
    actions.push({ id: "save", kind: "save", emphasis: "primary", label: draft.action === "create" ? text("登记活动", "Record activity")
      : draft.action === "correct" ? text("保存修正", "Save correction") : text("确认撤销", "Confirm revocation"), form, onSave: editor.submit, disabled: disabled || editor.busy });
    actions.push({ id: "cancel", kind: "command", intent: "review", label: text("取消编辑", "Cancel editing"), disabled: busy || editor.busy,
      confirmation: editor.dirty ? text("放弃未保存的修改？", "Discard unsaved changes?") : undefined,
      execute: async () => { setDraft(undefined); form.resetFields(); editor.markClean(); } });
  } else if (can("create")) actions.push({ id: "create", kind: "command", intent: "review", emphasis: "primary",
    label: text("记录活动", "Record activity"), disabled: disabled || context.data?.readOnly, execute: async () => begin({ action: "create" }) });
  return <Form form={form} layout="vertical" {...editor.formProps}>
    <UnsavedChangesGuard dirty={editor.dirty || Boolean(journal.pending)} busy={busy || editor.busy} />
    <CorePage<Values> summary={!context.error && !context.isFetching ? context.data?.title : undefined} actions={actions}>
      {journal.blocked && <Alert type="error" title={text("无法保存原操作编号，已暂停提交", "Operation reference storage is unavailable; submission is paused")} />}
      {journal.pending && <Alert type="warning" title={text("活动结果待核对", "Activity result needs confirmation")} description={journal.pending.operationId} />}
      {(failure || Boolean(editor.error)) && <Alert type="warning" title={text("操作未确认，请检查输入、权限或核对原操作", "Check input, access or the original operation")} />}
      {confirmed && <Alert type="success" title={`${actionName(confirmed.action)}${text("已确认", " confirmed")}`} />}
      <QueryState loading={context.isPending} error={context.error} onRetry={reload}>
        {context.data?.archived && <Alert type="info" title={text("客户已归档，仅可读取历史活动", "The customer is archived; activities are read-only")} />}
        {scope.objectType === "lead" && context.data?.readOnly && !context.data.archived &&
          <Alert type="info" title={text("线索已无效或转化，仅可读取原活动及附件", "This lead is invalid or converted; its activities and attachments are read-only")} />}
        <Select<"active" | "all"> aria-label={text("活动状态", "Activity status")} value={includeRevoked ? "all" : "active"} disabled={busy || Boolean(draft)}
          options={[{ value: "active", label: text("有效活动", "Active activities") }, { value: "all", label: text("包含撤销活动", "Include revoked activities") }]}
          onChange={value => { setIncludeRevoked(value === "all"); setBefore(undefined); }} />
        {context.data?.archived && <Button disabled={busy || Boolean(draft) || includeArchived} onClick={() => { setIncludeArchived(true); setBefore(undefined); }}>
          {text("读取归档历史", "Read archived history")}</Button>}
        <QueryState loading={query.isPending} error={query.error} onRetry={() => query.refetch()}>
          <ListSection title={text("活动记录", "Activities")}><Table<CrmManualActivity> rowKey="id" dataSource={query.data?.rows ?? []} pagination={false} columns={[
            { title: text("类型", "Type"), render: (_, row) => kindName(row.kind) },
            { title: text("发生时间", "Occurred"), render: (_, row) => at(row.occurredAt) },
            { title: text("沟通摘要", "Summary"), dataIndex: "summary" },
            { title: text("参与者", "Participants"), render: (_, row) => row.participants.join("、") || "—" },
            { title: text("状态", "Status"), render: (_, row) => <DataTableStatus tone={row.revoked ? "neutral" : "success"}>{row.revoked ? text("已撤销", "Revoked") : text("有效", "Active")}</DataTableStatus> },
            { title: text("操作", "Actions"), render: (_, row) => <>
              <Button disabled={busy || Boolean(draft)} onClick={() => { setSelected(row.id); setHistoryBefore(undefined); }}>{text("版本历史", "History")}</Button>
              {canReadAttachments && <Button disabled={busy || Boolean(draft) || query.isFetching}
                onClick={() => setAttachmentOf(row.id)}>{text("附件", "Attachments")}</Button>}
              {!row.revoked && !context.data?.readOnly && can("update") && <>
                <Button disabled={disabled || Boolean(draft) || query.isFetching} onClick={() => begin({ action: "correct", activity: row })}>{text("修正摘要", "Correct summary")}</Button>
                <Button disabled={disabled || Boolean(draft) || query.isFetching} onClick={() => begin({ action: "revoke", activity: row })}>{text("撤销", "Revoke")}</Button>
              </>}
            </> }
          ]} /></ListSection>
          {before && <Button disabled={busy || Boolean(draft)} onClick={() => setBefore(undefined)}>{text("第一页", "First page")}</Button>}
          {query.data?.next && <Button disabled={busy || Boolean(draft)} onClick={() => setBefore(query.data?.next)}>{text("更早活动", "Earlier activities")}</Button>}
        </QueryState>
      </QueryState>
      {attachmentActivity && !draft && <CrmActivityAttachments key={attachmentActivity.id} activityId={attachmentActivity.id}
        tenantId={tenantId} userId={userId} readOnly={Boolean(attachmentActivity.revoked || context.data?.readOnly)}
        close={() => setAttachmentOf(undefined)} />}
      {draft && <FormSection title={draft.action === "create" ? text("登记已发生的活动", "Record an activity") : draft.action === "correct" ? text("修正活动摘要", "Correct summary") : text("撤销活动", "Revoke activity")}>
        {draft.action === "create" && <>
          <Form.Item name="kind" label={text("活动类型", "Type")} rules={[{ required: true }]}><Select disabled={disabled || editor.busy}
            options={["call", "meeting", "communication"].map(value => ({ value, label: kindName(value as CrmManualActivity["kind"]) }))} /></Form.Item>
          <Form.Item name="occurredAt" label={text("发生时间（本机时区）", "Occurred at (your local time)")} rules={[{ required: true },
            { validator: async (_, value: string) => { const time = new Date(value); if (!Number.isFinite(time.valueOf()) || time > new Date()) throw Error(text("请输入已发生的时间", "Enter a time in the past")); } }]}>
            <Input type="datetime-local" disabled={disabled || editor.busy} /></Form.Item>
          <Form.Item name="participantsText" label={text("参与者（逗号分隔）", "Participants (comma-separated)")}><Input maxLength={2420} disabled={disabled || editor.busy} /></Form.Item>
        </>}
        {draft.action !== "revoke" && <Form.Item name="summary" label={text("沟通摘要", "Summary")} rules={[{ required: true, whitespace: true, max: 1000 }]}>
          <Input maxLength={1000} disabled={disabled || editor.busy} /></Form.Item>}
        {draft.action !== "create" && <Form.Item name="reason" label={text("修改原因", "Reason")} rules={[{ required: true, whitespace: true, max: 240 }]}>
          <Input maxLength={240} disabled={disabled || editor.busy} /></Form.Item>}
      </FormSection>}
      {selected && <QueryState loading={history.isPending} error={history.error} onRetry={() => history.refetch()}>
        <ListSection title={text("版本历史", "Version history")}><Table<CrmManualActivityVersion> rowKey={row => String(row.activity.revision)} dataSource={history.data?.entries ?? []} pagination={false} columns={[
          { title: text("版本", "Revision"), render: (_, row) => row.activity.revision },
          { title: text("变动", "Change"), render: (_, row) => actionName(row.action) },
          { title: text("摘要", "Summary"), render: (_, row) => row.activity.summary },
          { title: text("原因", "Reason"), dataIndex: "reason" },
          { title: text("登记时间", "Recorded at"), render: (_, row) => at(row.at) },
          { title: text("记录人", "Recorded by"), dataIndex: "actorId" }
        ]} /></ListSection>
        {history.data?.entries[0] && <RecordFacts items={[
          { key: "occurred", label: text("活动发生时间", "Activity occurred"), value: at(history.data.entries[0].activity.occurredAt) },
          { key: "recorded", label: text("首次登记时间", "First recorded"), value: at(history.data.entries[0].activity.recordedAt) }
        ]} />}
        {historyBefore && <Button disabled={busy || Boolean(draft)} onClick={() => setHistoryBefore(undefined)}>{text("最新版本", "Latest versions")}</Button>}
        {history.data?.next && <Button disabled={busy || Boolean(draft)} onClick={() => setHistoryBefore(history.data?.next)}>{text("更早版本", "Earlier versions")}</Button>}
      </QueryState>}
    </CorePage>
  </Form>;
}

export function crmManualActivityPages(): CoreAdminContribution<ComponentType>["pages"] {
  return [{ id: "customer-activities", path: "/customers/:customerId/activities", title: { default: "客户活动", translations: { "en-US": "Customer activities" } },
    permissions: readPermissions, component: CrmManualActivitiesPage },
  { id: "opportunity-activities", path: "/customers/:customerId/opportunities/:opportunityId/activities", title: { default: "商机活动", translations: { "en-US": "Opportunity activities" } },
    permissions: [...readPermissions, { resource: "opportunity", action: "read" }], component: CrmManualActivitiesPage },
  { id: "lead-activities", path: "/leads/:leadId/activities", title: { default: "线索活动", translations: { "en-US": "Lead activities" } },
    permissions: [{ resource: "lead", action: "read" }, { resource: "activity", action: "read" }], component: CrmLeadActivitiesPage }];
}
