/** 可选Rental＋CRM正式组合；两Core只在独立宿主相遇，公共底座不导入行业包。
 * 沿Rental唯一Auth/Guard/Client与绑定实例；构造只核固定包，不连接、迁移或自动发布规则。 */
import { dirname, resolve } from "node:path";
import { type ExecutionContext } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import { CoreDeploymentLockSchema, coreDeploymentHostVersions, coreOpenApiSchema, type CoreDeploymentLock } from "@rental-os/core-contracts";
import { WEBHOOK_RECEIVER_PATH } from "@rental-os/platform-contracts/external-webhooks";
import { requireCorePackagePin } from "@rental-os/core-contracts/install";
import { corePrismaMigrationName } from "@rental-os/core-contracts/deployment";
import { PLATFORM_AUTH_DATA_STORE, PlatformAuthenticationRepository, SecretBox } from "@rental-os/platform-server";
import { createPlatformDiagnosticsRuntime, type PlatformDiagnosticRecorder } from "@rental-os/platform-server/diagnostics";
import { PLATFORM_COMMERCE, type PlatformCommerceRuntime } from "@rental-os/platform-server/commerce";
import { createPlatformServiceIdentities, PlatformServiceIdentitiesModule, PLATFORM_SERVICE_IDENTITIES,
  createServiceIdentitiesOpenApi, serviceIdentityCommerceAuthority, withServiceIdentityGuard, withServiceIdentityHttpAccess,
  type ServiceIdentityHttpApplication } from "@rental-os/platform-server/service-identities";
import { createPlatformWebhooks, PlatformWebhooksModule, createWebhooksOpenApi, withWebhookGuard, withWebhookHttpAccess,
  WEBHOOK_DIAGNOSTIC_OPERATIONS, type WebhookHttpRuntime } from "@rental-os/platform-server/external-webhooks";
import type { StaticIntegrationNetworkPolicy } from "@rental-os/platform-server/integration-http-transport";
import { PlatformCoreAccess } from "@rental-os/platform-core-host";
import { createPlatformAutomation, PlatformAutomationModule, createPlatformAutomationOpenApi,
  withPlatformAutomationHttpAccess, AUTOMATION_DIAGNOSTIC_OPERATIONS, type PlatformAutomationRuntime } from "@rental-os/platform-server/automation";
import { createPlatformCollaboration, createCollaborationRetention, PlatformCollaborationModule, createPlatformCollaborationOpenApi,
  withPlatformCollaborationHttpAccess, type PlatformCollaborationRuntime } from "@rental-os/platform-server/collaboration";
import { composeRentalApplication } from "@rental-os/rental-api/assembly";
import type { RentalHostCoreContext, RentalHostCoreSetup } from "@rental-os/rental-api/additional-cores";
import { createRentalHostModule, RENTAL_HOST_ASSEMBLY } from "@rental-os/rental-api/app-module";
import { createRentalHostHttpPolicy } from "@rental-os/rental-api/http-policy";
import { createRentalHostOpenApi } from "@rental-os/rental-api/openapi";
import { createRentalServiceCompletion, RentalServiceCompletionReadSchema } from "@rental-os/rental-core/collaboration";
import { createCrmHttpContribution, createCrmOpenApi } from "@rental-os/crm-core";
import { composeCrmPlatformHost, type CrmPlatformHost } from "@rental-os/crm-core/platform-host";
import { createCrmServiceCollaboration, CrmServiceRecordedReadSchema } from "@rental-os/crm-core/collaboration";
import { readCrmPhysicalData } from "@rental-os/crm-core/mysql";
import { CrmHttpModule } from "@rental-os/crm-core/nest";

type Tx = Parameters<NonNullable<RentalHostCoreContext["deploymentForTransaction"]>>[0];
type Participants = NonNullable<Parameters<typeof composeCrmPlatformHost<Tx>>[0]["timelineParticipants"]>;

