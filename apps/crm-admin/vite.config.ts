/** 构建只选择实际已安装的 CRM 标准包，核同一部署锁和完整字节后向浏览器发布无凭据清单。 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { CoreDeploymentLockSchema } from "@rental-os/core-contracts";
import { requireCorePackagePin } from "@rental-os/core-contracts/install";
import { platformAdminVite } from "@rental-os/platform-admin/vite";
// runner加载公共TS构建出口；原CJS环境入口仍交Node读取，避免被当作ESM执行。
const { apiProxyTarget, loadViteEnvironment, publicEnvironmentDefinitions } = createRequire(import.meta.url)("../../config/environment.cjs") as typeof import("../../config/environment.cjs");

export default defineConfig(({ mode }) => {
  const collaboration = mode === "rental-collaboration";
  // 组合模式不读取环境文件，但必须使用显式进程目标；不能因offline空配置回落到另一台本地宿主。
  const processEnvironment = collaboration || process.env.CRM_PROCESS_ENV === "1";
  const env = processEnvironment ? process.env : loadViteEnvironment(mode, fileURLToPath(new URL(".", import.meta.url)), loadEnv,
    { offline: mode === "ai-offline" });
  if (processEnvironment && !env.API_PROXY_TARGET?.trim()) throw new Error("进程配置模式须显式提供 API_PROXY_TARGET，禁止回落到默认API端口");
  const lockFile = process.env.CORE_DEPLOYMENT_LOCK?.trim();
  if (!lockFile) throw new Error("CRM 后台构建须提供 CORE_DEPLOYMENT_LOCK，与 CRM API 使用同一固定标准包和部署锁");
  const lock = CoreDeploymentLockSchema.parse(JSON.parse(readFileSync(lockFile, "utf8")));
  const crm = lock.cores.find(pin => pin.manifest.id === "crm");
  if (!crm || crm.manifest.scope.kind !== "tenant" || lock.dataCapabilities?.length
    || collaboration && (lock.cores.length !== 2 || !lock.cores.some(pin => pin.manifest.id === "rental"))
    || !collaboration && lock.cores.length !== 1)
    throw new Error("CRM后台须选择单CRM，或显式rental-collaboration模式的固定Rental＋CRM组合");
  const require = createRequire(import.meta.url);
  const packageRoot = resolve(dirname(require.resolve("@rental-os/crm-core")), "..");
  const { root, manifest } = requireCorePackagePin(packageRoot, crm, lock.platform.versions);
  if (collaboration) {
    const rentalRoot = resolve(dirname(require.resolve("@rental-os/rental-core")), "..");
    requireCorePackagePin(rentalRoot, lock.cores.find(pin => pin.manifest.id === "rental")!, lock.platform.versions);
  }
  if (!manifest.entries.admin || resolve(require.resolve("@rental-os/crm-core/admin")) !== resolve(root, manifest.entries.admin))
    throw new Error("CRM 后台正式出口与已核定清单入口不一致");
  const port = Number(process.env.PORT ?? 5180);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("PORT 须为有效的后台开发端口");
  const platform = platformAdminVite(), virtual = "\0crm-core-manifest";
  return {
    envDir: false,
    publicDir: platform.publicDir,
    envPrefix: [],
    define: publicEnvironmentDefinitions("admin", env),
    plugins: [...platform.plugins, { name: "crm-core-manifest",
      resolveId: (source: string) => source === "virtual:crm-core-manifest" ? virtual : undefined,
      load: (id: string) => id === virtual ? `export default ${JSON.stringify(manifest)}; export const collaboration = ${collaboration}; export const rental = ${JSON.stringify(collaboration ? lock.cores.find(pin => pin.manifest.id === "rental")!.manifest : null)};` : undefined,
      transformIndexHtml: { order: "pre", handler: (html: string) => collaboration
        ? html.replace('src="/src/main.tsx"', 'src="/src/rental-collaboration-main.tsx"').replace("Zelo · CRM", "Zelo · Rental 与 CRM") : html }
    }, tailwindcss(), react()],
    css: { postcss: { plugins: platform.postcss } },
    resolve: { alias: platform.alias, extensions: platform.extensions },
    // 固定workspace的合同产物为CJS；开发服务器须显式预构建浏览器实际使用的出口。
    optimizeDeps: { force: true, include: [
      "@rental-os/core-contracts", "@rental-os/core-contracts/automation", "@rental-os/core-contracts/automation/http",
      "@rental-os/core-contracts/business-components", "@rental-os/core-contracts/business-components-http",
      "@rental-os/core-contracts/collaboration", "@rental-os/core-contracts/collaboration/http", "@rental-os/core-contracts/github-discovery",
      "@rental-os/platform-core-host/core-package-ports",
      "@rental-os/platform-core-host/core-package-selection/protocol", "@rental-os/platform-core-host/core-package-preparation/protocol",
      "@rental-os/platform-core-host/core-package-source-protocol",
      "@rental-os/crm-core/contracts", "@rental-os/crm-core/timeline-contracts", "@rental-os/crm-core/opportunity-contracts", "@rental-os/platform-contracts",
      "@rental-os/platform-contracts/automation", "@rental-os/platform-contracts/commerce",
      "@rental-os/platform-contracts/service-identities", "@rental-os/platform-contracts/federation",
      "@rental-os/platform-contracts/external-webhooks", "@rental-os/platform-contracts/connectors",
      "@rental-os/platform-contracts/rich-text", "@rental-os/platform-contracts/subscription"
    ] },
    server: { port, proxy: { "/api": { target: apiProxyTarget(env), changeOrigin: true } } }
  };
});
