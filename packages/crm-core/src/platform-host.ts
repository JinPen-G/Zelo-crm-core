/** 独立 CRM 适配只消费公共身份、Core 授权、事务与审计；不注册到平台壳或修改公共角色。
 * 首次绑定资格由公共绑定服务裁定，日常设置和本人原收据继续核当前 CRM 管理权限。 */
import { isCoreVersionSupported, type CoreBinding, type CorePrincipal, type CoreScopeReference, type CoreScopeRequest,
  type CoreTransaction } from "@rental-os/core-contracts";
import type { CoreDeploymentAvailability } from "@rental-os/core-host";
import type { CoreHostSqlClient } from "@rental-os/core-host/mysql";
import { PlatformCoreAccess, type PlatformCoreBusinessAudit, type PlatformCoreTransaction,
  type PlatformCoreUsers, type PlatformCoreTermPolicy } from "@rental-os/platform-core-host";
import { PlatformPrincipalAuthority } from "@rental-os/platform-server/principal";
import { hasEffectivePermission } from "@rental-os/platform-server/permission-match";
import { CRM_CORE_ID, CRM_DATA_READABLE, CrmError, type CrmConfiguration } from "./contracts";
import { createMysqlCrmExecution, createMysqlCrmRepository, readCrmRemoval } from "./mysql";
import type { CrmStoredReceipt } from "./ports";
import { createCrmServer } from "./server";
import { CrmSettingsService } from "./service";
import { CrmCustomerService } from "./customer-service";
import { CrmOpportunityService } from "./opportunity-service";
import { createMysqlCrmOpportunityExecution, lockCrmOpportunityParent } from "./opportunity-mysql";
import { createCrmCustomerAccessService, type CrmCustomerAccessService } from "./customer-access-service";
import { CrmContactService } from "./contact-service";
import { CrmContactPointService } from "./contact-point-service";
import { createMysqlCrmContactPointExecution } from "./contact-point-mysql";
import { createMysqlCrmContactExecution } from "./contact-mysql";
import { createCrmCustomerAuthority } from "./customer-platform";
import { createMysqlCrmCustomerExecution, MysqlCrmCustomerRepository } from "./customer-mysql";
import type { CrmAttachmentScope } from "./attachment-contracts";
import type { CrmAttachmentPermission, CrmFileAssetReader } from "./attachment-runtime";
export { createCrmAttachmentRuntime } from "./attachment-runtime";
import { createCrmTimelineAuthority } from "./timeline-platform";
import { createMysqlCrmTimelineExecution } from "./timeline-mysql";
import { CrmTimelineService } from "./timeline-service";
import type { AutomationIdentityReader } from "@rental-os/platform-server/automation";
import type { CoreServerContribution } from "@rental-os/core-contracts";
import { CrmManualActivityService } from "./manual-activity-service";
import { createMysqlCrmManualActivityExecution, lockCrmManualActivityAttachment } from "./manual-activity-mysql";
import { CrmCustomerTaskService } from "./customer-task-service";
import { CrmCustomerHistoryService } from "./customer-history-service";
import { createMysqlCrmCustomerHistory } from "./customer-history-mysql";
import { ForbiddenException, HttpException } from "@nestjs/common";
import { createMysqlCrmCustomerTaskExecution } from "./customer-task-mysql";
import type { CollaborationObjectParticipant } from "@rental-os/core-contracts/collaboration";
import { lockCrmServiceMember } from "./collaboration-services";
import { createMysqlCrmTaskReminderGeneration, createMysqlCrmTaskReminderInbox } from "./task-reminder-mysql";
import { CrmCustomerHandoffService } from "./customer-handoff-service";
import { createMysqlCrmCustomerHandoffExecution } from "./customer-handoff-mysql";
import { CrmLeadService } from "./lead-service";
import { createMysqlCrmLeadExecution, lockCrmLeadParent } from "./lead-mysql";
import { createCrmLeadAuthority } from "./lead-platform";
import { CrmLeadContactPointService } from "./lead-contact-point-service";
import { createCrmLeadContactPointExecution } from "./lead-contact-point-mysql";
import { CrmLeadConversionService } from "./lead-conversion-service";
import { createMysqlCrmLeadConversionParticipant } from "./lead-conversion-mysql";
import { CrmLeadTaskService } from "./lead-task-service";

