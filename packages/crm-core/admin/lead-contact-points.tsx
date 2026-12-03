/** 线索本人联系点与依据页面。复用公共会话、表单、表格和原操作核对，不派发消息。 */
import { useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CoreAdminContribution } from "@rental-os/core-contracts";
import { CoreList, CorePage, UnsavedChangesGuard, useCoreForm, useCorePageHost, useCoreRequest, useLocale } from "@rental-os/platform-admin/core";
import { useAdminSession } from "@rental-os/platform-admin/runtime";
import { ActionButton, Alert, Button, ConfirmAction, DataTableText, Form, FormSection, Input, ListSection,
  QueryState, SaveButton, Select, Table } from "@rental-os/platform-admin/ui";
import { CRM_CORE_ID, CrmIdSchema, ChangeCrmLeadContactPointSchema, CreateCrmLeadContactPointSchema,
  CrmContactBasisQuerySchema, CrmContactBasisSchema, CrmLeadContactPointHistorySchema, CrmLeadContactPointPageSchema,
  CrmLeadOptionsSchema, CrmLeadSchema, type CrmLead, type CrmLeadContactPoint, type CrmContactPreference } from "@rental-os/crm-core/contracts";
import { taskTimeFromZone, taskWallTime } from "./task-schedule-time";
import { LeadOperationNotice, useLeadContactPointOperation } from "./lead-operation";

const readPermissions = [{ resource: "lead", action: "read" }, { resource: "lead-contact-point", action: "read" }];
const labels = {
  email: ["邮件", "Email"], phone: ["电话", "Phone"], call: ["电话", "Call"], sms: ["短信", "SMS"],
  sales_follow_up: ["销售跟进", "Sales follow-up"], service: ["服务", "Service"], marketing: ["营销", "Marketing"],
  unknown: ["未知", "Unknown"], allowed: ["允许", "Allowed"], denied: ["拒绝或暂停", "Declined or on hold"],
  relationship: ["仅此线索", "This lead"], destination: ["该联系方式", "This destination"], unresolved: ["范围待核定", "Scope needs review"]
} as const;
function useText() { const { locale } = useLocale(); return (zh: string, en: string) => locale === "en-US" ? en : zh; }
type Mode = { action: "create" } | { action: "preference"; point: CrmLeadContactPoint }
  | { action: "basis"; point: CrmLeadContactPoint } | { action: "history"; point: CrmLeadContactPoint };
type Fields = { kind: "email" | "phone"; value: string; source: string; channel: CrmContactPreference["channel"];
  purpose: CrmContactPreference["purpose"]; decision: CrmContactPreference["decision"]; scope: CrmContactPreference["scope"]; observedAt: string };
