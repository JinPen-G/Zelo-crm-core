/** 来源Core通过窄参加者提供原完成事实；CRM沿原Activity/Task服务提交，不导入来源行业实现。
 * 协作只保留显式关系与步骤定位，调度/unknown/领取仍归同一个公共Automation运行器。 */
import { createHash } from "node:crypto";
import { ConflictException, ForbiddenException } from "@nestjs/common";
import type { CoreManifest, CorePrincipal } from "@rental-os/core-contracts";
import { CORE_EVENT_FORMAT, CoreEventEnvelopeSchema, registerCoreEvents, type CoreEventEnvelope,
  type CoreEventRegistry } from "@rental-os/core-contracts/events";
import { registerCoreAutomationActions, AutomationRuleDefinitionSchema, type AutomationActionInvocation,
  type AutomationActor, type AutomationObservationPurpose, type AutomationRuleDefinition,
  type CoreAutomationActionParticipant } from "@rental-os/core-contracts/automation";
import { registerCoreCollaborations, type CollaborationDefinition, type CollaborationObjectParticipant,
  type CollaborationRun } from "@rental-os/core-contracts/collaboration";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import type { PlatformCoreTransaction } from "@rental-os/platform-core-host";
import { AUTOMATION_TRANSACTION_OPTIONS, automationActionInput, parseAutomationJson, readAutomationExecution, readAutomationVersion,
  withAutomationDelegate, type AutomationDatabase, type AutomationIdentityReader, type AutomationCoreParticipants,
  type AutomationEventCommitAuthority, type AutomationEventHandoff } from "@rental-os/platform-server/automation";
import { CollaborationObjects, CollaborationRuns, type CollaborationCoreParticipants } from "@rental-os/platform-server/collaboration";
import { CRM_CORE_ID, CRM_CORE_VERSION, CrmError } from "./contracts";
import { CrmActivitySchema, CrmCreateFollowUpSchema, CrmRecordServiceSchema, type CrmServiceSource } from "./timeline-contracts";
import type { CrmTimelineService, CrmTimelineRequest, CrmTimelineContext } from "./timeline-service";
import type { createCrmTimelineAuthority } from "./timeline-platform";
import { MysqlCrmTimelineStore } from "./timeline-mysql";
import type { ServicePrincipal } from "@rental-os/core-contracts/service-identities";
import { createCrmCollaborationServices } from "./collaboration-services";
export { CrmServiceRecordedReadSchema } from "./collaboration-services";

export interface CrmServiceSourceParticipant<Tx extends PlatformCoreTransaction> {
  manifest: CoreManifest; events: CoreEventRegistry; authority: AutomationEventCommitAuthority<Tx>;
  trigger: CollaborationDefinition["steps"][number]["trigger"];
  definition: CollaborationDefinition["source"]; object: CollaborationObjectParticipant<Tx>;
  assertAccess(transaction: Tx, actor: AutomationActor, purpose: AutomationObservationPurpose): Promise<void>;
  eventFields: AutomationCoreParticipants<Tx>["eventFields"];
  /** 原来源必须同时确认本事件、原业务收据和当前对象/字段可读范围。 */
  confirm(transaction: Tx, actor: AutomationActor, event: CoreEventEnvelope, purpose: AutomationObservationPurpose): Promise<CrmServiceSource>;
  /** 可选服务身份观察，缺失时服务/Webhook不可用，普通人类协作保持原入口。 */
  services?: { confirm(transaction: Tx, principal: ServicePrincipal, event: CoreEventEnvelope, purpose: AutomationObservationPurpose): Promise<CrmServiceSource> };
}
export const crmCollaborationOperationId = (key: string) => `auto${createHash("sha256").update(`crm-collaboration:${key}`).digest("hex").slice(0, 32)}`;
const principal = (actor: AutomationActor): CorePrincipal => ({ tenantId: actor.tenantId, subjectId: actor.userId, audience: "operator" });
class WaitingMapping extends Error {}
type Action = "activity.recordService" | "task.createFollowUp";
const actionIds = { "activity.recordService": "activity.record-service", "task.createFollowUp": "task.create-follow-up" } as const;

