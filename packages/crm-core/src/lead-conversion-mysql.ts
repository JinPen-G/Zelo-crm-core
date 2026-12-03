/** 原线索事务中的转化参加者。事务门面只传递当前 tx，不开启或提交嵌套事务。 */
import { HttpException } from "@nestjs/common";
import type { CoreHostSqlClient } from "@rental-os/core-host/mysql";
import type { PlatformCoreBusinessAudit, PlatformCoreTransaction } from "@rental-os/platform-core-host";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { CrmError, CrmMemberIdSchema } from "./contracts";
import { MysqlCrmRepository } from "./mysql";
import { CrmCustomerService } from "./customer-service";
import { createMysqlCrmCustomerExecution, MysqlCrmCustomerRepository } from "./customer-mysql";
import { CrmContactService } from "./contact-service";
import { createMysqlCrmContactExecution, MysqlCrmContactRepository } from "./contact-mysql";
import { CrmContactPointService, normalizeCrmContactPoint } from "./contact-point-service";
import { createMysqlCrmContactPointExecution } from "./contact-point-mysql";
import { CrmContactPointSchema, type CrmContactPoint } from "./contact-point-contracts";
import { CrmOpportunityService, qualifyCrmOpportunityCreation } from "./opportunity-service";
import { createMysqlCrmOpportunityExecution } from "./opportunity-mysql";
import { CrmCustomerTaskService } from "./customer-task-service";
import { createMysqlCrmCustomerTaskExecution } from "./customer-task-mysql";
import { CRM_MAX_PENDING_CUSTOMER_TASKS } from "./customer-task-contracts";
import { createMysqlCrmLeadContactPointUnit } from "./lead-contact-point-mysql";
import { CrmLeadConversionOptionsSchema, CrmLeadConversionResultSchema, CrmLeadConversionSelectionSchema,
  type CrmLeadConversionSelection, type CrmLeadConversionResult } from "./lead-conversion-contracts";
import type { CrmLeadConversionParticipant, CrmStoredLeadConversionPreview } from "./lead-conversion-service";
import type { CrmLead } from "./lead-contracts";
import type { CrmLeadAccess, CrmLeadRequest } from "./lead-ports";
import type { CrmCustomer } from "./customer-contracts";
import type { CrmContactRecord } from "./contact-service";
import type { CrmStoredLeadContactPoint } from "./lead-contact-point-service";
import type { createCrmCustomerAuthority } from "./customer-platform";
import type { createCrmLeadAuthority } from "./lead-platform";
import type { CrmCustomerExecutionRequest } from "./customer-ports";
import { createMysqlCrmLeadTaskUnit } from "./lead-task-mysql";
import { CrmLeadTaskQuerySchema, CRM_MAX_PENDING_LEAD_TASKS, type CrmLeadTask, type CrmLeadTaskDestination } from "./lead-task-contracts";
import { recordCrmLeadTask } from "./lead-task-service";
import { CRM_MAX_PENDING_OPPORTUNITY_TASKS } from "./opportunity-task-contracts";

const json = (value: unknown): unknown => typeof value === "string" ? JSON.parse(value) : value;
const resultFrom = (value: unknown) => {
  const document = json(value);
  if (!document || typeof document !== "object" || !("result" in document)) throw new CrmError("state_conflict", "转化原映射格式不完整");
  return CrmLeadConversionResultSchema.parse(document.result);
};
const readOnlyAudit = async () => { throw new Error("Conversion preview cannot write domain receipts"); };
type PointPlan = { source: CrmStoredLeadContactPoint; target?: CrmContactPoint; selection: CrmLeadConversionSelection["points"][number];
  held: Set<string> };
