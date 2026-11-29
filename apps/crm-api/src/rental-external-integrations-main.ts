/** 正式双Core外部接入启动叶；沿原rawBody/请求范围/生命周期，不迁移或自动开启投递。 */
import { bootstrapRentalComposition } from "@rental-os/rental-api/bootstrap";
import { rentalCrmCollaborationModule, type RentalCrmExternalIntegrationsOptions } from "./rental-collaboration";

/** 独占网络例外只能由受信调用方传入；默认仍拒绝私网，不从环境加载参加者或连接器。 */
export function bootstrapRentalCrmExternalIntegrations(options: RentalCrmExternalIntegrationsOptions = {}) {
  return bootstrapRentalComposition("disabled", lock => rentalCrmCollaborationModule(lock, { externalIntegrations: options }));
}

if (require.main === module) {
  bootstrapRentalCrmExternalIntegrations().catch(() => {
    console.error("Rental与CRM外部接入宿主启动失败；请核固定三仓、原迁移和授权运行配置。");
    process.exitCode = 1;
  });
}