export interface CrmPlatformHost<Tx extends PlatformCoreTransaction> {
  leads: CrmLeadService;
  leadContactPoints: CrmLeadContactPointService;
  leadConversion: CrmLeadConversionService;
  leadTasks: CrmLeadTaskService;
  opportunities: CrmOpportunityService;
  manualActivities: CrmManualActivityService;
  customerTasks: CrmCustomerTaskService;
  customerHistory: CrmCustomerHistoryService;
  customerHandoff: CrmCustomerHandoffService;
  reminderGeneration: ReturnType<typeof createMysqlCrmTaskReminderGeneration<Tx>>;
  reminderInbox: ReturnType<typeof createMysqlCrmTaskReminderInbox<Tx>>;
  customerAccess: CrmCustomerAccessService;
  service: CrmSettingsService; customers: CrmCustomerService; contacts: CrmContactService; contactPoints: CrmContactPointService; timeline: CrmTimelineService<Tx>;
  collaborationObjects: CollaborationObjectParticipant<Tx>; principals: PlatformPrincipalAuthority<Tx>; server: CoreServerContribution;
  serviceReads: ReturnType<typeof createCrmTimelineAuthority<Tx>>["serviceReads"];
  authorizeAttachment(tx: Tx, principal: CorePrincipal, scope: CrmAttachmentScope, action: CrmAttachmentPermission): Promise<{
    revalidate(): Promise<void>;
  }>;
}

function sameBinding(left: CoreBinding | undefined, right: CoreBinding | undefined): boolean {
  return left === undefined ? right === undefined : right !== undefined && left.coreId === right.coreId
    && left.tenantId === right.tenantId && !left.container && !right.container && left.bindingId === right.bindingId
    && left.revision === right.revision && left.dataVersion === right.dataVersion;
}