type Operation = ReturnType<typeof useLeadContactPointOperation>;
function PointEditor({ mode, operation, lead, timeZone, disabled, onCancel, onBasis }: { mode: Exclude<Mode, { action: "history" }>;
  operation: Operation; lead: CrmLead; timeZone: string; disabled: boolean; onCancel(): void;
  onBasis(pointId: string, channel: Fields["channel"], purpose: Fields["purpose"], decision: CrmContactPreference["decision"]): void }) {
  const host = useCorePageHost(), { request } = useCoreRequest(), text = useText(), [form] = Form.useForm<Fields>();
  const decision = Form.useWatch("decision", form), label = (key: keyof typeof labels) => text(labels[key][0], labels[key][1]);
  const permission = mode.action === "basis" ? "read" : mode.action === "create" ? "create" : "update";
  const active = !lead.archived && ["new", "following"].includes(lead.state);
  const blocked = disabled || operation.locked || mode.action === "create" && !active || mode.action !== "basis" && lead.state === "converted";
  const canWide = host.canAccess(CRM_CORE_ID, [{ resource: "lead-contact-point", action: "scope-denial" }]);
  const editor = useCoreForm({ form, disabled: blocked,
    permissions: [...readPermissions, { resource: "lead-contact-point", action: permission },
      ...(permission === "read" ? [] : [{ resource: "lead", action: "update" }])], onSave: async values => {
      if (blocked) throw Error("CRM lead contact point unavailable");
      const base = `/leads/${encodeURIComponent(lead.id)}/contact-points`;
      if (mode.action === "basis") {
        const input = CrmContactBasisQuerySchema.omit({ contactId: true }).parse({ channel: values.channel, purpose: values.purpose });
        const result = CrmContactBasisSchema.parse(await request(`${base}/${encodeURIComponent(mode.point.id)}/basis`, { method: "post", data: input, retryAuthentication: false }));
        onBasis(mode.point.id, input.channel, input.purpose, result.decision); return result;
      }
      if (mode.action === "create") return operation.dispatch(base, "created", operationId =>
        CreateCrmLeadContactPointSchema.parse({ operationId, kind: values.kind, value: values.value, source: values.source }));
      return operation.dispatch(`${base}/${encodeURIComponent(mode.point.id)}/change`, "preference_recorded", operationId =>
        ChangeCrmLeadContactPointSchema.parse({ operationId, action: "preference", expectedRevision: mode.point.revision,
          evidence: { channel: values.channel, purpose: values.purpose, decision: values.decision,
            scope: values.decision === "denied" ? values.scope : "relationship", source: values.source,
            observedAt: taskTimeFromZone(values.observedAt, timeZone) } }), mode.point.id);
    } });
  const choices = (keys: readonly (keyof typeof labels)[]) => keys.map(value => ({ value, label: label(value) }));
  return <Form form={form} layout="vertical" initialValues={{ kind: "email", channel: mode.action === "create" || mode.point.kind === "email" ? "email" : "call",
    purpose: "sales_follow_up", decision: active ? "unknown" : "denied", scope: "relationship", observedAt: taskWallTime(new Date().toISOString(), timeZone) }} {...editor.formProps}>
    <UnsavedChangesGuard dirty={editor.dirty || Boolean(operation.journal.pending)} busy={editor.busy || operation.busy} />
    <FormSection title={text(mode.action === "create" ? "录入联系方式" : mode.action === "preference" ? "记录联系依据" : "核查当前联系依据", "Contact details and basis")}>
      {mode.action === "create" ? <>
        <Form.Item name="kind" label={text("联系方式类型", "Contact type")} rules={[{ required: true }]}><Select options={choices(["email", "phone"])} disabled={editor.busy || blocked} /></Form.Item>
        <Form.Item name="value" label={text("邮箱或含国家代码的电话", "Email or phone with country code")} rules={[{ required: true, whitespace: true, max: 254 }]}><Input maxLength={254} disabled={editor.busy || blocked} /></Form.Item>
      </> : <>
        <Form.Item name="channel" label={text("渠道", "Channel")} rules={[{ required: true }]}><Select options={choices(mode.point.kind === "email" ? ["email"] : ["call", "sms"])} disabled={editor.busy || blocked} /></Form.Item>
        <Form.Item name="purpose" label={text("用途", "Purpose")} rules={[{ required: true }]}><Select options={choices(["sales_follow_up", "service", "marketing"])} disabled={editor.busy || blocked} /></Form.Item>
      </>}
      {mode.action === "preference" && <>
        <Form.Item name="decision" label={text("联系依据", "Contact basis")} rules={[{ required: true }]}><Select options={choices(active && !mode.point.retiredAt ? ["unknown", "allowed", "denied"] : ["denied"])} disabled={editor.busy || blocked} /></Form.Item>
        {decision === "denied" && <Form.Item name="scope" label={text("证据适用范围", "Evidence scope")} rules={[{ required: true }]}><Select options={choices(canWide ? ["relationship", "destination", "unresolved"] : ["relationship"])} disabled={editor.busy || blocked} /></Form.Item>}
        <Form.Item name="observedAt" label={`${text("实际发生时间", "Observed at")} (${timeZone})`} rules={[{ required: true }]}><Input type="datetime-local" step="0.001" disabled={editor.busy || blocked} /></Form.Item>
      </>}
      {mode.action !== "basis" && <Form.Item name="source" label={text("资料或证据来源", "Information or evidence source")} rules={[{ required: true, whitespace: true, max: 240 }]}><Input.TextArea maxLength={240} disabled={editor.busy || blocked} /></Form.Item>}
      <SaveButton label={text(mode.action === "basis" ? "核查依据" : "保存", mode.action === "basis" ? "Check basis" : "Save")} form={form} onSave={editor.submit} disabled={blocked || editor.busy} />
      <ConfirmAction label={text("取消填写", "Cancel editing")} prompt={text("放弃当前未保存填写？", "Discard the unsaved input?")} disabled={editor.busy || operation.busy} onConfirm={async () => onCancel()} />
    </FormSection>
  </Form>;
}
function PointHistory({ leadId, pointId, timeZone }: { leadId: string; pointId: string; timeZone: string }) {
  const { request, queryKey } = useCoreRequest(), text = useText(), [before, setBefore] = useState<number>();
  const query = useQuery({ queryKey: [...queryKey, "lead-point-history", leadId, pointId, before], retry: false, refetchOnWindowFocus: false,
    meta: { liveRefresh: false }, queryFn: async ({ signal }) => CrmLeadContactPointHistorySchema.parse(await request(
      `/leads/${encodeURIComponent(leadId)}/contact-points/${encodeURIComponent(pointId)}/history`, { method: "post", data: { before, limit: 30 }, signal })) });
  const label = (key: keyof typeof labels) => text(labels[key][0], labels[key][1]);
  return <ListSection title={text("原联系依据", "Original contact evidence")}>
    <QueryState loading={query.isPending || query.isFetching} error={query.error} onRetry={async () => { const result = await query.refetch(); if (result.error) throw result.error; }}>
      {query.data && !query.error && !query.isFetching && <Table<CrmContactPreference> rowKey={row => String(row.revision)} pagination={false} dataSource={query.data.entries} columns={[
        { title: text("修订", "Revision"), dataIndex: "revision" },
        { title: text("渠道与用途", "Channel and purpose"), render: (_, row) => `${label(row.channel)} · ${label(row.purpose)}` },
        { title: text("依据", "Basis"), render: (_, row) => label(row.decision) },
        { title: text("范围", "Scope"), render: (_, row) => label(row.scope) },
        { title: text("来源", "Source"), dataIndex: "source" },
        { title: text("发生时间", "Observed at"), render: (_, row) => taskWallTime(row.observedAt, timeZone).replace("T", " ") }
      ]} />}
    </QueryState>
    {query.data?.next && !query.error && <Button onClick={() => setBefore(query.data?.next)}>{text("更早依据", "Older evidence")}</Button>}
    {before && <Button onClick={() => setBefore(undefined)}>{text("最新依据", "Latest evidence")}</Button>}
  </ListSection>;
}
function Points({ leadId }: { leadId: string }) {
  const host = useCorePageHost(), { user } = useAdminSession(), { request, queryKey } = useCoreRequest(), text = useText();
  const operation = useLeadContactPointOperation(leadId), [mode, setMode] = useState<Mode>();
  const [offset, setOffset] = useState(0), [limit, setLimit] = useState(30), [includeRetired, setIncludeRetired] = useState(false);
  const [basis, setBasis] = useState<{ pointId: string; channel: Fields["channel"]; purpose: Fields["purpose"]; decision: CrmContactPreference["decision"] }>();
  const alive = useRef(false); useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const enabled = !operation.journal.pending && !operation.journal.blocked && !operation.confirmed && !operation.accessDenied;
  const lead = useQuery({ queryKey: [...queryKey, "lead", leadId], enabled, retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false }, queryFn: async ({ signal }) => {
    const row = CrmLeadSchema.parse(await request(`/leads/${encodeURIComponent(leadId)}`, { signal }));
    if (row.id !== leadId || row.ownerId !== user?.id) throw Error("CRM lead contact points outside current ownership"); return row;
  } });
  const options = useQuery({ queryKey: [...queryKey, "lead-options"], enabled, retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false },
    queryFn: async ({ signal }) => CrmLeadOptionsSchema.parse(await request("/lead-options", { signal })) });
  const key = [...queryKey, "lead-contact-points", leadId, includeRetired, offset, limit], base = `/leads/${encodeURIComponent(leadId)}/contact-points`;
  const list = useQuery({ queryKey: key, enabled: enabled && lead.isSuccess && !lead.error && !lead.isFetching, retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false },
    queryFn: async ({ signal }) => { const page = CrmLeadContactPointPageSchema.parse(await request(`${base}/query`, { method: "post", data: { includeRetired, offset, limit }, signal }));
      if (page.rows.some(p => p.leadId !== leadId)) throw Error("CRM lead point mismatch"); return page; } });
  const can = (action: string) => host.canAccess(CRM_CORE_ID, [...readPermissions, { resource: "lead-contact-point", action }, ...(action === "read" ? [] : [{ resource: "lead", action: "update" }])]);
  const active = lead.data && !lead.data.archived && ["new", "following"].includes(lead.data.state);
  const label = (key: keyof typeof labels) => text(labels[key][0], labels[key][1]);
  const open = (next: Mode) => { setBasis(undefined); setMode(next); };
  return <CorePage summary={text("联系方式可先绑定线索；录入地址不代表已获联系许可。", "Contact details can belong to a lead before qualification. Recording an address does not grant permission to contact.")}
    actions={[{ id: "back", kind: "navigate", label: text("线索详情", "Lead details"), to: { coreId: CRM_CORE_ID, pageId: "lead-detail", params: { leadId } } }]}>
    <UnsavedChangesGuard dirty={Boolean(operation.journal.pending)} busy={operation.busy} /><LeadOperationNotice operation={operation} />
    {operation.confirmed && <ActionButton label={text("重新读取联系方式", "Read current contact details")} onAction={async () => {
      setMode(undefined); setBasis(undefined); operation.resetConfirmed(); const result = await lead.refetch(); if (result.error) throw result.error;
      const contacts = await list.refetch(); if (contacts.error) throw contacts.error;
    }} />}
    {enabled && <QueryState loading={lead.isPending || lead.isFetching || options.isPending} error={lead.error || options.error} onRetry={async () => {
      const current = await lead.refetch(); if (current.error) throw current.error; const setting = await options.refetch(); if (setting.error) throw setting.error;
    }}>
      {lead.data && !lead.error && !lead.isFetching && options.data && !options.error && <>
        {active && can("create") && !mode && <Button disabled={operation.locked} onClick={() => open({ action: "create" })}>{text("录入联系方式", "Add contact details")}</Button>}
        <CoreList<CrmLeadContactPoint> query={list} queryKey={key} rowKey="id" pagination={{ offset, limit, onChange: (next, size) => { setOffset(next); setLimit(size); } }} controls={
          <Select value={includeRetired ? "all" : "active"} aria-label={text("联系方式状态", "Contact state")} options={[{ value: "active", label: text("有效联系方式", "Active contacts") }, { value: "all", label: text("含已停用", "Include retired") }]}
            onChange={value => { setIncludeRetired(value === "all"); setOffset(0); }} />
        } columns={[
          { title: text("联系方式", "Contact details"), render: (_, row) => <DataTableText primary={row.value} secondary={`${label(row.kind)} · ${row.source}`} /> },
          { title: text("状态", "State"), render: (_, row) => row.retiredAt ? text("已停用", "Retired") : text("有效", "Active") },
          { title: text("已记录依据", "Recorded basis"), render: (_, row) => row.preferences.length ? row.preferences.map(p => `${label(p.channel)} · ${label(p.purpose)}：${label(p.decision)}`).join("；") : label("unknown") },
          { title: text("操作", "Actions"), render: (_, row) => <>
            <Button disabled={operation.locked || Boolean(mode)} onClick={() => open({ action: "basis", point: row })}>{text("核查依据", "Check basis")}</Button>
            <Button disabled={operation.locked || Boolean(mode)} onClick={() => open({ action: "history", point: row })}>{text("历史依据", "Evidence history")}</Button>
            {can("update") && lead.data?.state !== "converted" && <Button disabled={operation.locked || Boolean(mode)} onClick={() => open({ action: "preference", point: row })}>{text("记录依据", "Record basis")}</Button>}
            {active && !row.retiredAt && can("update") && <ConfirmAction label={text("停用", "Retire")} prompt={text("停用该联系方式并保留原证据？", "Retire this contact detail while retaining original evidence?")} disabled={operation.locked || Boolean(mode)}
              onConfirm={() => operation.dispatch(`${base}/${encodeURIComponent(row.id)}/change`, "retired", operationId => ChangeCrmLeadContactPointSchema.parse({ operationId, action: "retire", expectedRevision: row.revision }), row.id)} />}
          </> }
        ]} />
        {basis && !list.error && !list.isFetching && <Alert type="info" title={`${text("当前判断", "Current basis")}：${label(basis.decision)}`} description={`${label(basis.channel)} · ${label(basis.purpose)}`} />}
        {mode?.action === "history" && <><PointHistory key={mode.point.id} leadId={leadId} pointId={mode.point.id} timeZone={options.data.timeZone} /><Button onClick={() => setMode(undefined)}>{text("关闭历史", "Close history")}</Button></>}
      </>}
    </QueryState>}
    {mode && mode.action !== "history" && !operation.confirmed && !operation.accessDenied && lead.data && !lead.error && options.data && !options.error && <PointEditor
      key={`${mode.action}:${mode.action === "create" ? "new" : `${mode.point.id}:${mode.point.revision}`}`} mode={mode} operation={operation} lead={lead.data}
      timeZone={options.data.timeZone} disabled={Boolean(lead.isFetching || list.isFetching || list.error || options.isFetching)} onCancel={() => setMode(undefined)}
      onBasis={(pointId, channel, purpose, decision) => { if (alive.current) setBasis({ pointId, channel, purpose, decision }); }} />}
  </CorePage>;
}
function LeadContactPointsPage() {
  const host = useCorePageHost(), { tenant, user } = useAdminSession(), text = useText(), id = CrmIdSchema.safeParse(host.params?.leadId);
  if (!id.success || !tenant?.tenantId || !user?.id) return <CorePage><Alert type="error" title={text("当前线索或身份不可用", "Lead or identity is unavailable")} /></CorePage>;
  return <Points key={JSON.stringify([host.lifetimeKey, tenant.tenantId, user.id, id.data])} leadId={id.data} />;
}
export function crmLeadContactPointPages(): CoreAdminContribution<ComponentType>["pages"] {
  return [{ id: "lead-contact-points", path: "/leads/:leadId/contact-points", title: { default: "线索联系方式与偏好", translations: { "en-US": "Lead contact details and preferences" } },
    permissions: readPermissions, component: LeadContactPointsPage }];
}
