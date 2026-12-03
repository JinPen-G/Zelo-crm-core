/** 线索转化贡献：先读获权候选、生成预览，再核原操作。结果只指向已注册页面，不复制公共 Shell。 */
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { useQuery } from "@tanstack/react-query";
import { corePageKey, resolveCorePageLocation, type CoreAdminContribution } from "@rental-os/core-contracts";
import { CorePage, UnsavedChangesGuard, useCoreForm, useCorePageHost, useCoreRequest, useLocale } from "@rental-os/platform-admin/core";
import { useAdminSession } from "@rental-os/platform-admin/runtime";
import { ActionButton, Alert, Button, ConfirmAction, DataTableText, Form, FormSection, Input, ListSection,
  QueryState, RecordFacts, SaveButton, Select, Table } from "@rental-os/platform-admin/ui";
import { CRM_CORE_ID, CommitCrmLeadConversionSchema, CrmContactPageSchema, CrmCurrencySchema, CrmCustomerPageSchema, CrmIdSchema,
  CrmLeadConversionLookupSchema, CrmLeadConversionOptionsSchema, CrmLeadConversionPreviewSchema, CrmLeadConversionSelectionSchema,
  CrmLeadContactPointPageSchema, CrmLeadOptionsSchema, CrmLeadSchema, CrmLeadTaskPageSchema,
  type CrmLead, type CrmLeadConversionPreview, type CrmLeadConversionResult, type CrmLeadContactPoint, type CrmLeadTask } from "@rental-os/crm-core/contracts";
import { LeadOperationNotice, useLeadConversionOperation } from "./lead-operation";
import { taskWallTime } from "./task-schedule-time";
import type { z } from "zod";

