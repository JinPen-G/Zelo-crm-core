/** 企业客户下的联系人清单与编辑。本地只保存待核对的原操作键。 */
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { resolveCorePageLocation, type CoreAdminContribution } from "@rental-os/core-contracts";
import { Alert, Button, CoreList, CorePage, Form, Input, Select, UnsavedChangesGuard,
  useCoreForm, useCorePageHost, useCoreRequest, useLocale, type CoreAdminPageAction } from "@rental-os/platform-admin/core";
import { FormSection } from "@rental-os/platform-admin/ui";
import { useAdminSession } from "@rental-os/platform-admin/runtime";
import { clearSettingsReference, readSettingsReference, retainSettingsReference } from "@rental-os/platform-admin/forms";
import { contactPointPermissions } from "./contact-points";
import { CRM_CORE_ID, CreateCrmContactSchema, CrmContactPageSchema, CrmContactReceiptLookupSchema, CrmContactReceiptSchema,
  CrmCustomerPageSchema, CrmCustomerSchema, CrmIdSchema, UpdateCrmContactSchema,
  type CrmContact, type CrmContactQuery, type CrmContactReceipt, type CrmCustomer } from "@rental-os/crm-core/contracts";

const readPermissions = [{ resource: "customer", action: "read" }, { resource: "contact", action: "read" }];
const writePermission = (action: "create" | "update") => [...readPermissions, { resource: "contact", action }];
const storage = () => { try { return window.localStorage; } catch { return undefined; } };
type Reference = { operationId: string };
type Fields = {
  displayName: string; title?: string; role?: string; status?: "active" | "ended";
  sourceCustomerId?: string; sourceContactId?: string;
};
const parseReference = (value: unknown): Reference | null => {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1 || !("operationId" in value)) return null;
  const parsed = CrmIdSchema.safeParse(value.operationId);
  return parsed.success ? { operationId: parsed.data } : null;
};
function rejectedBeforeCommit(error: unknown) {
  const response = (error as { response?: { status?: number; data?: { code?: string } } } | undefined)?.response;
  const code = response?.data?.code;
  return response?.status === 400 && code === "input_invalid"
    || response?.status === 403 && code === "denied"
    || response?.status === 404 && code === "not_found"
    || response?.status === 409 && ["revision_conflict", "state_conflict"].includes(code ?? "");
}

function CrmContactsPage() {
  const host = useCorePageHost(), { tenant, user } = useAdminSession(), { locale } = useLocale();
  const customerId = CrmIdSchema.safeParse(host.params?.customerId);
  if (!customerId.success || !tenant?.tenantId || !user?.id)
    return <CorePage><Alert type="error" title={locale === "en-US" ? "Customer is unavailable" : "客户不可用"} /></CorePage>;
  return <Contacts key={JSON.stringify([host.lifetimeKey, tenant.tenantId, user.id, customerId.data])}
    customerId={customerId.data} tenantId={tenant.tenantId} userId={user.id} />;
}