export function composeCrmPlatformHost<Tx extends PlatformCoreTransaction>(input: {
  database: CoreHostSqlClient<Tx> & Pick<Tx, "$queryRaw">;
  users: PlatformCoreUsers<Tx> & AutomationIdentityReader<Tx>;
  audit: PlatformCoreBusinessAudit<Tx>;
  term: PlatformCoreTermPolicy<Tx>;
  deployment: CoreDeploymentAvailability;
  /** 由公共绑定运行时解析自己的活跃句柄；禁止类型断言代替运行时范围核验。 */
  resolveTransaction(transaction: CoreTransaction, scope: CoreScopeReference): Tx;
  /** 已持原主体/成员锁时复用当前事务观察部署，避免另申请根连接。 */
  deploymentForTransaction?: (transaction: Tx) => CoreDeploymentAvailability;
  attachmentAssets?: (transaction: Tx) => CrmFileAssetReader;
  timelineParticipants?: Parameters<typeof createCrmTimelineAuthority<Tx>>[0]["participants"];
  reminderWorkerConfigured?: boolean;
}): CrmPlatformHost<Tx> {
  const principals = new PlatformPrincipalAuthority<Tx>(input.users);
  const access = new PlatformCoreAccess<Tx>(input.term, input.deployment, input.deploymentForTransaction);
  const reminderGeneration = createMysqlCrmTaskReminderGeneration({ database: input.database,
    authorize: async (tx, member, kind) => {
      const validate = async () => {
        const user = await lockCrmServiceMember(tx, input.users, member);
        const permissions = [kind === "lead" ? "crm:lead:read" : "crm:customer:read", "crm:task:read", "crm:task:process",
          ...(kind === "opportunity" ? ["crm:opportunity:read"] : [])];
        if (!["own", "all"].includes(user.dataScope) || permissions.some(permission => !hasEffectivePermission(user.permissions, permission)))
          throw new ForbiddenException("当前待办接收人已失去处理权限");
        await access.requireMember(tx, user, CRM_CORE_ID);
        await access.requireBusinessAdmission(tx, CRM_CORE_ID);
        const binding = await access.binding(tx, { tenantId: user.tenantId, coreId: CRM_CORE_ID });
        if (!binding || binding.container || !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: kind === "lead" ? "0.1.23" : "0.1.18" }))
          throw new ForbiddenException("当前 CRM 绑定尚未提供提醒数据");
        return binding;
      };
      try {
        const original = await validate();
        return { opportunityProjections: isCoreVersionSupported(original.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.19" }), revalidate: async () => {
          if (!sameBinding(original, await validate())) throw new CrmError("denied", "提醒生成期间 CRM 绑定变化");
        } };
      } catch (error) {
        if (error instanceof HttpException && error.getStatus() === 403) return undefined;
        throw error;
      }
    }
  });
  const audit = (transaction: Tx, receipt: CrmStoredReceipt) => input.audit.recordCoreBusinessReceipt(transaction, {
    tenantId: receipt.settings.tenantId, userId: receipt.actorId, coreId: CRM_CORE_ID,
    targetType: "crm-settings", targetId: receipt.settings.tenantId, operationId: receipt.operationId,
    revision: receipt.settings.revision, fingerprint: receipt.fingerprint, state: receipt.action ?? "configured"
  });
  const execution = createMysqlCrmExecution<Tx>(input.database, {
    async authorize(transaction, request) {
      if (request.permission !== "manage" || request.purpose !== "business" && request.purpose !== "original_receipt"
        || request.purpose === "original_receipt" && request.mutation)
        throw new CrmError("denied", "CRM 请求不属于已登记的设置或原收据操作");
      const lease = await principals.lock(transaction, request.principal, request.principal.tenantId);
      const scope = { coreId: CRM_CORE_ID, tenantId: lease.principal.tenantId };
      let originalBinding: CoreBinding | undefined;
      const authorize = async (revalidation: boolean) => {
        const user = await lease.revalidate();
        if (user.isSaasAdmin || !hasEffectivePermission(user.permissions, "crm:settings:manage"))
          throw new CrmError("denied", "当前账号缺少 CRM 设置管理权限");
        if (request.purpose === "business") {
          await access.requireMember(transaction, user, CRM_CORE_ID);
          await access.requireBusinessAdmission(transaction, CRM_CORE_ID);
        }
        // 原收据只核本人原结果，不重新开放普通业务；现有角色权限与原绑定仍须有效。
        const binding = await access.binding(transaction, scope);
        if (!binding || !isCoreVersionSupported(binding.dataVersion, CRM_DATA_READABLE)
          || request.pipelineVersioning && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.8" })
          || revalidation && !sameBinding(originalBinding, binding))
          throw new CrmError("denied", "CRM 原绑定已变化或数据版本不可读");
        originalBinding = binding;
        const current = await lease.revalidate();
        if (current.isSaasAdmin || !hasEffectivePermission(current.permissions, "crm:settings:manage"))
          throw new CrmError("denied", "当前 CRM 设置管理权限已变化");
        return current;
      };
      const user = await authorize(false);
      return { tenantId: user.tenantId, userId: user.id, revalidate: async () => { await authorize(true); } };
    },
    audit
  });

  const lockScope = async (transaction: Tx, request: CoreScopeRequest) => {
    if (request.principal.audience !== "operator" || request.scope.coreId !== CRM_CORE_ID || request.scope.container
      || request.scope.tenantId !== request.principal.tenantId)
      throw new CrmError("denied", "CRM 范围不符合当前租户主体");
    const lease = await principals.lock(transaction, request.principal, request.scope.tenantId);
    const authorize = async () => {
      const user = await lease.revalidate();
      if (user.isSaasAdmin) throw new CrmError("denied", "SaaS 管理身份不读取租户 CRM 业务配置");
      await access.requireMember(transaction, user, CRM_CORE_ID);
      await access.requireBusinessAdmission(transaction, CRM_CORE_ID);
      const binding = await access.binding(transaction, request.scope);
      if (binding && !isCoreVersionSupported(binding.dataVersion, CRM_DATA_READABLE))
        throw new CrmError("denied", "CRM 原绑定数据版本不可读");
      const current = await lease.revalidate();
      if (current.isSaasAdmin) throw new CrmError("denied", "当前 CRM 主体已变化");
      return binding;
    };
    const binding = await authorize();
    return { binding, revalidate: async () => {
      if (!sameBinding(binding, await authorize())) throw new CrmError("denied", "CRM 范围读取期间绑定已变化");
    } };
  };
  const resolveAuthorizedBinding = (request: CoreScopeRequest) => input.database.$transaction(async transaction => {
    const scope = await lockScope(transaction, request);
    await scope.revalidate();
    return scope.binding;
  }, { isolationLevel: "ReadCommitted" });
  const readConfiguration = (binding: CoreBinding) => input.database.$transaction(async transaction => {
    const scope = await lockScope(transaction, { principal: principals.current(), scope: { coreId: CRM_CORE_ID, tenantId: binding.tenantId } });
    if (!sameBinding(binding, scope.binding)) throw new CrmError("denied", "CRM 就绪读取不属于当前绑定");
    const repository = createMysqlCrmRepository(transaction, binding.tenantId, receipt => audit(transaction, receipt));
    const settings = await repository.settings();
    const pipeline = settings ? await repository.pipeline(settings.pipelineVersion) : undefined;
    const configuration: CrmConfiguration | undefined = settings && pipeline ? { settings, pipeline } : undefined;
    await scope.revalidate();
    return configuration;
  }, { isolationLevel: "ReadCommitted" });
  const customerAuthority = createCrmCustomerAuthority({ principals, access, audit: input.audit });
  const leadAuthority = createCrmLeadAuthority({ principals, access });
  const leadExecution = createMysqlCrmLeadExecution({ database: input.database, users: input.users,
    access, audit: input.audit, authorize: leadAuthority.authorize,
    conversion: (tx, request, leadAccess) => createMysqlCrmLeadConversionParticipant(tx, request, {
      access: leadAccess, customerAuthority, leadAuthority, audit: input.audit }) });
  const leads = new CrmLeadService(leadExecution);
  const leadContactPoints = new CrmLeadContactPointService(createCrmLeadContactPointExecution(leadExecution));
  const leadConversion = new CrmLeadConversionService(leadExecution);
  const leadTasks = new CrmLeadTaskService(leadExecution);
  const customerHandoff = new CrmCustomerHandoffService(createMysqlCrmCustomerHandoffExecution({
    database: input.database, users: input.users, access, audit: input.audit,
    authorize: (tx, request) => customerAuthority.authorize(tx, { ...request, action: "read", mutation: false, customerHandoff: true })
  }));
  const manualActivities = new CrmManualActivityService(createMysqlCrmManualActivityExecution({ database: input.database, audit: input.audit,
    authorize: (tx, request) => request.scope.objectType === "lead" ? leadAuthority.authorize(tx, {
      principal: request.principal, action: "read", purpose: request.purpose, activity: { action: request.action }
    }) : customerAuthority.authorize(tx, {
      principal: request.principal, action: request.action, purpose: request.purpose, mutation: request.action !== "read"
    }, "activity", request.scope.objectType === "opportunity" ? ["crm:opportunity:read"] : []) }));
  const customers = new CrmCustomerService(createMysqlCrmCustomerExecution(input.database, customerAuthority));
  const customerTasks = new CrmCustomerTaskService(createMysqlCrmCustomerTaskExecution({ database: input.database, audit: input.audit,
    authorize: (tx, request) => customerAuthority.authorize(tx, {
      principal: request.principal, action: request.action === "process" ? "update" : request.action,
      purpose: request.purpose, mutation: request.action !== "read", taskProcess: request.action === "process"
    }, "task", request.action === "create" ? ["crm:task:process"] : []) }));
  const opportunities = new CrmOpportunityService(createMysqlCrmOpportunityExecution({
    database: input.database, audit: input.audit, attachmentAssets: input.attachmentAssets,
    authorize: (tx, request) => customerAuthority.authorize(tx, request, "opportunity")
  }));
  const customerAccess = createCrmCustomerAccessService({
    database: input.database, users: input.users, audit: input.audit,
    authorize: (tx, principal, action) => customerAuthority.authorize(tx, {
      principal, action, purpose: "business", mutation: action === "update"
    }, "access")
  });
  const contacts = new CrmContactService(createMysqlCrmContactExecution(input.database, {
    authorize: (tx, request) => customerAuthority.authorize(tx, request, "contact"),
    audit: (tx, tenantId, { actorId, fingerprint, result }) => input.audit.recordCoreBusinessReceipt(tx, {
      tenantId, userId: actorId, coreId: CRM_CORE_ID, targetType: "crm-contact", targetId: result.contactId,
      operationId: result.operationId, revision: result.revision, fingerprint, state: result.action
    })
  }));
  const timelineAuthority = createCrmTimelineAuthority({ principals, users: input.users, access, audit: input.audit, participants: input.timelineParticipants });
  const timeline = new CrmTimelineService(createMysqlCrmTimelineExecution(input.database, timelineAuthority.authority));
  const customerHistory = new CrmCustomerHistoryService(createMysqlCrmCustomerHistory({ database: input.database,
    authorize: async (tx, principal) => {
      const lease = await customerAuthority.authorize(tx, { principal, action: "read", purpose: "business", mutation: false, customerHistory: true });
      return { ...lease, categories: (lease.historyCategories ?? []).filter(category => category !== "service" || Boolean(input.timelineParticipants)),
        serviceHistoryAvailable: Boolean(input.timelineParticipants) };
    },
    observeSource: async (tx, principal, source) => {
      if (!input.timelineParticipants) return false;
      try {
        await input.timelineParticipants.observeSource(tx, { principal, action: "read", purpose: "business", authentication: "session" }, source);
        return true;
      } catch (error) {
        if (error instanceof CrmError && (error.code === "denied" || error.code === "not_found")
          || error instanceof HttpException && [403, 404].includes(error.getStatus())) return false;
        throw error;
      }
    }
  }));
  const reminderInbox = createMysqlCrmTaskReminderInbox({ database: input.database,
    workerConfigured: input.reminderWorkerConfigured === true,
    authorize: async (tx, principal) => {
      const identity = await principals.lock(tx, principal, principal.tenantId), user = await identity.revalidate();
      const binding = await access.binding(tx, { tenantId: user.tenantId, coreId: CRM_CORE_ID });
      const visibleDomains = (current: typeof user) => ({
        customer: hasEffectivePermission(current.permissions, "crm:customer:read"),
        lead: Boolean(binding && isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.23" })
          && hasEffectivePermission(current.permissions, "crm:lead:read"))
      });
      const domains = visibleDomains(user);
      if (!domains.customer && !domains.lead) throw new CrmError("denied", "当前账号没有可读取的 CRM 待办主关联");
      const customerLease = domains.customer ? await customerAuthority.authorize(tx, {
        principal, action: "read", purpose: "business", mutation: false, taskReminderInbox: true }) : undefined;
      const leadLease = domains.lead ? await leadAuthority.authorize(tx, { principal, action: "read", purpose: "business", task: { action: "read" } }) : undefined;
      return { tenantId: user.tenantId, userId: user.id, ...domains,
        opportunity: customerLease?.historyCategories?.includes("opportunity") === true,
        opportunityProjections: customerLease?.opportunityProjections,
        revalidate: async () => {
          await customerLease?.revalidate(); await leadLease?.revalidate();
          if (JSON.stringify(visibleDomains(await identity.revalidate())) !== JSON.stringify(domains))
            throw new CrmError("denied", "提醒读取范围已变化，请重新读取");
        } };
    }
  });
  const contactPoints = new CrmContactPointService(createMysqlCrmContactPointExecution(input.database, {
    authorize: (tx, request) => customerAuthority.authorize(tx, request, "contact-point", [
      ...(request.contact ? ["crm:contact:read"] : []),
      ...(request.wideDenial ? ["crm:contact-point:scope-denial"] : [])
    ]),
    audit: (tx, tenantId, { actorId, fingerprint, result }) => input.audit.recordCoreBusinessReceipt(tx, {
      tenantId, userId: actorId, coreId: CRM_CORE_ID, targetType: "crm-contact-point", targetId: result.pointId,
      operationId: result.operationId, revision: result.revision, fingerprint, state: result.action
    })
  }));
  return { service: new CrmSettingsService(execution), customers, leads, leadContactPoints, leadConversion, leadTasks, opportunities, manualActivities, customerTasks, customerHistory,
    reminderGeneration, reminderInbox, customerAccess, customerHandoff, contacts, contactPoints, timeline, collaborationObjects: timelineAuthority.objects,
    async authorizeAttachment(tx, principal, scope, action) {
      if (scope.objectType === "activity") {
        // 编号只定位候选类型。随后仍锁定原主体、主关联及活动，不以查到记录当作访问授权。
        const [candidate] = await tx.$queryRaw<Array<{ objectType: string }>>`SELECT object_type AS objectType FROM crm_manual_activities
          WHERE tenant_id=${principal.tenantId} AND id=${scope.objectId}`;
        if (candidate?.objectType === "lead") {
          const lease = await leadAuthority.authorize(tx, { principal, action: "read", purpose: "business",
            activity: { action: "read" }, attachment: { action } });
          await lockCrmManualActivityAttachment(tx, { tenantId: lease.tenantId, userId: lease.userId, activityId: scope.objectId,
            mutation: action === "upload" || action === "detach", opportunityReadable: false, leadReadable: true });
          return lease;
        }
        const lease = await customerAuthority.authorize(tx, { principal, action: "read", purpose: "business", mutation: false,
          activityAttachment: true }, "activity", ["crm:attachment:read", `crm:attachment:${action}`]);
        await lockCrmManualActivityAttachment(tx, { tenantId: lease.tenantId, userId: lease.userId, activityId: scope.objectId,
          mutation: action === "upload" || action === "detach", opportunityReadable: lease.historyCategories?.includes("opportunity") === true,
          opportunityProjections: lease.opportunityProjections });
        return lease;
      }
      if (scope.objectType === "lead") {
        const lease = await leadAuthority.authorize(tx, { principal, action: "read", purpose: "business", attachment: { action } });
        await lockCrmLeadParent(tx, lease.tenantId, lease.userId, scope.objectId, action === "upload" || action === "detach");
        return lease;
      }
      if (scope.objectType === "opportunity") {
        const lease = await customerAuthority.authorize(tx, { principal, action: "read", purpose: "business", mutation: false,
          opportunityLifecycle: "attachment-opportunity" }, "opportunity", ["crm:attachment:read", `crm:attachment:${action}`]);
        await lockCrmOpportunityParent(tx, lease.tenantId, lease.userId, scope.objectId, action === "upload" || action === "detach", lease.opportunityProjections === true);
        return lease;
      }
      if (scope.objectType !== "customer") throw new CrmError("denied", "该业务对象尚未接入附件");
      const lease = await customerAuthority.authorize(tx, { principal, action: "read", purpose: "business", mutation: false },
        "attachment", [`crm:attachment:${action}`]);
      const customer = await new MysqlCrmCustomerRepository(tx, lease.tenantId, async () => {
        throw new Error("Attachment authorization cannot write customers");
      }).customer(scope.objectId, lease.userId);
      if (!customer || customer.id !== scope.objectId || customer.tenantId !== lease.tenantId || customer.ownerId !== lease.userId
        || customer.archived && (action === "upload" || action === "detach"))
        throw new CrmError("not_found", "客户不可访问或当前状态不允许此附件操作");
      return lease;
    },
    serviceReads: timelineAuthority.serviceReads, principals, server: createCrmServer({
    resolveAuthorizedBinding, readConfiguration,
    initializationRepository(handle, scope) {
      const transaction = input.resolveTransaction(handle, scope);
      return createMysqlCrmRepository(transaction, scope.tenantId, receipt => audit(transaction, receipt));
    },
    assessRemoval: tenantId => readCrmRemoval(input.database, tenantId)
  }) };
}