const readPermissions = [{ resource: "lead", action: "read" }];
const convertPermissions = [...readPermissions, { resource: "lead", action: "convert" }];
function useText() { const { locale } = useLocale(); return (zh: string, en: string) => locale === "en-US" ? en : zh; }
function LeadHistoryLinks({ leadId }: { leadId: string }) {
  const host = useCorePageHost(), text = useText();
  const links = [
    { pageId: "lead-activities", label: text("查看原活动及活动附件", "View original activities and attachments") },
    { pageId: "lead-attachments", label: text("查看原线索附件", "View original lead attachments") }
  ];
  return <>{links.map(link => {
    const page = host.pages.get(corePageKey(CRM_CORE_ID, link.pageId));
    return page && host.canAccess(CRM_CORE_ID, page.definition.permissions) ? <Button key={link.pageId}
      onClick={() => host.navigate(resolveCorePageLocation(host.pages, { coreId: CRM_CORE_ID, pageId: link.pageId, params: { leadId } }))}>{link.label}</Button> : null;
  })}</>;
}
function Result({ result }: { result: CrmLeadConversionResult }) {
  const host = useCorePageHost(), text = useText();
  const targets: Array<{ pageId: string; params: Readonly<Record<string, string>>; label: string }> = [
    { pageId: "customer-detail", params: { customerId: result.customerId }, label: text("查看客户", "View customer") },
    ...(result.contactId ? [{ pageId: "customer-contacts", params: { customerId: result.customerId }, label: text("查看企业联系人", "View contacts") }] : []),
    ...(result.opportunityId ? [{ pageId: "customer-opportunity", params: { customerId: result.customerId, opportunityId: result.opportunityId }, label: text("查看商机", "View opportunity") }] : []),
    ...(result.taskId || result.tasks.some(row => row.destination?.objectType === "customer")
      ? [{ pageId: "customer-tasks", params: { customerId: result.customerId }, label: text("查看客户待办", "View tasks") }] : []),
    ...(result.tasks.some(row => row.action === "retain") ? [{ pageId: "lead-tasks", params: { leadId: result.leadId }, label: text("查看保留待办", "View retained tasks") }] : [])
  ];
  return <ListSection title={text("原转化结果", "Original conversion result")}>
    <Alert type="success" title={text("转化已确认。目标详情按当前权限读取。", "Conversion confirmed. Target details require current access.")} />
    {targets.map(target => {
      const page = host.pages.get(corePageKey(CRM_CORE_ID, target.pageId));
      return page && host.canAccess(CRM_CORE_ID, page.definition.permissions) ? <Button key={target.pageId}
        onClick={() => host.navigate(resolveCorePageLocation(host.pages, { coreId: CRM_CORE_ID, pageId: target.pageId, params: target.params }))}>{target.label}</Button> : null;
    })}
    <LeadHistoryLinks leadId={result.leadId} />
  </ListSection>;
}
type Fields = {
  kind: "organization" | "person"; customerChoice: "create" | "existing"; customerId: string; name: string; sourceId: string;
  lifecycle: "prospect" | "customer" | "inactive"; region: string; industry: string; tags: string;
  contactChoice: "none" | "create" | "existing"; contactId: string; displayName: string; contactTitle: string; contactRole: string;
  opportunityChoice: "none" | "create"; opportunityTitle: string; expectedCloseDate: string; amount: string; currency: string;
  nextContact: "retain" | "customer-task";
  points?: Record<string, { relation: "none" | "customer" | "contact"; confirmed: "unknown" | "yes" }>;
  tasks?: Record<string, { action: "retain" | "customer" | "opportunity" | "complete" | "cancel"; note: string }>;
};
type Options = z.infer<typeof CrmLeadOptionsSchema>;
function Editor({ lead, options, operation, parentUnavailable }: { lead: CrmLead; options: Options; operation: ReturnType<typeof useLeadConversionOperation>; parentUnavailable: boolean }) {
  const host = useCorePageHost(), { request, queryKey } = useCoreRequest(), text = useText(), [form] = Form.useForm<Fields>();
  const [preview, setPreview] = useState<CrmLeadConversionPreview>(), [search, setSearch] = useState(""), [appliedSearch, setAppliedSearch] = useState("");
  const [offset, setOffset] = useState(0), [pointOffset, setPointOffset] = useState(0), [contactOffset, setContactOffset] = useState(0);
  const kind = Form.useWatch("kind", form), customerChoice = Form.useWatch("customerChoice", form), customerId = Form.useWatch("customerId", form);
  const contactChoice = Form.useWatch("contactChoice", form), opportunityChoice = Form.useWatch("opportunityChoice", form), allFields = Form.useWatch([], form);
  const alive = useRef(false);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, [host.lifetimeKey]);
  useEffect(() => { setPreview(undefined); }, [allFields]);
  useEffect(() => { form.setFieldsValue({ contactId: undefined }); setContactOffset(0); }, [customerId, form]);
  const can = (resource: string, action: string) => host.canAccess(CRM_CORE_ID, [{ resource, action }]);
  const taskName = (action: string) => text(action === "retain" ? "原线索保留" : action === "customer" ? "转交客户" : action === "opportunity" ? "转交商机"
    : action === "complete" ? "实际完成" : "取消", action);
  const base = `/leads/${encodeURIComponent(lead.id)}/conversion`;
  const candidates = useQuery({ queryKey: [...queryKey, "lead-conversion-customers", lead.id, kind, appliedSearch, offset], enabled: customerChoice === "existing" && Boolean(kind) && !operation.locked,
    retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false }, queryFn: async ({ signal }) => CrmCustomerPageSchema.parse(await request(`${base}/customers/query`,
      { method: "post", data: { kind, search: appliedSearch, offset, limit: 100 }, signal })) });
  const selectedCustomer = candidates.data?.rows.find(row => row.id === customerId);
  const contacts = useQuery({ queryKey: [...queryKey, "lead-conversion-contacts", customerId, contactOffset], enabled: kind === "organization" && contactChoice === "existing" && Boolean(selectedCustomer) && !operation.locked,
    retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false }, queryFn: async ({ signal }) => {
      const result = CrmContactPageSchema.parse(await request(`/customers/${encodeURIComponent(customerId)}/contacts/query`, { method: "post", data: { offset: contactOffset, limit: 100 }, signal }));
      if (result.rows.some(row => row.customerId !== customerId)) throw Error("CRM conversion contact mismatch"); return result;
    } });
  const points = useQuery({ queryKey: [...queryKey, "lead-conversion-points", lead.id, pointOffset], enabled: can("lead-contact-point", "read") && !operation.locked,
    retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false }, queryFn: async ({ signal }) => {
      const result = CrmLeadContactPointPageSchema.parse(await request(`/leads/${encodeURIComponent(lead.id)}/contact-points/query`,
        { method: "post", data: { offset: pointOffset, limit: 100, includeRetired: true }, signal }));
      if (result.rows.some(row => row.leadId !== lead.id)) throw Error("CRM conversion point mismatch"); return result;
    } });
  const conversion = useQuery({ queryKey: [...queryKey, "lead-conversion-options", lead.id], enabled: !operation.locked,
    retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false }, queryFn: async ({ signal }) => CrmLeadConversionOptionsSchema.parse(await request(`${base}/options`, { signal })) });
  const readTasks = options.leadTasksAvailable && can("task", "read");
  const pendingTasks = useQuery({ queryKey: [...queryKey, "lead-conversion-tasks", lead.id], enabled: Boolean(readTasks) && !operation.locked,
    retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false }, queryFn: async ({ signal }) => {
      const rows: CrmLeadTask[] = []; let after: { dueAt: string; id: string } | undefined;
      for (let batch = 0; batch < 2; batch++) {
        const result = CrmLeadTaskPageSchema.parse(await request(`/leads/${encodeURIComponent(lead.id)}/tasks/query`, {
          method: "post", data: { state: "pending", limit: 50, after }, signal }));
        if (result.rows.some(row => row.leadId !== lead.id || row.assigneeId !== lead.ownerId || row.state !== "pending")) throw Error("CRM conversion task scope mismatch");
        rows.push(...result.rows);
        if (new Set(rows.map(row => row.id)).size !== rows.length) throw Error("CRM conversion tasks changed while reading");
        after = result.next; if (!after) return rows;
      }
      throw Error("CRM conversion tasks exceed the complete plan limit");
    } });
  useEffect(() => {
    const currency = conversion.data?.opportunity?.defaultCurrency;
    if (currency && !form.isFieldTouched("currency")) form.setFieldsValue({ currency });
  }, [conversion.data?.opportunity?.defaultCurrency, form]);
  const disabled = parentUnavailable || operation.locked || conversion.isPending || conversion.isFetching || Boolean(conversion.error)
    || customerChoice === "existing" && (candidates.isPending || candidates.isFetching || Boolean(candidates.error))
    || contactChoice === "existing" && (contacts.isPending || contacts.isFetching || Boolean(contacts.error))
    || can("lead-contact-point", "read") && (points.isPending || points.isFetching || Boolean(points.error))
    || Boolean(readTasks) && (pendingTasks.isPending || pendingTasks.isFetching || Boolean(pendingTasks.error)
      || Boolean(pendingTasks.data?.length) && !can("task", "process"));
  const editor = useCoreForm({ form, permissions: convertPermissions, disabled, onSave: async values => {
    if (disabled) throw Error("CRM conversion unavailable");
    if (alive.current) setPreview(undefined);
    const customer = values.customerChoice === "existing" ? (() => {
      if (!selectedCustomer || selectedCustomer.kind !== values.kind) throw Error("CRM eligible customer must be selected again");
      return { kind: "existing" as const, id: selectedCustomer.id, expectedRevision: selectedCustomer.revision };
    })() : { kind: "create" as const, fields: { name: values.name, sourceId: values.sourceId, lifecycle: values.lifecycle,
      region: values.region ?? "", industry: values.industry ?? "", tags: (values.tags ?? "").split(/[,，\n]/).map(tag => tag.trim()).filter(Boolean) } };
    const contact = values.kind === "person" || values.contactChoice === "none" ? { kind: "none" as const }
      : values.contactChoice === "existing" ? (() => {
        const chosen = contacts.data?.rows.find(row => row.id === values.contactId && !row.endedAt);
        if (!chosen) throw Error("CRM active contact must be selected again");
        return { kind: "existing" as const, id: chosen.id, expectedRevision: chosen.revision };
      })() : { kind: "create" as const, fields: { displayName: values.displayName, title: values.contactTitle ?? "", role: values.contactRole ?? "", identity: { kind: "new" as const } } };
    const opportunity = values.opportunityChoice === "none" ? { kind: "none" as const } : (() => {
      const current = conversion.data?.opportunity; if (!current) throw Error("CRM sales pipeline unavailable");
      return { kind: "create" as const, fields: { title: values.opportunityTitle, expectedPipelineVersion: current.pipelineVersion,
        ...(values.expectedCloseDate ? { expectedCloseDate: values.expectedCloseDate } : {}),
        ...(values.amount ? { expectedAmount: { value: values.amount, currency: values.currency } } : {}) } };
    })();
    const selection = CrmLeadConversionSelectionSchema.parse({ expectedRevision: lead.revision, kind: values.kind, customer, contact, opportunity,
      points: Object.entries(values.points ?? {}).filter(([, entry]) => entry.relation !== "none").map(([pointId, entry]) => ({ pointId, relation: entry.relation, confirmedSameContact: entry.confirmed === "yes" })),
      nextContact: values.nextContact, tasks: (pendingTasks.data ?? []).map(task => ({ taskId: task.id, expectedRevision: task.revision,
        action: values.tasks?.[task.id]?.action, note: values.tasks?.[task.id]?.note })) });
    const result = CrmLeadConversionPreviewSchema.parse(await request(`${base}/preview`, { method: "post", data: selection, retryAuthentication: false }));
    if (result.leadId !== lead.id || result.leadRevision !== lead.revision) throw Error("CRM conversion preview mismatch");
    if (alive.current) setPreview(result);
  } });
  const busy = editor.busy || operation.busy;
  return <Form form={form} layout="vertical" initialValues={{ kind: lead.kind === "unknown" ? undefined : lead.kind,
    customerChoice: can("customer", "create") ? "create" : "existing", name: lead.name, sourceId: lead.sourceId, lifecycle: "prospect",
    region: "", industry: "", tags: "", contactChoice: "none", opportunityChoice: "none", nextContact: "retain", currency: "CNY" }} {...editor.formProps}>
    <UnsavedChangesGuard dirty={editor.dirty || Boolean(preview) || Boolean(operation.journal.pending)} busy={busy} />
    <FormSection title={text("客户与主体", "Customer and party")}>
      <Form.Item name="kind" label={text("确认主体类型", "Confirm party type")} rules={[{ required: true }]}><Select disabled={busy || operation.locked || lead.kind !== "unknown"}
        options={[{ value: "organization", label: text("企业", "Organization") }, { value: "person", label: text("个人", "Person") }]} /></Form.Item>
      <Form.Item name="customerChoice" label={text("客户去向", "Customer destination")} rules={[{ required: true }]}><Select disabled={busy || operation.locked}
        options={[...(can("customer", "create") ? [{ value: "create", label: text("新建客户", "Create customer") }] : []), { value: "existing", label: text("关联已有客户", "Use existing customer") }]} /></Form.Item>
      {customerChoice === "create" ? <>
        <Form.Item name="name" label={text("客户名称", "Customer name")} rules={[{ required: true, whitespace: true, max: 160 }]}><Input maxLength={160} disabled={busy || operation.locked} /></Form.Item>
        <Form.Item name="sourceId" label={text("客户来源", "Customer source")} rules={[{ required: true }]}><Select options={options.sources.map(source => ({ value: source.id, label: source.name }))} disabled={busy || operation.locked} /></Form.Item>
        <Form.Item name="lifecycle" label={text("客户经营阶段", "Customer lifecycle")} rules={[{ required: true }]}><Select disabled={busy || operation.locked} options={[
          { value: "prospect", label: text("潜在客户", "Prospect") }, { value: "customer", label: text("客户", "Customer") }, { value: "inactive", label: text("暂不经营", "Inactive") }]} /></Form.Item>
        <Form.Item name="region" label={text("地区", "Region")}><Input maxLength={120} disabled={busy || operation.locked} /></Form.Item>
        <Form.Item name="industry" label={text("行业", "Industry")}><Input maxLength={120} disabled={busy || operation.locked} /></Form.Item>
        <Form.Item name="tags" label={text("标签（逗号分隔）", "Tags, separated by commas")}><Input disabled={busy || operation.locked} /></Form.Item>
      </> : <>
        <Input value={search} maxLength={160} aria-label={text("查找本人客户", "Find owned customer")} onChange={event => setSearch(event.target.value)} disabled={busy || operation.locked} />
        <ActionButton label={text("查找客户", "Find customers")} disabled={busy || operation.locked || !kind} onAction={async () => { setAppliedSearch(search); setOffset(0); form.setFieldsValue({ customerId: undefined }); }} />
        {!candidates.error && !candidates.isFetching && <Form.Item name="customerId" label={text("同类型本人客户", "Owned customer of the same type")} rules={[{ required: true }]}><Select disabled={busy || disabled}
          options={candidates.data?.rows.map(row => ({ value: row.id, label: row.name })) ?? []} /></Form.Item>}
        {candidates.error && <Alert type="error" title={text("客户候选暂不可读", "Customer candidates unavailable")} />}
        {offset > 0 && <Button disabled={busy || disabled} onClick={() => { setOffset(offset - 100); form.setFieldsValue({ customerId: undefined }); }}>{text("上一批客户", "Previous customers")}</Button>}
        {candidates.data && offset + 100 < candidates.data.total && <Button disabled={busy || disabled} onClick={() => { setOffset(offset + 100); form.setFieldsValue({ customerId: undefined }); }}>{text("下一批客户", "Next customers")}</Button>}
      </>}
    </FormSection>
    {kind === "organization" && <FormSection title={text("企业联系人", "Organization contact")}>
      <Form.Item name="contactChoice" label={text("联系人去向", "Contact destination")} rules={[{ required: true }]}><Select disabled={busy || operation.locked} options={[
        { value: "none", label: text("暂不建立联系人", "No contact yet") }, ...(can("contact", "create") ? [{ value: "create", label: text("明确新建联系人身份与关系", "Create a contact identity and relationship") }] : []),
        ...(customerChoice === "existing" && can("contact", "read") ? [{ value: "existing", label: text("选择该客户已有联系人", "Use this customer's contact") }] : [])]} /></Form.Item>
      {contactChoice === "create" && <>
        <Form.Item name="displayName" label={text("联系人姓名", "Contact name")} rules={[{ required: true, whitespace: true, max: 160 }]}><Input maxLength={160} disabled={busy || operation.locked} /></Form.Item>
        <Form.Item name="contactTitle" label={text("职务", "Title")}><Input maxLength={120} disabled={busy || operation.locked} /></Form.Item>
        <Form.Item name="contactRole" label={text("业务角色", "Business role")}><Input maxLength={80} disabled={busy || operation.locked} /></Form.Item>
      </>}
      {contactChoice === "existing" && <>
        {!contacts.error && !contacts.isFetching && <Form.Item name="contactId" label={text("有效企业联系人", "Active organization contact")} rules={[{ required: true }]}><Select disabled={busy || disabled}
          options={contacts.data?.rows.filter(row => !row.endedAt).map(row => ({ value: row.id, label: row.displayName })) ?? []} /></Form.Item>}
        {contacts.error && <Alert type="error" title={text("联系人候选暂不可读", "Contact candidates unavailable")} />}
        {contactOffset > 0 && <Button disabled={busy || disabled} onClick={() => { setContactOffset(contactOffset - 100); form.setFieldsValue({ contactId: undefined }); }}>{text("上一批联系人", "Previous contacts")}</Button>}
        {contacts.data && contactOffset + 100 < contacts.data.total && <Button disabled={busy || disabled} onClick={() => { setContactOffset(contactOffset + 100); form.setFieldsValue({ contactId: undefined }); }}>{text("下一批联系人", "Next contacts")}</Button>}
      </>}
    </FormSection>}
    {readTasks && <FormSection title={text("未完待办的逐项去向", "Destination for each pending task")}>
      <Alert type="info" title={text("每项必须明确保留、转交、实际完成或取消。转交保留原截止和提醒时间，原线索保留历史。", "Choose an outcome for every task. Transfers preserve deadlines and reminder times, with source history retained.")} />
      <ActionButton label={text("重新读取未完待办", "Reload pending tasks")} disabled={busy || operation.locked || pendingTasks.isFetching}
        onAction={async () => { setPreview(undefined); const result = await pendingTasks.refetch(); if (result.error) throw result.error; }} />
      {!can("task", "process") && Boolean(pendingTasks.data?.length) && <Alert type="warning" title={text("当前缺少待办处理权限，不能提交转化", "Task processing access is required before conversion")} />}
      <QueryState loading={pendingTasks.isPending || pendingTasks.isFetching} error={pendingTasks.error}
        onRetry={async () => { const result = await pendingTasks.refetch(); if (result.error) throw result.error; }}>
        {pendingTasks.data && !pendingTasks.error && !pendingTasks.isFetching && <Table<CrmLeadTask> rowKey="id" pagination={false} dataSource={pendingTasks.data} columns={[
          { title: text("原待办", "Original task"), render: (_, row) => <DataTableText primary={row.title} secondary={taskWallTime(row.dueAt, options.timeZone)} /> },
          { title: text("明确去向", "Explicit destination"), render: (_, row) => <Form.Item noStyle name={["tasks", row.id, "action"]} rules={[{ required: true }]}>
            <Select disabled={busy || operation.locked} options={[
              { value: "retain", label: taskName("retain") },
              ...(can("task", "create") && can("task", "process") ? [{ value: "customer", label: taskName("customer") },
                ...(opportunityChoice === "create" ? [{ value: "opportunity", label: taskName("opportunity") }] : [])] : []),
              { value: "complete", label: taskName("complete") }, { value: "cancel", label: taskName("cancel") }
            ]} /></Form.Item> },
          { title: text("处置依据", "Disposition evidence"), render: (_, row) => <Form.Item noStyle name={["tasks", row.id, "note"]}
            rules={[{ required: true, whitespace: true, max: 240 }]}><Input disabled={busy || operation.locked} maxLength={240} /></Form.Item> }
        ]} />}
      </QueryState>
    </FormSection>}
    <FormSection title={text("商机与后续安排", "Opportunity and next action")}>
      <Form.Item name="opportunityChoice" label={text("项目去向", "Project destination")} rules={[{ required: true }]}><Select disabled={busy || operation.locked} options={[
        { value: "none", label: text("仅建客户，暂不建商机", "Customer only, no opportunity yet") },
        ...(conversion.data?.opportunity && can("opportunity", "create") ? [{ value: "create", label: text("同次新建商机", "Create an opportunity in this conversion") }] : [])]} /></Form.Item>
      {opportunityChoice === "create" && <>
        <Form.Item name="opportunityTitle" label={text("商机名称", "Opportunity title")} rules={[{ required: true, whitespace: true, max: 160 }]}><Input maxLength={160} disabled={busy || operation.locked} /></Form.Item>
        <Form.Item name="expectedCloseDate" label={text("预计成交日期", "Expected close date")}><Input type="date" disabled={busy || operation.locked} /></Form.Item>
        {conversion.data?.opportunity?.fields.writeAmount && <>
          <Form.Item name="amount" label={text("预计金额（可不填）", "Expected amount, optional")}><Input disabled={busy || operation.locked} /></Form.Item>
          <Form.Item name="currency" label={text("币种", "Currency")}><Select options={CrmCurrencySchema.options.map(value => ({ value, label: value }))} disabled={busy || operation.locked} /></Form.Item>
        </>}
      </>}
      <Form.Item name="nextContact" label={text("原下次联系安排", "Original next contact plan")} rules={[{ required: true }]}><Select disabled={busy || operation.locked} options={[
        { value: "retain", label: text("保留在原线索，不自动建待办", "Keep on the lead without creating a task") },
        ...(lead.nextContactAt && can("task", "create") && can("task", "process") ? [{ value: "customer-task", label: text("按原时间建立本人客户待办", "Create an owned customer task at the original time") }] : [])]} /></Form.Item>
      {lead.nextContactAt && <RecordFacts items={[{ key: "due", label: text("原安排时间", "Original planned time"), value: `${taskWallTime(lead.nextContactAt, options.timeZone).replace("T", " ")} ${options.timeZone}` }]} />}
    </FormSection>
    {can("lead-contact-point", "read") && <FormSection title={text("明确联系点映射", "Explicit contact mapping")}>
      <Alert type="info" title={text("每次最多映射 50 个联系点。未选项留在原线索；未核明的允许保持未知，拒绝保留。", "Map up to 50 contacts. Unselected contacts remain on the lead; unconfirmed consent stays unknown and denials are retained.")} />
      <QueryState loading={points.isPending || points.isFetching} error={points.error} onRetry={async () => { const result = await points.refetch(); if (result.error) throw result.error; }}>
        {points.data && !points.error && !points.isFetching && <Table<CrmLeadContactPoint> rowKey="id" pagination={false} dataSource={points.data.rows} columns={[
          { title: text("原联系方式", "Original contact"), render: (_, row) => <DataTableText primary={row.value} secondary={row.retiredAt ? text("已停用", "Retired") : row.kind} /> },
          { title: text("目标关系", "Target relationship"), render: (_, row) => <Form.Item noStyle name={["points", row.id, "relation"]} initialValue="none"><Select disabled={busy || operation.locked} options={[
            { value: "none", label: text("保留在线索", "Keep on lead") }, { value: "customer", label: text("客户联系点", "Customer contact") },
            ...(kind === "organization" && contactChoice !== "none" ? [{ value: "contact", label: text("所选联系人", "Selected contact") }] : [])]} /></Form.Item> },
          { title: text("允许依据映射", "Consent mapping"), render: (_, row) => <Form.Item noStyle name={["points", row.id, "confirmed"]} initialValue="unknown"><Select disabled={busy || operation.locked} options={[
            { value: "unknown", label: text("尚未核明同一联系对象", "Same contact not confirmed") }, { value: "yes", label: text("已核明同一联系对象及原用途", "Same contact and original purpose confirmed") }]} /></Form.Item> }
        ]} />}
      </QueryState>
      {pointOffset > 0 && <Button disabled={busy || disabled} onClick={() => setPointOffset(pointOffset - 100)}>{text("上一批联系方式", "Previous contacts")}</Button>}
      {points.data && pointOffset + 100 < points.data.total && <Button disabled={busy || disabled} onClick={() => setPointOffset(pointOffset + 100)}>{text("下一批联系方式", "Next contacts")}</Button>}
    </FormSection>}
    {conversion.error && <Alert type="error" title={text("转化配置暂不可读，请重新进入线索。", "Conversion configuration is unavailable. Reopen the lead.")} />}
    <SaveButton label={text("生成转化预览", "Prepare conversion preview")} form={form} onSave={editor.submit} disabled={disabled || busy} />
    {preview && !disabled && <ListSection title={text("提交前预览", "Review before committing")}>
      <RecordFacts items={[
        { key: "customer", label: text(preview.customer.kind === "create" ? "将新建客户" : "将关联客户", "Customer destination"), value: preview.customer.name },
        { key: "contact", label: text("联系人", "Contact"), value: preview.contact.displayName ?? text("暂不建立", "None") },
        { key: "opportunity", label: text("商机", "Opportunity"), value: preview.opportunity.title ?? text("暂不建立", "None") },
        { key: "history", label: text("历史读取", "History access"), value: text("保留原线索，沿原授权读取", "Keep the lead and original authorization") }
      ]} />
      <LeadHistoryLinks leadId={preview.history.leadId} />
      {preview.tasks.length > 0 && <Table<CrmLeadConversionPreview["tasks"][number]> rowKey="taskId" pagination={false} dataSource={preview.tasks} columns={[
        { title: text("原待办", "Original task"), dataIndex: "title" }, { title: text("去向", "Destination"), render: (_, row) => taskName(row.action) },
        { title: text("原截止时间", "Original deadline"), render: (_, row) => taskWallTime(row.dueAt, options.timeZone) },
        { title: text("原提醒时间", "Original reminder time"), render: (_, row) => taskWallTime(row.remindAt ?? row.dueAt, options.timeZone) },
        { title: text("处置依据", "Disposition evidence"), dataIndex: "note" }
      ]} />}
      <Table<CrmLeadConversionPreview["points"][number]> rowKey="pointId" pagination={false} dataSource={preview.points} columns={[
        { title: text("联系方式", "Contact"), dataIndex: "value" }, { title: text("目标", "Target"), render: (_, row) => text(row.relation === "contact" ? "所选联系人" : "客户", row.relation) },
        { title: text("继承允许依据", "Inherited consent"), dataIndex: "inheritedAllowCount" }, { title: text("保留拒绝依据", "Retained denial"), dataIndex: "inheritedDenialCount" }
      ]} />
      <ConfirmAction label={text("确认转化", "Confirm conversion")} prompt={text("按此预览转化？后续在目标对象跟进，明确保留的原待办仍可完成或取消。", "Commit this conversion? Continue on the target records; explicitly retained lead tasks can still be completed or cancelled.")} disabled={disabled || busy}
        onConfirm={() => operation.dispatch(`${base}/commit`, "converted", operationId => CommitCrmLeadConversionSchema.parse({ operationId, previewId: preview.id }))} />
    </ListSection>}
  </Form>;
}
function Page({ leadId }: { leadId: string }) {
  const host = useCorePageHost(), { user } = useAdminSession(), { request, queryKey } = useCoreRequest(), text = useText();
  const operation = useLeadConversionOperation(leadId), enabled = !operation.journal.pending && !operation.journal.blocked && !operation.confirmed && !operation.accessDenied;
  const lead = useQuery({ queryKey: [...queryKey, "lead", leadId], enabled, retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false }, queryFn: async ({ signal }) => {
    const value = CrmLeadSchema.parse(await request(`/leads/${encodeURIComponent(leadId)}`, { signal })); if (value.id !== leadId) throw Error("CRM conversion lead mismatch"); return value;
  } });
  const options = useQuery({ queryKey: [...queryKey, "lead-options"], enabled: enabled && lead.data?.state !== "converted", retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false },
    queryFn: async ({ signal }) => CrmLeadOptionsSchema.parse(await request("/leads/options", { signal })) });
  const mapping = useQuery({ queryKey: [...queryKey, "lead-conversion", leadId], enabled: enabled && lead.data?.state === "converted" && !lead.error && !lead.isFetching,
    retry: false, refetchOnWindowFocus: false, meta: { liveRefresh: false }, queryFn: async ({ signal }) => {
      const result = CrmLeadConversionLookupSchema.parse(await request(`/leads/${encodeURIComponent(leadId)}/conversion`, { signal }));
      if (result.status === "recorded" && result.result.leadId !== leadId) throw Error("CRM conversion mapping mismatch"); return result;
    } });
  return <CorePage summary={text("先预览客户、联系人与后继对象，再按当前权限转化。原历史保留原授权。", "Preview customer, contact and subsequent records before converting. Original history retains its authorization.")}
    actions={[{ id: "back", kind: "navigate", label: text("线索详情", "Lead details"), to: { coreId: CRM_CORE_ID, pageId: "lead-detail", params: { leadId } } }]}>
    <LeadOperationNotice operation={operation} /><UnsavedChangesGuard dirty={Boolean(operation.journal.pending)} busy={operation.busy} />
    {operation.confirmed && <Result result={operation.confirmed} />}
    {enabled && <QueryState loading={lead.isPending || lead.isFetching} error={lead.error} onRetry={async () => { const result = await lead.refetch(); if (result.error) throw result.error; }}>
      {lead.data && !lead.error && !lead.isFetching && (lead.data.state === "converted" ? <QueryState loading={mapping.isPending || mapping.isFetching} error={mapping.error}
        onRetry={async () => { const result = await mapping.refetch(); if (result.error) throw result.error; }}>
        {mapping.data?.status === "recorded" && !mapping.error && !mapping.isFetching && <Result result={mapping.data.result} />}
        {mapping.data?.status === "unavailable" && !mapping.error && <Alert type="error" title={text("原转化映射暂不可读", "Original conversion mapping is unavailable")} />}
      </QueryState> : lead.data.archived || lead.data.state === "invalid" || lead.data.ownerId !== user?.id || !host.canAccess(CRM_CORE_ID, convertPermissions)
        ? <Alert type="info" title={text("当前线索状态、归属或权限不允许转化。", "Current lead state, ownership or access does not allow conversion.")} />
        : <QueryState loading={options.isPending || options.isFetching} error={options.error} onRetry={async () => { const result = await options.refetch(); if (result.error) throw result.error; }} children={null} />)}
    </QueryState>}
    {lead.data && !lead.error && !lead.data.archived && ["new", "following"].includes(lead.data.state) && lead.data.ownerId === user?.id
      && options.data && !options.error && host.canAccess(CRM_CORE_ID, convertPermissions) && !operation.confirmed && !operation.accessDenied
      && <Editor key={lead.data.revision} lead={lead.data} options={options.data} operation={operation} parentUnavailable={lead.isFetching || options.isFetching} />}
  </CorePage>;
}
function LeadConversionPage() {
  const host = useCorePageHost(), { tenant, user } = useAdminSession(), text = useText(), id = CrmIdSchema.safeParse(host.params?.leadId);
  if (!id.success || !tenant?.tenantId || !user?.id) return <CorePage><Alert type="error" title={text("当前线索或身份不可用", "Lead or identity unavailable")} /></CorePage>;
  return <Page key={`${host.lifetimeKey}:${tenant.tenantId}:${user.id}:${id.data}`} leadId={id.data} />;
}
export function crmLeadConversionPages(): CoreAdminContribution<ComponentType>["pages"] {
  return [{ id: "lead-conversion", path: "/leads/:leadId/conversion", title: { default: "线索转化", translations: { "en-US": "Lead conversion" } },
    permissions: readPermissions, component: LeadConversionPage as ComponentType }];
}