export function createCrmServiceCollaboration<Tx extends PlatformCoreTransaction>(input: {
  database: AutomationDatabase<Tx>; identities: AutomationIdentityReader<Tx>; manifest: CoreManifest;
  source: CrmServiceSourceParticipant<Tx>; object: CollaborationObjectParticipant<Tx>; timeline: CrmTimelineService<Tx>;
  /** 同一宿主在完整注册后供给原handoff；不装配时业务拒绝，不能丢弃成功事件。 */
  handoff(): AutomationEventHandoff<Tx>;
  serviceReads?: ReturnType<typeof createCrmTimelineAuthority<Tx>>["serviceReads"];
}) {
  const source = input.source;
  if (input.manifest.id !== CRM_CORE_ID || input.manifest.version !== CRM_CORE_VERSION || source.manifest.id === CRM_CORE_ID
    || source.definition.coreId !== source.manifest.id || source.trigger.coreId !== source.manifest.id)
    throw new Error("crm_collaboration_source_invalid");
  const ownEvents = registerCoreEvents([{ manifest: input.manifest, contribution: { coreId: CRM_CORE_ID, implementationVersion: CRM_CORE_VERSION,
    events: [{ type: "service.recorded", version: 1, title: "原完成服务已登记", objectType: "customer", ordering: "unordered",
      readPermissions: [{ resource: "customer", action: "read" }, { resource: "activity", action: "read" }], fields: [
        { id: "collaborationId", type: "text", maxLength: 128, required: true, nullable: false },
        { id: "activityId", type: "text", maxLength: 36, required: true, nullable: false },
        { id: "customerRevision", type: "number", required: true, nullable: false }
      ] }] } }]);
  const events: CoreEventRegistry = { get entries() { return [...source.events.entries, ...ownEvents.entries]; },
    resolve: (coreId, type, version) => coreId === CRM_CORE_ID ? ownEvents.resolve(coreId, type, version) : source.events.resolve(coreId, type, version) };
  const actions = registerCoreAutomationActions([{ manifest: input.manifest, contribution: { coreId: CRM_CORE_ID,
    implementationVersion: CRM_CORE_VERSION, actions: [
      { id: actionIds["activity.recordService"], version: 1, title: "登记原租赁服务完成事实", approval: "not_required", retry: "never", input: [],
        permissions: [{ resource: "customer", action: "read" }, { resource: "activity", action: "record" }] },
      { id: actionIds["task.createFollowUp"], version: 1, title: "沿原服务记录建立本人跟进", approval: "not_required", retry: "never",
        permissions: [{ resource: "customer", action: "read" }, { resource: "task", action: "create" }, { resource: "task", action: "process" }], input: [
          { id: "collaborationId", type: "text", maxLength: 128, required: true, nullable: false },
          { id: "activityId", type: "text", maxLength: 36, required: true, nullable: false },
          { id: "title", type: "text", maxLength: 160, required: true, nullable: false },
          { id: "delayDays", type: "number", required: true, nullable: false }
        ] }
    ] } }]);
  const definition: CollaborationDefinition = { id: `${source.manifest.id}.service-followup`, version: 1,
    title: "服务完成后登记CRM记录与跟进", source: source.definition,
    target: { coreId: CRM_CORE_ID, implementationVersion: CRM_CORE_VERSION, objectType: "customer", fields: ["name", "kind", "lifecycle"] },
    steps: [ { id: "record-service", title: "登记服务记录", trigger: source.trigger, action: { coreId: CRM_CORE_ID, id: actionIds["activity.recordService"], version: 1 } },
      { id: "follow-up", title: "建立后续跟进", trigger: { coreId: CRM_CORE_ID, type: "service.recorded", version: 1 },
        action: { coreId: CRM_CORE_ID, id: actionIds["task.createFollowUp"], version: 1 } } ] };
  const registry = registerCoreCollaborations({ manifests: [source.manifest, input.manifest], events, actions, definitions: [definition] });
  const objects = new CollaborationObjects([source.object, input.object]), runs = new CollaborationRuns(registry, objects);
  const active = new WeakMap<Tx, { invocation: AutomationActionInvocation; action: Action; run: CollaborationRun; executing: boolean }>();
  const store = (tx: Tx, tenantId: string) => new MysqlCrmTimelineStore(tx, tenantId, async () => { throw new Error("crm_receipt_read_only"); });
  const denied = (error: unknown): never => {
    if (error instanceof CrmError && ["denied", "not_found"].includes(error.code)) throw new ForbiddenException("CRM当前对象或字段不可读");
    throw error;
  };
  const context = <T>(tx: Tx, actor: AutomationActor, action: Action | "read", purpose: AutomationObservationPurpose,
    work: (context: CrmTimelineContext) => Promise<T>): Promise<T> =>
    input.timeline.execution.join(tx, { principal: principal(actor), action, purpose, authentication: "automation" }, work).catch(denied);
  async function event(tx: Tx, tenantId: string, id: string): Promise<CoreEventEnvelope> {
    const rows = await tx.$queryRaw<Array<{ envelope: unknown }>>`SELECT envelope FROM automation_events WHERE tenantId=${tenantId} AND id=${id}`;
    if (rows.length !== 1) throw new ForbiddenException("协作原事件不可用");
    const value = CoreEventEnvelopeSchema.parse(parseAutomationJson(rows[0].envelope));
    if (value.tenantId !== tenantId) throw new ForbiddenException("协作原事件不属于当前租户");
    return value;
  }
  const actorOf = (request: CrmTimelineRequest): AutomationActor => ({ tenantId: request.principal.tenantId, userId: request.principal.subjectId, audience: "operator" });
  async function locate(tx: Tx, invocation: AutomationActionInvocation, action: Action) {
    const run = action === "activity.recordService" ? await runs.begin(tx, invocation, definition.id, definition.version)
      : await runs.read(tx, invocation.actor.tenantId, String(invocation.input.collaborationId));
    if (!run) throw new ForbiddenException("缺少首步原协作记录");
    if (action === "task.createFollowUp") {
      if (invocation.input.activityId !== invocation.event?.payload.activityId
        || invocation.input.collaborationId !== invocation.event?.payload.collaborationId) throw new ForbiddenException("后续动作不能改派原服务记录");
      await runs.bind(tx, run, invocation, "follow-up");
    }
    return run;
  }
  async function command(tx: Tx, invocation: AutomationActionInvocation, action: Action, run: CollaborationRun) {
    if (!run.mapping) throw new WaitingMapping("crm_collaboration_waiting_mapping");
    const common = { operationId: crmCollaborationOperationId(invocation.actionKey), customerId: run.mapping.target.objectId,
      customerRevision: Number(run.mapping.target.revision), collaborationId: run.id };
    if (action === "activity.recordService") return CrmRecordServiceSchema.parse({ ...common, sourceEventId: run.sourceEventId });
    const days = invocation.input.delayDays;
    if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 30) throw new ConflictException("跟进间隔须为1至30个24小时时长");
    const activity = await store(tx, invocation.actor.tenantId).activity(String(invocation.input.activityId));
    if (!activity || activity.collaborationId !== run.id) throw new ForbiddenException("原服务记录与本协作不符");
    return CrmCreateFollowUpSchema.parse({ ...common, activityId: activity.id, assigneeId: invocation.actor.userId,
      dueAt: new Date(new Date(activity.recordedAt).getTime() + days * 86_400_000).toISOString(), title: invocation.input.title });
  }
  async function prepare(tx: Tx, invocation: AutomationActionInvocation, action: Action, executing = false) {
    const run = await locate(tx, invocation, action);
    if (!run.mapping) throw new WaitingMapping("crm_collaboration_waiting_mapping");
    return runs.withReady(tx, run, invocation, "business", async current => {
      const values = await command(tx, invocation, action, current);
      active.set(tx, { invocation, action, run: current, executing });
      try {
        const facts = await context(tx, invocation.actor, action, "business", async currentContext => action === "activity.recordService"
          ? input.timeline.inspectRecordService(currentContext, values) : input.timeline.inspectFollowUp(currentContext, values));
        return { run: current, values, hash: runs.preparationHash(current, invocation, requestFingerprint({ values, facts })) };
      } finally { active.delete(tx); }
    });
  }
  const participants = (["activity.recordService", "task.createFollowUp"] as const).map(action => {
    const participant: CoreAutomationActionParticipant<Tx> = { coreId: CRM_CORE_ID, actionId: actionIds[action], version: 1,
      async withCurrentAuthority(request, purpose, work) {
        if (purpose === "prepare") {
          // 仅把同源原执行和关系定位独立提交。目标停用/短暂不可用或后续prepare失败
          // 不抹去协作；该事务不写业务、不授执行权，也不提交失败业务的部分结果。
          await input.database.$transaction(tx => withAutomationDelegate(tx, input.identities, request.actor, async () => {
            const execution = await readAutomationExecution(tx, request.actor.tenantId, request.executionId);
            if (!execution?.eventId) throw new ForbiddenException("协作缺少原事件执行");
            const original = await event(tx, request.actor.tenantId, execution.eventId);
            const version = await readAutomationVersion(tx, request.actor.tenantId, execution.ruleId, execution.ruleVersion);
            const rule = AutomationRuleDefinitionSchema.parse(parseAutomationJson(version.definition));
            await locate(tx, { ...request, event: original, input: automationActionInput(rule, original, actions) }, action);
          }), AUTOMATION_TRANSACTION_OPTIONS);
        }
        return input.database.$transaction(tx => withAutomationDelegate(tx, input.identities, request.actor,
          () => work(tx)), AUTOMATION_TRANSACTION_OPTIONS);
      },
      async prepare(tx, invocation) {
        const result = await prepare(tx, invocation, action);
        return { state: "ready", preparationHash: result.hash, approvalReference: null };
      },
      async execute(tx, invocation, preparation) {
        const result = await prepare(tx, invocation, action, true);
        if (result.hash !== preparation.preparationHash || preparation.approvalReference !== null) throw new ConflictException("原协作准备依据已经变化");
        return runs.withReady(tx, result.run, invocation, "business", async () => {
          active.set(tx, { invocation, action, run: result.run, executing: true });
          try {
            const receipt = action === "activity.recordService"
              ? await input.timeline.recordServiceInTransaction(tx, principal(invocation.actor), result.values)
              : await input.timeline.createFollowUpInTransaction(tx, principal(invocation.actor), result.values);
            return { state: "succeeded", reference: { type: "crm.timeline-operation", id: receipt.operationId } };
          } finally { active.delete(tx); }
        });
      },
      async readOriginalResult(tx, invocation) {
        const links = await tx.$queryRaw<Array<{ runId: string }>>`SELECT runId FROM collaboration_steps
          WHERE tenantId=${invocation.actor.tenantId} AND automationExecutionId=${invocation.executionId}`;
        const run = links[0] && await runs.read(tx, invocation.actor.tenantId, links[0].runId);
        if (!run) throw new ForbiddenException("原执行没有同源协作定位");
        return runs.withReady(tx, run, invocation, "original_receipt", async () => {
          const result = await input.timeline.receiptInTransaction(tx, principal(invocation.actor), crmCollaborationOperationId(invocation.actionKey));
          return result.status === "recorded" ? { state: "succeeded", reference: { type: "crm.timeline-operation", id: result.receipt.operationId } }
            : { state: "unknown", reference: null };
        });
      }
    }; return participant;
  });
  const timelineParticipants: NonNullable<Parameters<typeof createCrmTimelineAuthority<Tx>>[0]["participants"]> = {
    async confirmSource(tx, request, values) {
      const current = active.get(tx);
      if (!current || current.action !== "activity.recordService" || current.invocation.actor.userId !== request.principal.subjectId
        || current.invocation.actor.tenantId !== request.principal.tenantId
        || requestFingerprint(await command(tx, current.invocation, current.action, current.run)) !== requestFingerprint(values))
        throw new CrmError("denied", "服务记录须沿原协作动作与固定输入登记");
      return source.confirm(tx, actorOf(request), await event(tx, request.principal.tenantId, values.sourceEventId), request.purpose);
    },
    async confirmFollowUp(tx, request, values) {
      const current = active.get(tx);
      if (!current || current.action !== "task.createFollowUp" || current.invocation.actor.userId !== request.principal.subjectId
        || current.invocation.actor.tenantId !== request.principal.tenantId
        || requestFingerprint(await command(tx, current.invocation, current.action, current.run)) !== requestFingerprint(values))
        throw new CrmError("denied", "跟进须沿原协作动作与固定输入建立");
    },
    async observeSource(tx, request, value) {
      const original = await source.confirm(tx, actorOf(request), await event(tx, request.principal.tenantId, value.eventId), request.purpose);
      if (requestFingerprint(original) !== requestFingerprint(value)) throw new CrmError("denied", "原服务完成依据已不可读或不一致");
    },
    async committed(tx, request, receipt, value) {
      const current = active.get(tx);
      if (!current?.executing || current.invocation.actor.userId !== request.principal.subjectId
        || receipt.operationId !== crmCollaborationOperationId(current.invocation.actionKey)) throw new CrmError("denied", "缺少原协作提交上下文");
      if (receipt.action !== "activity.recordService") return;
      const activity = CrmActivitySchema.parse(value), cause = current.invocation.event!;
      const id = `crm-service:${requestFingerprint([activity.tenantId, receipt.operationId])}`;
      const envelope: CoreEventEnvelope = { format: CORE_EVENT_FORMAT, id, tenantId: activity.tenantId, coreId: CRM_CORE_ID,
        coreVersion: CRM_CORE_VERSION, type: "service.recorded", version: 1,
        object: { tenantId: activity.tenantId, coreId: CRM_CORE_ID, objectType: "customer", objectId: activity.customerId,
          revision: current.run.mapping!.target.revision, sequence: null }, occurredAt: activity.recordedAt,
        rootEventId: cause.rootEventId, causeEventId: cause.id, depth: cause.depth + 1,
        payload: { collaborationId: current.run.id, activityId: activity.id, customerRevision: Number(current.run.mapping!.target.revision) } };
      await input.handoff().append(tx, envelope, receipt.operationId);
    }
  };
  const ownAuthority: AutomationEventCommitAuthority<Tx> = { async confirm(tx, envelope, reference) {
    const receipt = reference ? await store(tx, envelope.tenantId).receipt(reference) : null;
    const activity = receipt?.action === "activity.recordService" ? await store(tx, envelope.tenantId).activity(receipt.objectId) : null;
    const run = activity ? await runs.read(tx, envelope.tenantId, activity.collaborationId) : null;
    const cause = run ? await event(tx, envelope.tenantId, run.sourceEventId) : null;
    if (!receipt || !activity || !run?.mapping || !cause || envelope.id !== `crm-service:${requestFingerprint([activity.tenantId, receipt.operationId])}`
      || envelope.object.objectId !== activity.customerId || envelope.object.revision !== run.mapping.target.revision
      || envelope.occurredAt !== activity.recordedAt || envelope.rootEventId !== cause.rootEventId || envelope.causeEventId !== cause.id
      || envelope.depth !== cause.depth + 1 || requestFingerprint(envelope.payload) !== requestFingerprint({ collaborationId: run.id,
        activityId: activity.id, customerRevision: Number(run.mapping.target.revision) })) throw new Error("crm_service_event_original_receipt_mismatch");
  } };
  const eventFields: AutomationCoreParticipants<Tx>["eventFields"] = async (tx, actor, value, purpose) => {
    if (value.coreId !== CRM_CORE_ID) return source.eventFields(tx, actor, value, purpose);
    return context(tx, actor, "read", purpose, async current => {
      const activity = await current.store.activity(String(value.payload.activityId));
      if (!activity || activity.revoked || activity.customerId !== value.object.objectId || activity.collaborationId !== value.payload.collaborationId
        || !await current.store.customer(activity.customerId, actor.userId)) throw new ForbiddenException("当前原服务记录不可读");
      await current.observeSource(activity.source);
      return ["collaborationId", "activityId", "customerRevision"];
    });
  };
  const assertAccess = async (tx: Tx, actor: AutomationActor, purpose: AutomationObservationPurpose) => {
    await source.assertAccess(tx, actor, purpose);
    await context(tx, actor, purpose === "business" ? "activity.recordService" : "read", purpose, async () => undefined);
    if (purpose === "business") await context(tx, actor, "task.createFollowUp", purpose, async () => undefined);
  };
  const cores: AutomationCoreParticipants<Tx> = { events, actions, sources: [{ coreId: source.manifest.id, authority: source.authority },
    { coreId: CRM_CORE_ID, authority: ownAuthority }], participants, eventFields,
    async assertDefinition(tx, user, rule) {
      if (rule.trigger.kind !== "event" || !events.resolve(rule.trigger.coreId, rule.trigger.type, rule.trigger.version)
        || rule.action.kind === "core" && !definition.steps.some(step => step.trigger.coreId === (rule.trigger.kind === "event" ? rule.trigger.coreId : "")
          && step.trigger.type === (rule.trigger.kind === "event" ? rule.trigger.type : "") && step.action.id === (rule.action.kind === "core" ? rule.action.id : "")))
        throw new ForbiddenException("规则不是本次正式协作事件与动作");
      await assertAccess(tx, { tenantId: user.tenantId, userId: user.id, audience: "operator" }, "business");
    },
    async assertExecution(tx, user, id, purpose) {
      const execution = await readAutomationExecution(tx, user.tenantId, id);
      if (!execution?.eventId || purpose !== (execution.dispatchedAt ? "original_receipt" : "business")) throw new ForbiddenException("原协作执行用途不符");
      const version = await readAutomationVersion(tx, user.tenantId, execution.ruleId, execution.ruleVersion);
      if (version.delegateUserId !== user.id) throw new ForbiddenException("原协作只向当前原委托人开放");
      const actor: AutomationActor = { tenantId: user.tenantId, userId: user.id, audience: "operator" };
      await assertAccess(tx, actor, purpose);
      await eventFields(tx, actor, await event(tx, user.tenantId, execution.eventId), purpose);
      const links = await tx.$queryRaw<Array<{ runId: string }>>`SELECT runId FROM collaboration_steps WHERE tenantId=${user.tenantId} AND automationExecutionId=${id}`;
      const run = links[0] && await runs.read(tx, user.tenantId, links[0].runId);
      if (run?.mapping) await objects.withPair(tx, definition, actor, { source: run.source, target: run.mapping.target }, purpose, "read", async () => undefined);
    }
  };
  const collaboration: CollaborationCoreParticipants<Tx> = { registry, objects: [source.object, input.object],
    async assertDefinition(tx, user, selected, purpose) {
      if (requestFingerprint(selected) !== requestFingerprint(definition)) throw new ForbiddenException("协作声明与固定装配不同");
      await assertAccess(tx, { tenantId: user.tenantId, userId: user.id, audience: "operator" }, purpose);
    } };
  const services = input.serviceReads && source.services ? createCrmCollaborationServices<Tx>({
    withCustomer: input.serviceReads.withCustomer,
    async readEvent(tx, principal, id, purpose) {
      if (principal.kind !== "service" || principal.audience !== "service") throw new ForbiddenException("需要显式服务主体");
      const value = await event(tx, principal.tenantId, id);
      if (value.coreId !== CRM_CORE_ID || value.type !== "service.recorded" || value.version !== 1)
        throw new ForbiddenException("不是原CRM服务记录事件");
      const originals = await tx.$queryRaw<Array<{ fingerprint: string; receiptReference: string | null }>>`
        SELECT fingerprint,receiptReference FROM automation_events WHERE tenantId=${principal.tenantId} AND id=${id}`;
      if (originals.length !== 1 || requestFingerprint(value) !== originals[0].fingerprint) throw new ForbiddenException("CRM原事件已不一致");
      await ownAuthority.confirm(tx, value, originals[0].receiptReference);
      return input.serviceReads!.withCustomer(tx, { tenantId: principal.tenantId, userId: principal.ownerUserId }, value.object.objectId, purpose, async () => {
        const activity = await store(tx, principal.tenantId).activity(String(value.payload.activityId));
        if (!activity || activity.revoked || activity.customerId !== value.object.objectId || activity.collaborationId !== value.payload.collaborationId)
          throw new ForbiddenException("CRM原服务记录当前不可读");
        const confirmed = await source.services!.confirm(tx, principal, await event(tx, principal.tenantId, activity.source.eventId), purpose);
        if (requestFingerprint(confirmed) !== requestFingerprint(activity.source)) throw new ForbiddenException("CRM来源完成事实已不可读或改变");
        return value;
      });
    }
  }) : undefined;
  return { cores, collaboration, timelineParticipants, definition, services,
    /** 静态配置建议仍由当前操作者沿原规则API保存/发布，不在启动时自动获权或启用。 */
    ruleDefinitions(options: { title: string; delayDays: number; limits: AutomationRuleDefinition["limits"] }): AutomationRuleDefinition[] {
      if (!Number.isInteger(options.delayDays) || options.delayDays < 1 || options.delayDays > 30) throw new Error("crm_followup_days_invalid");
      return [
        { name: "租赁完成登记服务记录", trigger: { kind: "event", ...source.trigger }, conditions: [],
          action: { kind: "core", coreId: CRM_CORE_ID, id: actionIds["activity.recordService"], version: 1, input: {} }, limits: options.limits },
        { name: "服务记录登记后创建跟进", trigger: { kind: "event", coreId: CRM_CORE_ID, type: "service.recorded", version: 1 }, conditions: [],
          action: { kind: "core", coreId: CRM_CORE_ID, id: actionIds["task.createFollowUp"], version: 1, input: {
            collaborationId: { kind: "event_field", field: "collaborationId" }, activityId: { kind: "event_field", field: "activityId" },
            title: { kind: "literal", value: options.title }, delayDays: { kind: "literal", value: options.delayDays } } }, limits: options.limits }
      ].map(value => AutomationRuleDefinitionSchema.parse(value));
    }
  };
}