function Contacts({ customerId, tenantId, userId }: { customerId: string; tenantId: string; userId: string }) {
  const host = useCorePageHost(), { request, queryKey } = useCoreRequest(), client = useQueryClient(), { locale } = useLocale();
  const text = (zh: string, en: string) => locale === "en-US" ? en : zh;
  const [form] = Form.useForm<Fields>(), active = useRef(false);
  const [offset, setOffset] = useState(0), [limit, setLimit] = useState(30);
  const [status, setStatus] = useState<CrmContactQuery["status"]>("active");
  const [editing, setEditing] = useState<CrmContact | "new">();
  const [reuse, setReuse] = useState(false), [sourceSearch, setSourceSearch] = useState("");
  const [source, setSource] = useState<CrmCustomer>();
  const [contactSearch, setContactSearch] = useState("");
  const [checking, setChecking] = useState(false), [failure, setFailure] = useState(false), [saved, setSaved] = useState(false);
  const journalKey = JSON.stringify(["core-operation", tenantId, userId, CRM_CORE_ID, "contact", customerId]);
  const [journal, setJournal] = useState(() => readSettingsReference(storage(), journalKey, parseReference));
  const base = `/customers/${encodeURIComponent(customerId)}`;
  const listKey = [...queryKey, "contacts", customerId];
  const key = [...listKey, status, offset, limit];
  const customer = useQuery({ queryKey: [...queryKey, "customer", customerId], queryFn: async ({ signal }) => {
    const result = CrmCustomerSchema.parse(await request(base, { signal, retryAuthentication: false }));
    if (result.id !== customerId || result.tenantId !== tenantId || result.ownerId !== userId || result.kind !== "organization")
      throw new Error("CRM contact customer scope mismatch");
    return result;
  }, retry: false });
  const list = useQuery({ queryKey: key, queryFn: async ({ signal }) => {
    const result = CrmContactPageSchema.parse(await request(`${base}/contacts/query`, {
      method: "post", data: { status, offset, limit }, signal, retryAuthentication: false
    }));
    if (result.rows.some(row => row.customerId !== customerId)) throw new Error("CRM contact list scope mismatch");
    return result;
  }, retry: false });
  const sources = useQuery({ queryKey: [...queryKey, "contact-source-customers", sourceSearch],
    enabled: editing === "new" && reuse && sourceSearch.trim().length > 0,
    queryFn: async ({ signal }) => CrmCustomerPageSchema.parse(await request("/customers/query", {
      method: "post", data: { search: sourceSearch.trim(), limit: 30 }, signal, retryAuthentication: false
    })), retry: false });
  const eligibleSources = sources.error ? [] : (sources.data?.rows ?? [])
    .filter(row => row.tenantId === tenantId && row.ownerId === userId && !row.archived);
  const sourceContacts = useQuery({ queryKey: [...queryKey, "contact-source-relations", source?.id, contactSearch],
    enabled: editing === "new" && reuse && source?.kind === "organization",
    queryFn: async ({ signal }) => {
      const page = CrmContactPageSchema.parse(await request(`/customers/${encodeURIComponent(source!.id)}/contacts/query`,
        { method: "post", data: { status: "all", search: contactSearch.trim(), limit: 30 }, signal, retryAuthentication: false }));
      if (page.rows.some(row => row.customerId !== source!.id)) throw new Error("CRM contact source scope mismatch");
      return page;
    }, retry: false });
  const action = editing && editing !== "new" ? "update" : "create";
  const blocked = !customer.data || customer.data.archived || Boolean(customer.error || list.error || journal.blocked || journal.pending)
    || checking || !host.canAccess(CRM_CORE_ID, writePermission(action));
  const loadJournal = () => {
    const value = readSettingsReference(storage(), journalKey, parseReference);
    if (active.current) setJournal(value);
    return value;
  };
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    const changed = (event: StorageEvent) => { if (event.key === journalKey || event.key === null) loadJournal(); };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [journalKey]);
  const clear = (reference: Reference) => {
    clearSettingsReference(storage(), journalKey, reference);
    loadJournal();
  };
  const confirm = async (receipt: CrmContactReceipt, reference: Reference) => {
    if (receipt.operationId !== reference.operationId || receipt.customerId !== customerId)
      throw new Error("CRM contact receipt mismatch");
    clear(reference);
    if (!active.current) return;
    editor.markClean(); form.resetFields(); setEditing(undefined); setSaved(true);
    await client.invalidateQueries({ queryKey: listKey });
    await client.invalidateQueries({ queryKey: [...queryKey, "contact-source-relations"] });
  };
  const save = async (values: Fields) => {
    if (!navigator.locks) throw new Error(text("当前浏览器不支持安全保存", "Safe saving is unavailable in this browser"));
    return navigator.locks.request(journalKey, { ifAvailable: true }, async lock => {
      if (!lock || !active.current || !editing || blocked) throw new Error("CRM contact save unavailable");
      const original = loadJournal();
      if (original.pending || original.blocked) throw new Error("CRM contact operation unresolved");
      const fields = { displayName: values.displayName, title: values.title ?? "", role: values.role ?? "" };
      const operationId = crypto.randomUUID();
      let identity: unknown = { kind: "new" };
      if (editing === "new" && reuse) {
        if (!source || values.sourceCustomerId !== source.id) throw new Error(text("请选择当前可用的来源客户", "Choose an available source customer"));
        if (source.kind === "person") identity = { kind: "personalCustomer", customerId: source.id };
        else {
          if (!values.sourceContactId) throw new Error(text("请选择当前可用的来源联系人", "Choose an available source contact"));
          identity = { kind: "contact", customerId: source.id, contactId: values.sourceContactId };
        }
      }
      const data = editing === "new" ? CreateCrmContactSchema.parse({ ...fields, operationId, identity })
        : UpdateCrmContactSchema.parse({ ...fields, operationId, expectedRevision: editing.revision, endRelationship: values.status === "ended" });
      const path = editing === "new" ? `${base}/contacts` : `${base}/contacts/${encodeURIComponent(editing.id)}/update`;
      const reference = { operationId };
      retainSettingsReference(storage(), journalKey, reference);
      loadJournal(); setFailure(false); setSaved(false);
      let receipt: CrmContactReceipt;
      try {
        receipt = CrmContactReceiptSchema.parse(await request(path, { method: "post", data, retryAuthentication: false }));
        const expectedAction = editing === "new" ? "created" : values.status === "ended" ? "ended" : "updated";
        if (receipt.operationId !== operationId || receipt.customerId !== customerId || receipt.action !== expectedAction
          || editing !== "new" && receipt.contactId !== editing.id) throw new Error("CRM contact receipt mismatch");
      } catch (error) {
        if (rejectedBeforeCommit(error)) clear(reference);
        if (active.current) setFailure(true);
        throw error;
      }
      await confirm(receipt, reference);
      return receipt;
    });
  };
  const editor = useCoreForm({ form, onSave: save, permissions: writePermission(action), disabled: blocked || !editing });
  const open = (value: CrmContact | "new") => {
    form.resetFields(); setEditing(value); setReuse(false); setSourceSearch(""); setSource(undefined); setContactSearch(""); setSaved(false); setFailure(false);
    if (value !== "new") form.setFieldsValue({ displayName: value.displayName, title: value.title, role: value.role, status: "active" });
    editor.markClean();
  };
  const reconcile = async () => {
    const reference = loadJournal().pending;
    if (!reference) return;
    setChecking(true); setFailure(false);
    try {
      const result = CrmContactReceiptLookupSchema.parse(await request(`/contact-operations/${encodeURIComponent(reference.operationId)}`, { retryAuthentication: false }));
      if (result.status !== "recorded") throw new Error(text("原结果暂不可用", "The original result is unavailable"));
      await confirm(result.receipt, reference);
    } catch (error) {
      if (active.current) setFailure(true);
      throw error;
    } finally {
      if (active.current) setChecking(false);
    }
  };
  const actions: CoreAdminPageAction<Fields>[] = [{ id: "back", kind: "navigate", label: text("客户资料", "Customer details"),
    to: { coreId: CRM_CORE_ID, pageId: "customer-detail", params: { customerId } } }];
  if (journal.pending) actions.push({ id: "reconcile", kind: "command", intent: "review", emphasis: "primary",
    label: text("核对原操作", "Check original operation"), disabled: checking, execute: reconcile });
  else if (editing) actions.push({ id: "save", kind: "save", emphasis: "primary", label: text("保存联系人", "Save contact"),
    form, onSave: editor.submit, disabled: blocked || editor.busy });
  else if (customer.data && !customer.data.archived && !customer.error && host.canAccess(CRM_CORE_ID, writePermission("create")))
    actions.push({ id: "add", kind: "command", emphasis: "primary", label: text("新建联系人", "New contact"),
      execute: async () => open("new"), disabled: journal.blocked });

  const editable = !blocked && !editor.busy;
  return <Form form={form} layout="vertical" initialValues={{ status: "active" }} {...editor.formProps}>
    <UnsavedChangesGuard dirty={editor.dirty || Boolean(journal.pending)} busy={editor.busy || checking} />
    <CorePage<Fields> summary={customer.error ? undefined : customer.data?.name} actions={actions}>
      {journal.blocked && <Alert type="error" title={text("操作记录不可用，保存已暂停", "Operation storage is unavailable")} />}
      {journal.pending && <Alert type="warning" title={text("保存结果待核对", "Check the original save")}
        description={journal.pending.operationId} />}
      {failure && <Alert type="warning" title={text("操作未完成，请核对输入、权限或原结果", "Check input, permission or the original result")} />}
      {saved && <Alert type="success" title={text("保存已确认", "Save confirmed")} />}
      {editing && !customer.error && !list.error && <FormSection title={editing === "new" ? text("新建联系人", "New contact") : text("编辑联系人", "Edit contact")}>
        {editing === "new" && <Select aria-label={text("自然人来源", "Person source")} value={reuse ? "existing" : "new"}
          disabled={!editable} options={[{ value: "new", label: text("新建自然人", "New person") }, { value: "existing", label: text("引用已核明的自然人", "Use a verified person") }]}
          onChange={value => { setReuse(value === "existing"); setSource(undefined); setContactSearch(""); form.setFieldsValue({ sourceCustomerId: undefined, sourceContactId: undefined }); }} />}
        {editing === "new" && reuse && <>
          <Form.Item name="sourceCustomerId" label={text("来源客户", "Source customer")} rules={[{ required: true }]}>
            <Select showSearch filterOption={false} placeholder={text("输入客户名称搜索", "Search by customer name")} disabled={!editable}
              loading={sources.isFetching} onSearch={value => setSourceSearch(value.slice(0, 160))}
              options={[...eligibleSources, ...(source && !eligibleSources.some(row => row.id === source.id) ? [source] : [])]
                .map(row => ({ value: row.id, label: row.name }))}
              onChange={value => {
                setSource(eligibleSources.find(row => row.id === value) ?? (source?.id === value ? source : undefined));
                setContactSearch(""); form.setFieldValue("sourceContactId", undefined);
              }} />
          </Form.Item>
          {source?.kind === "organization" && <Form.Item name="sourceContactId" label={text("来源联系人", "Source contact")} rules={[{ required: true }]}>
            <Select showSearch filterOption={false} disabled={!editable} loading={sourceContacts.isFetching}
              onSearch={value => setContactSearch(value.slice(0, 160))}
              options={sourceContacts.data?.rows.map(row => ({ value: row.id, label: row.displayName }))} />
          </Form.Item>}
        </>}
        <Form.Item name="displayName" label={text("称呼", "Display name")} rules={[{ required: true, whitespace: true, max: 160 }]}>
          <Input maxLength={160} disabled={!editable} />
        </Form.Item>
        <Form.Item name="title" label={text("职务", "Job title")}><Input maxLength={120} disabled={!editable} /></Form.Item>
        <Form.Item name="role" label={text("业务角色", "Business role")}><Input maxLength={80} disabled={!editable} /></Form.Item>
        {editing !== "new" && <Form.Item name="status" label={text("关系状态", "Relationship status")}>
          <Select disabled={!editable} options={[{ value: "active", label: text("有效", "Active") }, { value: "ended", label: text("结束关系", "End relationship") }]} />
        </Form.Item>}
        <Button disabled={editor.busy || checking} onClick={() => { form.resetFields(); setEditing(undefined); editor.markClean(); }}>{text("取消编辑", "Cancel edit")}</Button>
      </FormSection>}
      <CoreList<CrmContact> query={list} queryKey={key} rowKey="id"
        pagination={{ offset, limit, onChange: (next, size) => { setOffset(next); setLimit(size); } }}
        controls={<Select aria-label={text("关系状态", "Relationship status")} value={status}
          options={[{ value: "active", label: text("有效", "Active") }, { value: "ended", label: text("已结束", "Ended") }, { value: "all", label: text("全部", "All") }]}
          onChange={next => { setStatus(next); setOffset(0); }} />}
        columns={[
          { title: text("称呼", "Display name"), dataIndex: "displayName" },
          { title: text("职务", "Job title"), dataIndex: "title" },
          { title: text("业务角色", "Business role"), dataIndex: "role" },
          { title: text("关系状态", "Status"), key: "status", render: (_, row) => row.endedAt ? text("已结束", "Ended") : text("有效", "Active") },
          { title: text("操作", "Actions"), key: "actions", render: (_, row) => <>
            {!customer.error && host.canAccess(CRM_CORE_ID, contactPointPermissions(true)) &&
              <Button onClick={() => host.navigate(resolveCorePageLocation(host.pages, {
                coreId: CRM_CORE_ID, pageId: "contact-contact-points", params: { customerId, contactId: row.id }
              }))}>{text("联系方式与偏好", "Contact points and preferences")}</Button>}
            {!row.endedAt && !editing && !customer.data?.archived
              && !customer.error && !journal.pending && !journal.blocked && host.canAccess(CRM_CORE_ID, writePermission("update"))
              && <Button onClick={() => open(row)}>{text("编辑", "Edit")}</Button>}
          </> }
        ]} />
    </CorePage>
  </Form>;
}

export function crmContactPage(): CoreAdminContribution<ComponentType>["pages"][number] {
  return { id: "customer-contacts", path: "/customers/:customerId/contacts", title: { default: "企业联系人", translations: { "en-US": "Contacts" } },
    permissions: readPermissions, component: CrmContactsPage };
}
