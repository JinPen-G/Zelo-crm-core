/** 客户与企业联系人共用的联系方式页面，按注册路由绑定关系。 */
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CoreAdminContribution } from "@rental-os/core-contracts";
import { Alert, Button, CoreList, CorePage, Form, Input, Select, UnsavedChangesGuard,
  useCoreForm, useCorePageHost, useCoreRequest, useLocale, type CoreAdminPageAction } from "@rental-os/platform-admin/core";
import { FormSection } from "@rental-os/platform-admin/ui";
import { useAdminSession } from "@rental-os/platform-admin/runtime";
import { clearSettingsReference, readSettingsReference, retainSettingsReference } from "@rental-os/platform-admin/forms";
import { CRM_CORE_ID, ChangeCrmContactPointSchema, CreateCrmContactPointSchema, CrmContactBasisSchema, CrmContactBasisQuerySchema,
  CrmContactPointPageSchema, CrmContactPointReceiptLookupSchema, CrmContactPointReceiptSchema, CrmIdSchema,
  type CrmContactPoint, type CrmContactPointReceipt, type CrmContactPreference } from "@rental-os/crm-core/contracts";

export const contactPointPermissions = (contact: boolean) => [
  { resource: "customer", action: "read" }, { resource: "contact-point", action: "read" },
  ...(contact ? [{ resource: "contact", action: "read" }] : [])
];
type Reference = { operationId: string };
type Fields = { kind?: "email" | "phone"; value?: string; source?: string; channel?: CrmContactPreference["channel"];
  purpose?: CrmContactPreference["purpose"]; decision?: CrmContactPreference["decision"]; scope?: CrmContactPreference["scope"]; observedAt?: string };
type Editor = { action: "create" } | { action: "preference" | "retire" | "basis"; point: CrmContactPoint };
const sources = () => { try { return window.localStorage; } catch { return undefined; } };
const parseReference = (value: unknown): Reference | null => {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1 || !("operationId" in value)) return null;
  const id = CrmIdSchema.safeParse(value.operationId);
  return id.success ? { operationId: id.data } : null;
};
function rejected(error: unknown) {
  const response = (error as { response?: { status?: number; data?: { code?: string } } } | undefined)?.response;
  const code = response?.data?.code;
  return response?.status === 400 && code === "input_invalid"
    || response?.status === 403 && code === "denied"
    || response?.status === 404 && code === "not_found"
    || response?.status === 409 && ["revision_conflict", "state_conflict"].includes(code ?? "");
}
const labels = {
  email: ["电子邮件", "Email"], phone: ["电话号码", "Phone number"], call: ["电话", "Call"], sms: ["短信", "SMS"],
  sales_follow_up: ["销售跟进", "Sales follow-up"], service: ["服务", "Service"], marketing: ["营销", "Marketing"],
  allowed: ["允许", "Allowed"], denied: ["拒绝或暂停", "Declined or on hold"], unknown: ["未知", "Unknown"],
  relationship: ["仅当前关系", "This relationship"], destination: ["该联系方式", "This destination"],
  unresolved: ["范围待核定", "Scope needs review"]
} as const;

function CrmContactPointsPage() {
  const host = useCorePageHost(), { user, tenant } = useAdminSession(), { locale } = useLocale();
  const customerId = CrmIdSchema.safeParse(host.params?.customerId), contactId = CrmIdSchema.optional().safeParse(host.params?.contactId);
  if (!customerId.success || !contactId.success || !user?.id || !tenant?.tenantId) return <CorePage>
    <Alert type="error" title={locale === "en-US" ? "Relationship is unavailable" : "当前关系不可用"} />
  </CorePage>;
  return <Points key={JSON.stringify([host.lifetimeKey, tenant.tenantId, user.id, customerId.data, contactId.data])}
    customerId={customerId.data} contactId={contactId.data} tenantId={tenant.tenantId} userId={user.id} />;
}

