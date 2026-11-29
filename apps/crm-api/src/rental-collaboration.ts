/** 可选Rental＋CRM正式组合；两Core只在独立宿主相遇，公共底座不导入行业包。
 * 沿Rental唯一Auth/Guard/Client与绑定实例；构造只核固定包，不连接、迁移或自动发布规则。 */
import { dirname, resolve } from "node:path";
import type { ConfigService } from "@nestjs/config";
import { CoreDeploymentLockSchema, coreDeploymentHostVersions, type CoreDeploymentLock } from "@rental-os/core-contracts";
import { requireCorePackagePin } from "@rental-os/core-contracts/install";
import { corePrismaMigrationName } from "@rental-os/core-contracts/deployment";
import { PlatformCoreAccess } from "@rental-os/platform-core-host";
import { createPlatformAutomation, PlatformAutomationModule, createPlatformAutomationOpenApi,
  withPlatformAutomationHttpAccess, type PlatformAutomationRuntime } from "@rental-os/platform-server/automation";
import { createPlatformCollaboration, createCollaborationRetention, PlatformCollaborationModule, createPlatformCollaborationOpenApi,
  withPlatformCollaborationHttpAccess, type PlatformCollaborationRuntime } from "@rental-os/platform-server/collaboration";
import { composeRentalApplication } from "@rental-os/rental-api/assembly";
import type { RentalHostCoreContext, RentalHostCoreSetup } from "@rental-os/rental-api/additional-cores";
import { createRentalHostModule, RENTAL_HOST_ASSEMBLY } from "@rental-os/rental-api/app-module";
import { createRentalHostHttpPolicy } from "@rental-os/rental-api/http-policy";
import { createRentalHostOpenApi } from "@rental-os/rental-api/openapi";
import { createRentalServiceCompletion } from "@rental-os/rental-core/collaboration";
import { createCrmHttpContribution, createCrmOpenApi } from "@rental-os/crm-core";
import { composeCrmPlatformHost, type CrmPlatformHost } from "@rental-os/crm-core/platform-host";
import { createCrmServiceCollaboration } from "@rental-os/crm-core/collaboration";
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
    extendCoreHttp: current => withPlatformCollaborationHttpAccess(withPlatformAutomationHttpAccess(current)),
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
    principals: source.principals, cores: connection.cores,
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
export function rentalCrmCollaborationModule(value: CoreDeploymentLock) {
  const { lock, crm } = selection(value);
  return createRentalHostModule<Host>({ lock,
    assemble: (database, configuration) => composeRentalCrmCollaboration({ database, configuration, lock }),
    createPolicy: createRentalHostHttpPolicy,
    openApi: (current, policy) => createPlatformCollaborationOpenApi(createPlatformAutomationOpenApi(createRentalHostOpenApi(current, policy,
      [{ manifest: crm.manifest, contribution: createCrmOpenApi() }]))),
    additionalHttp: assembly => [CrmHttpModule.registerFactory({ imports: [assembly], inject: [RENTAL_HOST_ASSEMBLY], useFactory: (host: Host) => host.crm }),
      PlatformAutomationModule.register<Tx>({ imports: [assembly], provider: { provide: "crm.automation", inject: [RENTAL_HOST_ASSEMBLY], useFactory: (host: Host) => host.automation } }),
      PlatformCollaborationModule.register<Tx>({ imports: [assembly], provider: { provide: "crm.collaboration", inject: [RENTAL_HOST_ASSEMBLY], useFactory: (host: Host) => host.collaboration } })]
  });
}