function selection(value: CoreDeploymentLock) {
  const lock = CoreDeploymentLockSchema.parse(value), crm = lock.cores.find(pin => pin.manifest.id === "crm"),
    rental = lock.cores.find(pin => pin.manifest.id === "rental");
  if (!crm || !rental || lock.cores.length !== 2 || lock.dataCapabilities?.length)
    throw new Error("当前普通协作须且仅须选择Rental与CRM固定包，不要求AI数据或模型");
  return { lock, crm, rental };
}
export function composeRentalCrmCollaboration(input: { database: RentalHostCoreContext["database"];
  configuration: ConfigService; lock: CoreDeploymentLock;
  /** 同根Webhook实例的原交接/保留参加者；缺省不创建连接或启动外发。 */
  outbound?: Parameters<typeof createPlatformAutomation<Tx>>[0]["outbound"];
  eventRetention?: Parameters<typeof createPlatformAutomation<Tx>>[0]["eventRetention"];
  diagnostics?: PlatformDiagnosticRecorder;
  externalHttp?: Parameters<typeof composeRentalApplication>[0]["externalHttp"];
}) {
  const { lock, crm: pin, rental: rentalPin } = selection(input.lock), entry = require.resolve("@rental-os/crm-core");
  const fixed = requireCorePackagePin(resolve(dirname(entry), ".."), pin, coreDeploymentHostVersions(lock));
  let connection: ReturnType<typeof createCrmServiceCollaboration<Tx>> | undefined;
  let source: ReturnType<typeof createRentalServiceCompletion> | undefined;
  let automation: PlatformAutomationRuntime<Tx> | undefined;
  let collaboration: PlatformCollaborationRuntime<Tx> | undefined;
  const participants = (): Participants => {
    if (!connection) throw new Error("原双Core协作尚未完成静态装配");
    return connection.timelineParticipants;
  };
  const setup: RentalHostCoreSetup<CrmPlatformHost<Tx>> = { coreId: "crm", entry,
    dataPlan: { data: fixed.manifest.data, migrationNames: fixed.manifest.data.migrations.map(m => corePrismaMigrationName("crm", m.id)),
      readPhysical: readCrmPhysicalData }, http: createCrmHttpContribution(),
    bind(context) {
      const crm = composeCrmPlatformHost<Tx>({ ...context, timelineParticipants: {
        confirmSource: (...args) => participants().confirmSource(...args), confirmFollowUp: (...args) => participants().confirmFollowUp(...args),
        observeSource: (...args) => participants().observeSource(...args), committed: (...args) => participants().committed(...args)
      } });
      return { server: crm.server, binding: crm };
    }
  };
  const host = composeRentalApplication<never, CrmPlatformHost<Tx>>({ ...input, lock, aiMode: "disabled", additionalCores: [setup],
    receiptCommitted: (tx, receipt) => {
      if (!source) throw new Error("原结算事件参加者尚未完成装配");
      return source.committed(tx, receipt);
    },
    extendCoreHttp: current => {
      const ordinary = withPlatformCollaborationHttpAccess(withPlatformAutomationHttpAccess(current));
      return input.externalHttp ? withWebhookHttpAccess(withServiceIdentityHttpAccess(ordinary)) : ordinary;
    },
    extendRemoval: original => ({ async read(coreId) {
      const value = await original.read(coreId), blockers = [...value.blockers];
      if (!collaboration) return { ...value, complete: false, blockers: [...blockers,
        { kind: "unknown", code: "collaboration_reader_missing", message: "协作依赖观察未装配" }] };
      try {
        const counts = await input.database.$transaction(async tx => {
          const tenants = await tx.$queryRaw<Array<{ tenantId: string }>>`SELECT DISTINCT tenantId FROM collaboration_runs
            WHERE sourceCoreId=${coreId} OR targetCoreId=${coreId}
            UNION SELECT DISTINCT tenantId FROM collaboration_mappings WHERE sourceCoreId=${coreId} OR targetCoreId=${coreId}`;
          let mappings = 0, runs = 0;
          for (const row of tenants) { const result = await collaboration!.dependencies(tx, row.tenantId, coreId); mappings += result.mappings; runs += result.runs; }
          return { mappings, runs };
        }, { isolationLevel: "ReadCommitted" });
        if (counts.mappings || counts.runs) blockers.push({ kind: "history", code: "collaboration_references_retained",
          message: "存在显式映射或协作原执行引用，保留双方原结果读取器" });
        return { ...value, blockers };
      } catch { return { ...value, complete: false, blockers: [...blockers,
        { kind: "unknown", code: "collaboration_read_unavailable", message: "协作依赖无法核定，不能判作无在途" }] }; }
    } })
  });
  const crm = host.additionalCores.get("crm");
  if (!crm) throw new Error("CRM缺少同宿主唯一绑定");
  const requireHandoff = () => { if (!automation) throw new Error("原事件交接尚未装配"); return automation.handoff; };
  source = createRentalServiceCompletion({ manifest: rentalPin.manifest, identities: host.rental.authSource,
    workspacePrincipals: host.rental.authSource, access: new PlatformCoreAccess(host.coreReadSources.term, host.catalogue.availability,
      tx => host.coreReadSources.catalogueForTransaction(tx).availability), handoff: requireHandoff });
  connection = createCrmServiceCollaboration<Tx>({ database: input.database, identities: host.rental.authSource,
    manifest: fixed.manifest, source, object: crm.collaborationObjects, timeline: crm.timeline, handoff: requireHandoff,
    serviceReads: crm.serviceReads });
  const retention = createCollaborationRetention<Tx>();
  automation = createPlatformAutomation<Tx>({ database: input.database, identities: host.rental.authSource,
    principals: source.principals, cores: connection.cores, diagnostics: input.diagnostics,
    outbound: input.outbound, executionRetention: [retention.execution], eventRetention: [retention.event, ...input.eventRetention ?? []] });
  collaboration = createPlatformCollaboration<Tx>({ database: input.database, principals: source.principals,
    automation, cores: connection.collaboration });
  // 默认worker关闭，用户沿原受权advance推进；不建立第二计时器或后台管理员。
  if (!connection.services) throw new Error("固定双Core组合缺少显式服务事实读口");
  return { ...host, crm, automation, collaboration, ruleDefinitions: connection.ruleDefinitions,
    serviceIntegration: { participants: { cores: [source.services.authority, connection.services.authority],
      operations: [...source.services.operations, ...connection.services.operations] },
      connectors: [source.services.connector, connection.services.connector] } };
}
type Host = ReturnType<typeof composeRentalCrmCollaboration>;
export interface RentalCrmExternalIntegrationsOptions {
  /** 只有受信源码能选择独占端点；HTTP、租户配置与环境变量不能放宽网络规则。 */
  network?: StaticIntegrationNetworkPolicy;
  diagnostics?: ConstructorParameters<typeof PlatformDiagnosticRecorder>[0]["policy"];
}
export function rentalCrmCollaborationModule(value: CoreDeploymentLock,
  options: { externalIntegrations?: RentalCrmExternalIntegrationsOptions } = {}) {
  const { lock, crm } = selection(value);
  const external = options.externalIntegrations;
  const diagnostics = external ? createPlatformDiagnosticsRuntime({
    operations: [...AUTOMATION_DIAGNOSTIC_OPERATIONS, ...WEBHOOK_DIAGNOSTIC_OPERATIONS], policy: external.diagnostics
  }) : undefined;
  // 闭包只解开静态服务图的构造顺序；请求前由唯一Nest provider完成，缺件抛错。
  let services: ServiceIdentityHttpApplication<Tx> | undefined, webhooks: WebhookHttpRuntime<Tx> | undefined;
  const requireServices = () => { if (!services) throw new Error("双Core服务身份尚未装配"); return services; };
  const requireWebhooks = () => { if (!webhooks) throw new Error("双CoreWebhook尚未装配"); return webhooks; };
  const receiver = new RegExp(`^${WEBHOOK_RECEIVER_PATH}/[0-9a-f-]{36}$`, "u");
  const externalHttp = external ? { registered: (method: string, path: string) =>
    requireServices().registered(method, path) || (method === "GET" || method === "POST") && receiver.test(path) } : undefined;
  return createRentalHostModule<Host>({ lock,
    ...(diagnostics ? { assemblyDependencies: { imports: [diagnostics.runtime], inject: [diagnostics.recorderToken] } } : {}),
    assemble: (database, configuration, recorder?: PlatformDiagnosticRecorder) => composeRentalCrmCollaboration({ database, configuration, lock,
      ...(external ? { diagnostics: recorder, externalHttp,
        outbound: [{ id: "external.webhook", append: (...args) => requireWebhooks().application.outbound.append(...args) }],
        eventRetention: [{ id: "external.webhook", retain: (...args) => requireWebhooks().application.retention.retain(...args) }] } : {}) }),
    ...(external ? { platform: {
      commerce: { allowSelfService: false, allowLocalHttp: false, serviceIdentityAuthorities: [serviceIdentityCommerceAuthority()] },
      guardProvider: { provide: "crm.external-request-guard", inject: [RENTAL_HOST_ASSEMBLY], useFactory: (host: Host) => ({
        canActivate(context: ExecutionContext) {
          const request = context.switchToHttp().getRequest();
          // 与原middleware完全同源；员工路径及未登记方法不能进入服务/签名Guard。
          if (!host.platform.routesToPlatform(request)) return host.platform.guard.canActivate(context);
          return withServiceIdentityGuard(withWebhookGuard(host.platform.guard), requireServices()).canActivate(context);
        }
      }) }
    } } : {}),
    createPolicy: createRentalHostHttpPolicy,
    openApi: (current, policy) => {
      const document = createPlatformCollaborationOpenApi(createPlatformAutomationOpenApi(createRentalHostOpenApi(current, policy,
        [{ manifest: crm.manifest, contribution: createCrmOpenApi() }], { commerce: Boolean(external) })));
      if (!external) return document;
      const result = createWebhooksOpenApi(createServiceIdentitiesOpenApi(document));
      for (const [core, operation, schema] of [["rental", "order.settled", RentalServiceCompletionReadSchema],
        ["crm", "service.recorded", CrmServiceRecordedReadSchema]] as const) {
        const path = `/api/integrations/services/${core}/${operation}/v1`;
        if (result.paths[path]) throw new Error("双Core服务文档路径冲突");
        result.paths[path] = { post: { tags: ["ServiceIdentity"], security: [{ bearerAuth: [] }], "x-audience": "service",
          parameters: [{ name: "x-zelo-tenant", in: "header", required: true, schema: { type: "string", minLength: 1, maxLength: 191 } }],
          requestBody: { required: true, content: { "application/json": { schema: coreOpenApiSchema(schema) } } },
          responses: { "201": { description: "原受权事实投影；不提交行业写操作" }, "401": { description: "原服务凭据无效" },
            "403": { description: "当前租户/Core/负责人/对象或字段不可用" } } } };
      }
      return result;
    },
    additionalHttp: (assembly, platform) => {
      const selected = external && diagnostics ? PlatformServiceIdentitiesModule.register<Tx>({ imports: [assembly, platform],
        provider: { provide: "crm.service-identities", inject: [RENTAL_HOST_ASSEMBLY, PLATFORM_AUTH_DATA_STORE, PlatformAuthenticationRepository, PLATFORM_COMMERCE],
          useFactory: (host: Host, database: RentalHostCoreContext["database"], authentication: PlatformAuthenticationRepository, commerce: PlatformCommerceRuntime) => {
            if (services || authentication !== host.rental.authSource) throw new Error("双Core服务身份须使用唯一原认证实例");
            return services = createPlatformServiceIdentities({ database, authentication, commerce, participants: host.serviceIntegration.participants });
          } } }) : undefined;
      const webhookModule = selected && diagnostics ? PlatformWebhooksModule.register<Tx>({ imports: [assembly, platform, selected, diagnostics.runtime],
        provider: { provide: "crm.webhooks", inject: [RENTAL_HOST_ASSEMBLY, PLATFORM_AUTH_DATA_STORE, PlatformAuthenticationRepository,
          PLATFORM_SERVICE_IDENTITIES, SecretBox, diagnostics.recorderToken],
          useFactory: (host: Host, database: RentalHostCoreContext["database"], authentication: PlatformAuthenticationRepository,
            current: ServiceIdentityHttpApplication<Tx>, secrets: SecretBox, recorder: PlatformDiagnosticRecorder) => {
            if (webhooks || current !== requireServices() || authentication !== host.rental.authSource || secrets !== host.platform.secrets)
              throw new Error("双CoreWebhook须复用同一认证、服务范围和密钥保险箱");
            return webhooks = createPlatformWebhooks({ database, authentication, services: current.management, secrets,
              connectors: host.serviceIntegration.connectors, diagnostics: recorder, network: external!.network });
          } } }) : undefined;
      return [CrmHttpModule.registerFactory({ imports: [assembly], inject: [RENTAL_HOST_ASSEMBLY], useFactory: (host: Host) => host.crm }),
      PlatformAutomationModule.register<Tx>({ imports: [assembly], provider: { provide: "crm.automation", inject: [RENTAL_HOST_ASSEMBLY], useFactory: (host: Host) => host.automation } }),
      PlatformCollaborationModule.register<Tx>({ imports: [assembly], provider: { provide: "crm.collaboration", inject: [RENTAL_HOST_ASSEMBLY], useFactory: (host: Host) => host.collaboration } }),
      ...(selected && webhookModule ? [selected, webhookModule] : [])];
    }
  });
}