function Points({ customerId, contactId, tenantId, userId }: { customerId: string; contactId?: string; tenantId: string; userId: string }) {
  const host = useCorePageHost(), { request, queryKey } = useCoreRequest(), client = useQueryClient(), { locale } = useLocale();
  const t = (zh: string, en: string) => locale === "en-US" ? en : zh;
  const label = (value: keyof typeof labels) => t(labels[value][0], labels[value][1]);
  const options = (values: readonly (keyof typeof labels)[]) => values.map(value => ({ value, label: label(value) }));
  const [form] = Form.useForm<Fields>(), mounted = useRef(false);
  const [offset, setOffset] = useState(0), [limit, setLimit] = useState(30), [includeRetired, setIncludeRetired] = useState(false);
  const [mode, setMode] = useState<Editor>(), [checking, setChecking] = useState(false);
  const [failure, setFailure] = useState(false), [saved, setSaved] = useState(false);
  const [basis, setBasis] = useState<{ channel: CrmContactPreference["channel"]; purpose: CrmContactPreference["purpose"];
    decision: CrmContactPreference["decision"] }>();
  const journalKey = JSON.stringify(["core-operation", tenantId, userId, CRM_CORE_ID, "contact-point", customerId, contactId]);
  const [journal, setJournal] = useState(() => readSettingsReference(sources(), journalKey, parseReference));
  const relation = contactId ? { contactId } : {};
  const base = `/customers/${encodeURIComponent(customerId)}/contact-points`;
  const listKey = [...queryKey, "contact-points", customerId, contactId];
  const key = [...listKey, includeRetired, offset, limit];
  const list = useQuery({ queryKey: key, queryFn: async ({ signal }) => {
    const result = CrmContactPointPageSchema.parse(await request(`${base}/query`, {
      method: "post", data: { ...relation, includeRetired, offset, limit }, signal, retryAuthentication: false
    }));
    if (result.rows.some(row => row.customerId !== customerId || row.contactId !== contactId)) throw new Error("CRM relationship scope mismatch");
    return result;
  }, retry: false });

  const loadJournal = () => {
    const result = readSettingsReference(sources(), journalKey, parseReference);
    if (mounted.current) setJournal(result);
    return result;
  };
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => { if (event.key === journalKey || event.key === null) loadJournal(); };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [journalKey]);
  const clear = (reference: Reference) => { clearSettingsReference(sources(), journalKey, reference); loadJournal(); };
  const finish = async (receipt: CrmContactPointReceipt, reference: Reference) => {
    if (receipt.operationId !== reference.operationId || receipt.customerId !== customerId || receipt.contactId !== contactId)
      throw new Error("CRM contact point receipt mismatch");
    clear(reference);
    if (!mounted.current) return;
    editor.markClean(); form.resetFields(); setMode(undefined); setSaved(true);
    await client.invalidateQueries({ queryKey: listKey });
  };
  const permission = (action: "read" | "create" | "update") => [...contactPointPermissions(Boolean(contactId)),
    ...(action === "read" ? [] : [{ resource: "contact-point", action }])];
  const action = mode?.action === "basis" ? "read" : mode?.action === "create" ? "create" : "update";
  const canScopeDenial = host.canAccess(CRM_CORE_ID, [{ resource: "contact-point", action: "scope-denial" }]);
  const blocked = Boolean(list.isPending || list.error || checking || journal.pending || journal.blocked || !host.canAccess(CRM_CORE_ID, permission(action)));
  const save = async (fields: Fields) => {
    if (!mode || blocked) throw new Error("CRM contact point action unavailable");
    const url = mode.action === "create" ? base : `${base}/${encodeURIComponent(mode.point.id)}`;
    setFailure(false); setBasis(undefined);
    if (mode.action === "basis") {
      try {
        const input = CrmContactBasisQuerySchema.parse({ ...relation, channel: fields.channel, purpose: fields.purpose });
        const result = CrmContactBasisSchema.parse(await request(`${url}/basis`, { method: "post", data: input, retryAuthentication: false }));
        if (mounted.current) { setBasis({ channel: input.channel, purpose: input.purpose, ...result }); editor.markClean(); }
        return result;
      } catch (error) { if (mounted.current) setFailure(true); throw error; }
    }
    if (!navigator.locks) throw new Error(t("当前浏览器不支持安全保存", "This browser does not support safe saving"));
    return navigator.locks.request(journalKey, { ifAvailable: true }, async lock => {
      if (!lock || !mounted.current) throw new Error("CRM contact point save unavailable");
      const original = loadJournal();
      if (original.blocked || original.pending) throw new Error("CRM original operation unresolved");
      const operationId = crypto.randomUUID(), reference = { operationId };
      const data = mode.action === "create"
        ? CreateCrmContactPointSchema.parse({ ...relation, operationId, kind: fields.kind, value: fields.value, source: fields.source })
        : ChangeCrmContactPointSchema.parse({ ...relation, operationId, action: mode.action, expectedRevision: mode.point.revision,
          ...(mode.action === "preference" ? { evidence: { channel: fields.channel, purpose: fields.purpose, decision: fields.decision,
            scope: fields.decision === "denied" ? fields.scope : "relationship", source: fields.source,
            observedAt: new Date(fields.observedAt ?? "").toISOString() } } : {}) });
      retainSettingsReference(sources(), journalKey, reference); loadJournal(); setSaved(false);
      try {
        const result = CrmContactPointReceiptSchema.parse(await request(mode.action === "create" ? url : `${url}/change`,
          { method: "post", data, retryAuthentication: false }));
        const expected = mode.action === "create" ? "created" : mode.action === "retire" ? "retired" : "preference_recorded";
        if (result.action !== expected || mode.action !== "create" && mode.point.id !== result.pointId) throw new Error("CRM contact point action mismatch");
        await finish(result, reference); return result;
      } catch (error) {
        if (rejected(error)) clear(reference);
        if (mounted.current) setFailure(true);
        throw error;
      }
    });
  };
  const editor = useCoreForm({ form, onSave: save, permissions: permission(action), disabled: blocked || !mode });
  const open = (value: Editor) => {
    form.resetFields(); editor.markClean(); setMode(value); setSaved(false); setFailure(false); setBasis(undefined);
    if (value.action !== "create") form.setFieldsValue({
      channel: value.point.kind === "email" ? "email" : "call", decision: value.point.retiredAt ? "denied" : "unknown"
    });
  };
  const reconcile = async () => {
    const reference = loadJournal().pending;
    if (!reference) return;
    setChecking(true); setFailure(false);
    try {
      const result = CrmContactPointReceiptLookupSchema.parse(await request(`${base}/receipt`, {
        method: "post", data: { ...relation, ...reference }, retryAuthentication: false
      }));
      if (result.status !== "recorded") throw new Error(t("原结果暂不可用", "Original result is unavailable"));
      await finish(result.receipt, reference);
    } catch (error) { if (mounted.current) setFailure(true); throw error; }
    finally { if (mounted.current) setChecking(false); }
  };
  const decision = Form.useWatch("decision", form);
  const actions: CoreAdminPageAction<Fields>[] = [{ id: "back", kind: "navigate",
    label: contactId ? t("返回企业联系人", "Back to contacts") : t("返回客户资料", "Back to customer"),
    to: { coreId: CRM_CORE_ID, pageId: contactId ? "customer-contacts" : "customer-detail", params: { customerId } } }];
  if (journal.pending) actions.push({ id: "reconcile", kind: "command", intent: "review", emphasis: "primary",
    label: t("核对原操作", "Check original operation"), execute: reconcile, disabled: checking });
  else if (mode) actions.push({ id: "save", kind: "save", emphasis: "primary",
    label: mode.action === "basis" ? t("核查联系依据", "Check contact basis") : mode.action === "retire" ? t("确认停用", "Confirm deactivation") : t("保存", "Save"),
    form, onSave: editor.submit, disabled: blocked || editor.busy });
  else if (host.canAccess(CRM_CORE_ID, permission("create"))) actions.push({ id: "add", kind: "command", emphasis: "primary",
    label: t("新增联系方式", "Add contact point"), execute: async () => open({ action: "create" }), disabled: Boolean(list.isPending || list.error || journal.blocked) });

  const disabled = blocked || editor.busy, required = [{ required: true }];
  return <Form form={form} layout="vertical" initialValues={{ kind: "email", decision: "unknown", scope: "relationship" }} {...editor.formProps}>
    <UnsavedChangesGuard dirty={editor.dirty || Boolean(journal.pending)} busy={editor.busy || checking} />
    <CorePage<Fields> actions={actions}>
      {journal.blocked && <Alert type="error" title={t("操作记录不可用，保存已暂停", "Operation storage is unavailable")} />}
      {journal.pending && <Alert type="warning" title={t("保存结果待核对", "Check the original save")} description={journal.pending.operationId} />}
      {failure && <Alert type="warning" title={t("操作未完成，请核对输入、权限或原结果", "Check input, permission or the original result")} />}
      {saved && <Alert type="success" title={t("保存已确认", "Save confirmed")} />}
      {mode && !list.error && <FormSection title={mode.action === "create" ? t("新增联系方式", "Add contact point") : mode.point.value}>
        {mode.action === "create" && <>
          <Form.Item name="kind" label={t("类型", "Type")} rules={required}><Select disabled={disabled} options={options(["email", "phone"])} /></Form.Item>
          <Form.Item name="value" label={t("邮箱或带国家代码的号码", "Email or phone number with country code")} rules={required}><Input disabled={disabled} maxLength={254} /></Form.Item>
        </>}
        {(mode.action === "basis" || mode.action === "preference") && <>
          <Form.Item name="channel" label={t("渠道", "Channel")} rules={required}><Select disabled={disabled}
            options={options(mode.point.kind === "email" ? ["email"] : ["call", "sms"])} /></Form.Item>
          <Form.Item name="purpose" label={t("用途", "Purpose")} rules={required}><Select disabled={disabled}
            options={options(["sales_follow_up", "service", "marketing"])} /></Form.Item>
        </>}
        {mode.action === "preference" && <>
          <Form.Item name="decision" label={t("联系偏好", "Contact preference")} rules={required}><Select disabled={disabled}
            options={options(mode.point.retiredAt ? ["denied"] : ["unknown", "allowed", "denied"])} /></Form.Item>
          {decision === "denied" && <Form.Item name="scope" label={t("拒绝适用范围", "Decline scope")} rules={required}><Select disabled={disabled}
            options={options(canScopeDenial ? ["relationship", "destination", "unresolved"] : ["relationship"])} /></Form.Item>}
          <Form.Item name="observedAt" label={t("依据发生时间（本机时区）", "When the evidence occurred (local time)")} rules={required}>
            <Input type="datetime-local" disabled={disabled} />
          </Form.Item>
        </>}
        {(mode.action === "create" || mode.action === "preference") && <Form.Item name="source" label={t("来源或依据", "Source or evidence")} rules={required}>
          <Input disabled={disabled} maxLength={240} />
        </Form.Item>}
        {mode.action === "retire" && <p>{t("停用后仅保留历史，并可补录明确拒绝。", "Deactivation keeps history and allows recording a known decline.")}</p>}
        {basis && <Alert type="info" title={`${label(basis.channel)} · ${label(basis.purpose)} · ${label(basis.decision)}`} />}
        <Button disabled={editor.busy || checking} onClick={() => { form.resetFields(); editor.markClean(); setMode(undefined); setBasis(undefined); }}>
          {t("关闭", "Close")}
        </Button>
      </FormSection>}
      <CoreList<CrmContactPoint> query={list} queryKey={key} rowKey="id" pagination={{ offset, limit, onChange: (next, size) => { setOffset(next); setLimit(size); } }}
        controls={<Select aria-label={t("联系方式状态", "Contact point status")} value={includeRetired ? "all" : "active"}
          options={[{ value: "active", label: t("有效", "Active") }, { value: "all", label: t("含已停用", "Include inactive") }]}
          onChange={value => { setIncludeRetired(value === "all"); setOffset(0); }} />}
        columns={[
          { title: t("联系方式", "Contact point"), dataIndex: "value" },
          { title: t("状态", "Status"), key: "status", render: (_, row) => row.retiredAt ? t("已停用", "Inactive") : t("有效", "Active") },
          { title: t("已记录偏好", "Recorded preferences"), key: "preferences", render: (_, row) =>
            row.preferences.map(p => `${label(p.channel)} ${label(p.purpose)} ${label(p.decision)}`).join(" · ") || t("未知", "Unknown") },
          { title: t("操作", "Actions"), key: "actions", render: (_, point) => !mode && !journal.pending && !journal.blocked && <>
            <Button onClick={() => open({ action: "basis", point })}>{t("核查", "Check")}</Button>
            {host.canAccess(CRM_CORE_ID, permission("update")) && <>
              <Button onClick={() => open({ action: "preference", point })}>{t("记录偏好", "Record preference")}</Button>
              {!point.retiredAt && <Button onClick={() => open({ action: "retire", point })}>{t("停用", "Deactivate")}</Button>}
            </>}
          </> }
        ]} />
    </CorePage>
  </Form>;
}

export function crmContactPointPages(): CoreAdminContribution<ComponentType>["pages"] {
  const title = { default: "联系方式与偏好", translations: { "en-US": "Contact points and preferences" } };
  return [
    { id: "customer-contact-points", path: "/customers/:customerId/contact-points", title,
      permissions: contactPointPermissions(false), component: CrmContactPointsPage },
    { id: "contact-contact-points", path: "/customers/:customerId/contacts/:contactId/contact-points", title,
      permissions: contactPointPermissions(true), component: CrmContactPointsPage }
  ];
}