export function createMysqlCrmLeadConversionParticipant<Tx extends PlatformCoreTransaction>(tx: Tx, request: CrmLeadRequest,
  input: { access: CrmLeadAccess; customerAuthority: ReturnType<typeof createCrmCustomerAuthority<Tx>>;
    leadAuthority: ReturnType<typeof createCrmLeadAuthority<Tx>>; audit: PlatformCoreBusinessAudit<Tx> }): CrmLeadConversionParticipant {
  const principal = request.principal, { tenantId, userId } = input.access;
  const database: CoreHostSqlClient<Tx> = { $transaction: work => work(tx) };
  const leases = new Map<string, Awaited<ReturnType<typeof input.customerAuthority.authorize>>>();
  const sourceLeases = new Set<{ revalidate(): Promise<void> }>();
  const authority = async (transaction: Tx, command: CrmCustomerExecutionRequest,
    resource: Parameters<typeof input.customerAuthority.authorize>[2] = "customer", extra: readonly string[] = []) => {
    if (transaction !== tx || command.principal !== principal) throw new CrmError("denied", "转化参加者不能更换事务或身份");
    const { principal: _identity, ...scope } = command;
    const key = requestFingerprint([scope, resource, extra]), previous = leases.get(key);
    if (previous) return previous;
    const lease = await input.customerAuthority.authorize(tx, command, resource, extra);
    leases.set(key, lease); return lease;
  };
  const command = (action: "read" | "create" | "update"): CrmCustomerExecutionRequest => ({ principal, action, purpose: "business", mutation: action !== "read" });
  const customers = new CrmCustomerService(createMysqlCrmCustomerExecution(database, { authorize: authority,
    audit: (transaction, receipt) => input.customerAuthority.audit(transaction, receipt) }));
  const contacts = new CrmContactService(createMysqlCrmContactExecution(database, {
    authorize: (transaction, value) => authority(transaction, value, "contact"),
    audit: (transaction, targetTenant, { actorId, fingerprint, result }) => input.audit.recordCoreBusinessReceipt(transaction, {
      tenantId: targetTenant, userId: actorId, coreId: "crm", targetType: "crm-contact", targetId: result.contactId,
      operationId: result.operationId, revision: result.revision, fingerprint, state: result.action })
  }));
  const contactPoints = new CrmContactPointService(createMysqlCrmContactPointExecution(database, {
    authorize: (transaction, value) => authority(transaction, value, "contact-point", [
      ...(value.contact ? ["crm:contact:read"] : []), ...(value.wideDenial ? ["crm:contact-point:scope-denial"] : [])]),
    audit: (transaction, targetTenant, { actorId, fingerprint, result }) => input.audit.recordCoreBusinessReceipt(transaction, {
      tenantId: targetTenant, userId: actorId, coreId: "crm", targetType: "crm-contact-point", targetId: result.pointId,
      operationId: result.operationId, revision: result.revision, fingerprint, state: result.action })
  }));
  const opportunities = new CrmOpportunityService(createMysqlCrmOpportunityExecution({ database, audit: input.audit,
    authorize: (transaction, value) => authority(transaction, value, "opportunity") }));
  const taskExecution = createMysqlCrmCustomerTaskExecution({ database, audit: input.audit,
    authorize: (transaction, value) => authority(transaction, { principal: value.principal,
      action: value.action === "process" ? "update" : value.action, purpose: value.purpose,
      mutation: value.action !== "read", taskProcess: value.action === "process" }, "task", value.action === "create" ? ["crm:task:process"] : []) });
  const tasks = new CrmCustomerTaskService(taskExecution);
  const store = new MysqlCrmRepository(tx, tenantId, readOnlyAudit);
  const ownedCustomer = async (id: string) => {
    const customer = await customers.read(principal, id);
    if (customer.ownerId !== userId || customer.archived) throw new CrmError("not_found", "转化目标不在当前本人有效客户范围");
    return customer;
  };
  const contact = async (customerId: string, contactId: string) => {
    await authority(tx, command("read"), "contact"); await ownedCustomer(customerId);
    const value = await new MysqlCrmContactRepository(tx, tenantId, readOnlyAudit).contact(customerId, contactId);
    if (!value || value.relation.endedAt) throw new CrmError("not_found", "转化联系人不在当前有效关系内"); return value;
  };
  const targetPoint = async (customerId: string, contactId: string | undefined, source: CrmStoredLeadContactPoint) => {
    const relationKey = contactId ? `contact:${contactId}` : "customer";
    const [row] = await tx.$queryRaw<Array<{ id: string; revision: number | bigint; normalized: string; value: unknown }>>`
      SELECT id,revision,normalized,value FROM crm_contact_points WHERE tenant_id=${tenantId} AND customer_id=${customerId}
        AND relation_key=${relationKey} AND kind=${source.point.kind} AND normalized=${source.normalized} FOR UPDATE`;
    if (!row) return; const point = CrmContactPointSchema.parse(json(row.value));
    if (point.id !== row.id || point.customerId !== customerId || point.contactId !== contactId || point.revision !== Number(row.revision)
      || point.kind !== source.point.kind || normalizeCrmContactPoint(point.kind, point.value) !== row.normalized)
      throw new CrmError("state_conflict", "转化目标联系点与主关联不一致");
    return point;
  };
  let plan: { leadId: string; selection: CrmLeadConversionSelection; customer?: CrmCustomer; contact?: CrmContactRecord;
    points: PointPlan[]; tasks: CrmLeadTask[] } | undefined;
  const sourceTasks = async (lead: CrmLead, selection: CrmLeadConversionSelection) => {
    if (!input.access.leadTasksAvailable) {
      if (selection.tasks.length) throw new CrmError("denied", "当前绑定尚未提供线索待办转化");
      return [];
    }
    if (lead.ownerId !== userId || lead.tenantId !== tenantId) throw new CrmError("not_found", "待办不在本人线索范围");
    const unit = createMysqlCrmLeadTaskUnit(tx, input.access, lead.id, async () => lead, input.audit);
    const count = await unit.pendingCount();
    if (count > CRM_MAX_PENDING_LEAD_TASKS) throw new CrmError("state_conflict", "原线索未完待办超出单次转化上限");
    if (!count) {
      if (selection.tasks.length) throw new CrmError("revision_conflict", "所选线索待办已处置，请重新预览");
      return [];
    }
    const lease = await input.leadAuthority.authorize(tx, { principal, action: "read", purpose: "business", task: { action: "process" } });
    sourceLeases.add(lease);
    const pending = await unit.list(CrmLeadTaskQuerySchema.parse({ state: "pending" }), CRM_MAX_PENDING_LEAD_TASKS + 1);
    if (pending.length !== count || selection.tasks.length !== count || new Set(selection.tasks.map(row => row.taskId)).size !== count)
      throw new CrmError("revision_conflict", "请为当前全部未完线索待办明确选择去向");
    for (const entry of selection.tasks) {
      const task = pending.find(row => row.id === entry.taskId);
      if (!task || task.revision !== entry.expectedRevision || task.revision >= Number.MAX_SAFE_INTEGER)
        throw new CrmError("revision_conflict", "原线索待办或修订已变化");
      if (entry.action === "opportunity" && selection.opportunity.kind !== "create")
        throw new CrmError("state_conflict", "转交商机待办必须明确建立目标商机");
    }
    return pending;
  };
  const sourcePoints = async (lead: CrmLead, selection: CrmLeadConversionSelection, customer: CrmCustomer | undefined, existingContact: CrmContactRecord | undefined) => {
    if (!selection.points.length) return [];
    const sourceLease = await input.leadAuthority.authorize(tx, { principal, action: "read", purpose: "business", contactPoint: { action: "read", wideDenial: false } });
    sourceLeases.add(sourceLease);
    await authority(tx, command("read"), "contact-point", selection.points.some(point => point.relation === "contact") ? ["crm:contact:read"] : []);
    const source = createMysqlCrmLeadContactPointUnit(tx, input.access, lead.id, async () => lead, input.audit), seen = new Set<string>(), result: PointPlan[] = [];
    for (const entry of selection.points) {
      if (seen.has(entry.pointId) || entry.relation === "contact" && selection.contact.kind === "none")
        throw new CrmError("state_conflict", "联系点映射重复或尚未选择目标联系人");
      seen.add(entry.pointId); const value = await source.read(entry.pointId);
      if (!value) throw new CrmError("not_found", "原联系点不在本线索内");
      const target = customer && (entry.relation === "customer" || existingContact)
        ? await targetPoint(customer.id, entry.relation === "contact" ? existingContact!.relation.id : undefined, value) : undefined;
      if (!target) await authority(tx, command("create"), "contact-point");
      if (!target && value.point.retiredAt || value.point.preferences.some(p => p.decision === "denied" || entry.confirmedSameContact && p.decision === "allowed" && !value.point.retiredAt))
        await authority(tx, command("update"), "contact-point", [
          ...(entry.relation === "contact" ? ["crm:contact:read"] : []),
          ...(value.point.preferences.some(p => p.decision === "denied" && p.scope !== "relationship") ? ["crm:contact-point:scope-denial"] : [])]);
      const held = new Set<string>();
      for (const preference of value.point.preferences) if (await source.hasHold(value, preference.channel, preference.purpose)) held.add(`${preference.channel}:${preference.purpose}`);
      result.push({ source: value, target, selection: entry, held });
    }
    return result;
  };
  return {
    async customers(query) {
      await authority(tx, command("read"));
      return new MysqlCrmCustomerRepository(tx, tenantId, readOnlyAudit).list(query, userId);
    },
    async options() {
      try {
        const lease = await authority(tx, command("read"), "opportunity"), settings = await store.settings();
        if (!settings || !lease.opportunityFields) throw new CrmError("state_conflict", "CRM 配置或商机字段范围缺失");
        const pipeline = await store.pipeline(settings.pipelineVersion);
        if (!pipeline) throw new CrmError("state_conflict", "当前销售流程缺失");
        return CrmLeadConversionOptionsSchema.parse({ opportunity: { pipelineVersion: pipeline.version, stageName: pipeline.stages[0].name,
          defaultCurrency: settings.defaultCurrency, fields: lease.opportunityFields } });
      } catch (error) {
        if (error instanceof CrmError && error.code === "denied" || error instanceof HttpException && error.getStatus() === 403) return {};
        throw error;
      }
    },
    async prepare(lead, selection) {
      if (lead.ownerId !== userId || selection.kind === "person" && selection.contact.kind !== "none")
        throw new CrmError("state_conflict", "转化需要本人线索，个人客户不再建立企业联系人关系");
      const settings = await store.settings(); if (!settings) throw new CrmError("not_initialized", "CRM 尚未配置");
      let customer: CrmCustomer | undefined, existingContact: CrmContactRecord | undefined, identity: unknown;
      if (selection.customer.kind === "existing") {
        customer = await ownedCustomer(selection.customer.id);
        if (customer.kind !== selection.kind || customer.revision !== selection.customer.expectedRevision)
          throw new CrmError("revision_conflict", "客户主体类型或修订与转化选择不一致");
      } else {
        await authority(tx, command("create"));
        const sourceId = selection.customer.fields.sourceId;
        if (!settings.sources.some(source => source.id === sourceId && source.active))
          throw new CrmError("state_conflict", "新客户来源已停用，请重新选择");
      }
      if (selection.contact.kind === "existing") {
        if (!customer) throw new CrmError("state_conflict", "已有联系人必须属于所选已有企业客户");
        existingContact = await contact(customer.id, selection.contact.id);
        if (existingContact.relation.revision !== selection.contact.expectedRevision) throw new CrmError("revision_conflict", "联系人关系已变化");
      } else if (selection.contact.kind === "create") {
        await authority(tx, command("create"), "contact");
        const selected = selection.contact.fields.identity;
        if (selected.kind !== "new") {
          const source = await ownedCustomer(selected.customerId);
          if (selected.kind === "personalCustomer" && source.kind !== "person" || selected.kind === "contact" && source.kind !== "organization")
            throw new CrmError("state_conflict", "联系人身份来源类型不一致");
          identity = selected.kind === "contact" ? { customer: source, contact: await contact(source.id, selected.contactId) } : source;
        }
      }
      let opportunity: { kind: "none" | "create"; title?: string; pipelineVersion?: number; stageName?: string } = { kind: "none" }, pipelineSnapshot: unknown;
      if (selection.opportunity.kind === "create") {
        const lease = await authority(tx, command("create"), "opportunity");
        const pipeline = await store.pipeline(settings.pipelineVersion);
        if (!pipeline || !lease.opportunityFields) throw new CrmError("state_conflict", "当前销售流程不可用");
        const { stage } = qualifyCrmOpportunityCreation({ operationId: "preview", ...selection.opportunity.fields }, pipeline, lease.opportunityFields);
        opportunity = { kind: "create", title: selection.opportunity.fields.title, pipelineVersion: pipeline.version, stageName: stage.name }; pipelineSnapshot = pipeline;
      }
      const pending = await sourceTasks(lead, selection);
      const customerTaskCount = selection.tasks.filter(row => row.action === "customer").length + (selection.nextContact === "customer-task" ? 1 : 0);
      const opportunityTaskCount = selection.tasks.filter(row => row.action === "opportunity").length;
      if (opportunityTaskCount) {
        if (opportunityTaskCount > CRM_MAX_PENDING_OPPORTUNITY_TASKS) throw new CrmError("state_conflict", "目标商机待办已达到上限");
        await authority(tx, { ...command("create"), opportunityLifecycle: "task-create" }, "opportunity");
      }
      if (selection.nextContact === "customer-task" && !lead.nextContactAt)
        throw new CrmError("state_conflict", "原线索没有下次联系安排");
      if (customerTaskCount) {
        if (customerTaskCount > CRM_MAX_PENDING_CUSTOMER_TASKS) throw new CrmError("state_conflict", "目标客户待办超出单次上限");
        await authority(tx, command("create"), "task", ["crm:task:process"]);
        if (customer) await taskExecution.run({ principal, customerId: customer.id, action: "create", purpose: "business", includeArchived: false }, async unit => {
          if (await unit.pendingCount() + customerTaskCount > CRM_MAX_PENDING_CUSTOMER_TASKS) throw new CrmError("state_conflict", "目标客户的未完待办已达到上限");
        });
      }
      const points = await sourcePoints(lead, selection, customer, existingContact);
      plan = { leadId: lead.id, selection, customer, contact: existingContact, points, tasks: pending };
      return { fingerprint: requestFingerprint([lead, selection, settings, customer ?? null, existingContact ?? null, identity ?? null,
          pipelineSnapshot ?? null, points.map(point => [point.source, point.target ?? null, [...point.held].sort()]), pending]),
        projection: { kind: selection.kind, customer: customer ? { kind: "existing", id: customer.id, name: customer.name, revision: customer.revision }
          : { kind: "create", name: selection.customer.kind === "create" ? selection.customer.fields.name : "" },
          contact: existingContact ? { kind: "existing", id: existingContact.relation.id, displayName: existingContact.relation.displayName }
            : selection.contact.kind === "create" ? { kind: "create", displayName: selection.contact.fields.displayName } : { kind: "none" },
          opportunity, points: points.map(({ source, target, selection: entry, held }) => ({ pointId: source.point.id, pointRevision: source.point.revision,
            kind: source.point.kind, value: source.point.value, relation: entry.relation, ...(target ? { targetPointId: target.id } : {}),
            confirmedSameContact: entry.confirmedSameContact, retired: Boolean(source.point.retiredAt),
            inheritedAllowCount: source.point.preferences.filter(p => p.decision === "allowed" && entry.confirmedSameContact && !source.point.retiredAt && !held.has(`${p.channel}:${p.purpose}`)).length,
            inheritedDenialCount: source.point.preferences.filter(p => p.decision === "denied").length })),
          nextContact: { action: selection.nextContact, dueAt: lead.nextContactAt },
          tasks: selection.tasks.map(entry => { const task = pending.find(row => row.id === entry.taskId)!;
            return { ...entry, title: task.title, dueAt: task.dueAt, ...(task.remindAt === undefined ? {} : { remindAt: task.remindAt }) }; }),
          history: { leadId: lead.id, policy: "source_permissions" } } };
    },
    async execute(lead, selection, operationId, conversionId) {
      if (!plan || plan.leadId !== lead.id || requestFingerprint(plan.selection) !== requestFingerprint(selection))
        throw new CrmError("denied", "转化尚未核定同一事务方案");
      const childKey = (tag: string) => requestFingerprint(["crm-lead-conversion", operationId, tag]).slice(0, 36);
      let customer = plan.customer;
      if (selection.customer.kind === "create") {
        const created = await customers.create(principal, { operationId: childKey("customer"), kind: selection.kind, ...selection.customer.fields });
        customer = await ownedCustomer(created.customerId);
      }
      if (!customer) throw new CrmError("state_conflict", "转化客户缺失");
      let contactId = plan.contact?.relation.id ?? null;
      if (selection.contact.kind === "create") contactId = (await contacts.create(principal, customer.id,
        { operationId: childKey("contact"), ...selection.contact.fields })).contactId;
      const pointResults: CrmLeadConversionResult["points"] = [];
      for (const entry of plan.points) {
        const relation = { ...(entry.selection.relation === "contact" ? { contactId: contactId! } : {}) };
        let point = entry.target, created = false;
        if (!point) {
          await contactPoints.create(principal, customer.id, { operationId: childKey(`point:${entry.source.point.id}`), ...relation,
            kind: entry.source.point.kind, value: entry.source.point.value, source: entry.source.point.source });
          point = await targetPoint(customer.id, relation.contactId, entry.source); created = true;
        }
        if (!point) throw new CrmError("state_conflict", "转化联系点缺失");
        for (const evidence of entry.source.point.preferences) {
          const previous = point.preferences.find(p => p.channel === evidence.channel && p.purpose === evidence.purpose);
          if (evidence.decision === "unknown" || previous?.decision === "denied" || evidence.decision === "allowed"
            && (!entry.selection.confirmedSameContact || entry.source.point.retiredAt || point.retiredAt || entry.held.has(`${evidence.channel}:${evidence.purpose}`)
              || previous && Date.parse(previous.observedAt) > Date.parse(evidence.observedAt))) continue;
          await contactPoints.change(principal, customer.id, point.id, { ...relation, operationId: childKey(`evidence:${entry.source.point.id}:${evidence.channel}:${evidence.purpose}`),
            expectedRevision: point.revision, action: "preference", evidence: { channel: evidence.channel, purpose: evidence.purpose, decision: evidence.decision,
              scope: evidence.scope, source: evidence.source, observedAt: evidence.observedAt } });
          point = (await targetPoint(customer.id, relation.contactId, entry.source))!;
        }
        if (created && entry.source.point.retiredAt && !point.retiredAt) {
          await contactPoints.change(principal, customer.id, point.id, { ...relation, operationId: childKey(`retire:${entry.source.point.id}`), expectedRevision: point.revision, action: "retire" });
          point = (await targetPoint(customer.id, relation.contactId, entry.source))!;
        }
        pointResults.push({ sourcePointId: entry.source.point.id, sourceRevision: entry.source.point.revision, targetPointId: point.id, targetRevision: point.revision });
      }
      const opportunityId = selection.opportunity.kind === "create" ? (await opportunities.create(principal, customer.id,
        { operationId: childKey("opportunity"), ...selection.opportunity.fields })).opportunityId : null;
      const taskId = selection.nextContact === "customer-task" ? (await tasks.create(principal, customer.id,
        { operationId: childKey("next-contact"), title: lead.name, dueAt: lead.nextContactAt })).taskId : null;
      const source = createMysqlCrmLeadTaskUnit(tx, input.access, lead.id, async () => lead, input.audit);
      const taskResults: CrmLeadConversionResult["tasks"] = [];
      for (const entry of selection.tasks) {
        const original = plan.tasks.find(row => row.id === entry.taskId);
        if (!original) throw new CrmError("revision_conflict", "转化待办不在已核定方案中");
        const now = new Date().toISOString();
        let destination: CrmLeadTaskDestination | undefined;
        if (entry.action === "customer") destination = { objectType: "customer", objectId: customer.id,
          taskId: (await tasks.create(principal, customer.id, { operationId: childKey(`task-target:${original.id}`), title: original.title,
            dueAt: original.dueAt, ...(original.remindAt === undefined ? {} : { remindAt: original.remindAt }) })).taskId };
        else if (entry.action === "opportunity") {
          if (!opportunityId) throw new CrmError("state_conflict", "转化待办没有目标商机");
          const receipt = await opportunities.createTask(principal, customer.id, opportunityId, { operationId: childKey(`task-target:${original.id}`),
            title: original.title, dueAt: original.dueAt, ...(original.remindAt === undefined ? {} : { remindAt: original.remindAt }) });
          if (!receipt.taskId) throw new CrmError("state_conflict", "目标商机待办缺少原编号");
          destination = { objectType: "opportunity", objectId: opportunityId, taskId: receipt.taskId };
        }
        const task: CrmLeadTask = { ...original, revision: original.revision + 1, updatedAt: now,
          ...(entry.action === "retain" ? { conversion: { id: conversionId, action: "retained", at: now } }
            : { state: destination ? "transferred" : entry.action === "complete" ? "completed" : "cancelled",
              resolution: { by: userId, at: now, note: entry.note },
              ...(destination ? { conversion: { id: conversionId, action: "transferred", at: now, destination } } : {}) }) };
        await source.update(task, original.revision);
        await recordCrmLeadTask(source, principal, childKey(`task-source:${original.id}`), requestFingerprint([operationId, entry, original]), {
          task, action: entry.action === "retain" ? "retained" : destination ? "transferred" : entry.action === "complete" ? "completed" : "cancelled",
          actorId: userId, at: now, reason: entry.note });
        taskResults.push({ sourceTaskId: original.id, sourceRevision: original.revision, resultRevision: task.revision, action: entry.action,
          ...(destination ? { destination } : {}) });
      }
      return { operationId, action: "converted", leadId: lead.id, conversionId, customerId: customer.id, partyId: customer.partyId,
        contactId, opportunityId, taskId, points: pointResults, tasks: taskResults };
    },
    async savePreview(preview) {
      const count = await tx.$executeRaw`INSERT INTO crm_lead_conversion_previews(tenant_id,id,lead_id,actor_id,fingerprint,expires_at,consumed,value)
        VALUES(${tenantId},${preview.id},${preview.leadId},${preview.actorId},${preview.fingerprint},${new Date(preview.expiresAt)},FALSE,${JSON.stringify(preview.selection)})`;
      if (count !== 1) throw new CrmError("state_conflict", "转化预览未保存");
    },
    async preview(id) {
      const [row] = await tx.$queryRaw<Array<{ leadId: string; actorId: string; fingerprint: string; expiresAt: Date; consumed: number | bigint | boolean; value: unknown }>>`
        SELECT lead_id AS leadId,actor_id AS actorId,fingerprint,expires_at AS expiresAt,consumed,value
        FROM crm_lead_conversion_previews WHERE tenant_id=${tenantId} AND id=${id} FOR UPDATE`;
      return row ? { id, leadId: row.leadId, actorId: CrmMemberIdSchema.parse(row.actorId), fingerprint: row.fingerprint,
        expiresAt: row.expiresAt.toISOString(), consumed: Boolean(row.consumed), selection: CrmLeadConversionSelectionSchema.parse(json(row.value)) } : undefined;
    },
    async consume(preview) {
      return await tx.$executeRaw`UPDATE crm_lead_conversion_previews SET consumed=TRUE WHERE tenant_id=${tenantId} AND id=${preview.id}
        AND lead_id=${preview.leadId} AND actor_id=${userId} AND fingerprint=${preview.fingerprint} AND consumed=FALSE AND expires_at=${new Date(preview.expiresAt)}` === 1;
    },
    async original(operationId) {
      const [row] = await tx.$queryRaw<Array<{ actorId: string; leadId: string; id: string; value: unknown }>>`
        SELECT actor_id AS actorId,lead_id AS leadId,id,value FROM crm_lead_conversions WHERE tenant_id=${tenantId} AND operation_id=${operationId}`;
      if (!row) return; const result = resultFrom(row.value);
      if (result.operationId !== operationId || result.leadId !== row.leadId || result.conversionId !== row.id) throw new CrmError("state_conflict", "原转化结果关联不一致");
      return { actorId: CrmMemberIdSchema.parse(row.actorId), result };
    },
    async mapping(leadId) {
      const [row] = await tx.$queryRaw<Array<{ id: string; value: unknown }>>`SELECT id,value FROM crm_lead_conversions WHERE tenant_id=${tenantId} AND lead_id=${leadId}`;
      if (!row) return; const result = resultFrom(row.value);
      if (result.leadId !== leadId || result.conversionId !== row.id) throw new CrmError("state_conflict", "转化映射关联不一致"); return result;
    },
    async saveResult(result, selection) {
      const count = await tx.$executeRaw`INSERT INTO crm_lead_conversions(tenant_id,id,lead_id,operation_id,actor_id,customer_id,value)
        VALUES(${tenantId},${result.conversionId},${result.leadId},${result.operationId},${userId},${result.customerId},
          ${JSON.stringify({ result, selection, sourcePoints: plan?.points.map(point => point.source.point) ?? [] })})`;
      if (count !== 1) throw new CrmError("state_conflict", "转化原映射未保存");
    },
    async revalidate() { for (const lease of [...leases.values(), ...sourceLeases]) await lease.revalidate(); }
  };
}
