# CRM 管理端宿主

本应用默认选择独立 CRM Core。登录、公共设置、侧栏、面包屑、主题、会话、HTTP 客户端和查询缓存由 `@rental-os/platform-admin` 提供，CRM 配置、客户、服务记录和跟进页从 `@rental-os/crm-core/admin` 装配。业务规则与授权仍由 CRM API 和公共身份服务裁定。

显式 `build:collaboration` / `dev:collaboration` 选择 `rental-collaboration` 模式，核同一次 Rental＋CRM 完整包和部署锁，挂载原自动化页与跨Core关联/步骤页。此模式只读进程配置、不读取环境文件；必须显式提供 `API_PROXY_TARGET` 指向[原双Core宿主](../crm-api/README.md#可选-rental-服务协作)，缺失即拒绝启动，不回落默认API端口。它不安装模型、不自动启用规则，也不把单CRM页面证据当作双Core业务通过。

## 装配入口

双 Core 模式使用独立的 [rental-collaboration-main.tsx](src/rental-collaboration-main.tsx)，同时登记 Rental 与 CRM 的正式页面贡献。Rental 原经营空间、通知、公共管理页与 CRM 共用一份浏览器会话、运输和公共后台外壳；未获 Core 成员或业务权限的页面仍不可访问。单 CRM 模式不导入 Rental。

Vite 在 HTML 模块解析前选择对应入口，开发和生产构建使用相同模式；只在 HTML 输出后改脚本地址无法切换已编译的入口。验收须在实际产物同时核到两套 Core 页面和 Rental 经营空间。

Core 和空间切换由底座统一呈现。宿主通过 `useCoreWorkspaces` 只登记 Rental 原受权经营空间及 `switchWorkspace`；CRM 当前是租户范围，不借用 Rental 空间或显示其空间名。切换 Core 后业务菜单分别显示，各自空间由所属 Core 的原会话适配保留；公共管理和显式跨 Core 协作独立分组。两 Core 仍共用唯一认证和缓存，切换偏好不授予页面或业务权限。

本地开发可显式设置 `VITE_SHOW_ACCOUNT_SHORTCUTS=true`，展示原 `demo/admin`、`demo2/admin`、`platform/admin` 填号及演示密码设置。服务端仍须显式选择原 `personal-demo` 部署配置及 `LOCAL_DEMO_PASSWORD_RESET_ENABLED=true`；只在 loopback 开发环境使用，前端开关不授予重置权限。该入口不生成或覆盖业务数据。

- [main.tsx](src/main.tsx)：注册 CRM 页面贡献，并创建唯一公共浏览器会话与后台应用。当前 Core 提供 `/cores/crm/settings` 配置页；宿主不复制页面或业务实现。
- [vite.config.ts](vite.config.ts)：读取显式部署锁，经 `requireCorePackagePin` 核对实际安装标准包的身份、版本、源码来源及完整摘要，再把清单交给前端。仅接受一个 `crm` Core，拒绝其他 Core 和未接入的数据能力；同时确认 npm 的后台正式出口就是清单声明入口。
- [CRM 页面](../../packages/crm-core/admin/index.tsx)：首次绑定、日常设置与原操作核对的唯一呈现。公共页面接入和会话约束见[平台 SDK](https://github.com/JinPen-G/Zelo/blob/bfaa1bfe752ec2e0f10ad4a0086251dae751d524/packages/platform-admin/src/core/README.md)。

## 构建与运行

先按 [CRM API](../crm-api/README.md) 准备同一标准包、部署锁及实际数据库和授权。npm 解析的 `@rental-os/crm-core` 必须是该固定完整包，含 `core.manifest.json`、编译产物、后台入口、资料及迁移；只构建源码或仅有相同版本号不满足完整包校验。不要覆盖正在使用的源码目录来补齐包材料。

在已准备依赖和固定材料的宿主中，使用当前进程变量选择与 API 相同的锁和地址：

```powershell
$env:CORE_DEPLOYMENT_LOCK = 'C:\crm-host\prepared\core.deployment.lock.json'
$env:API_PROXY_TARGET = 'http://127.0.0.1:3000'
$env:CRM_PROCESS_ENV = '1'
npm run build -w @rental-os/crm-admin
npm run dev -w @rental-os/crm-admin
```

`CORE_DEPLOYMENT_LOCK` 为构建必填，不进入浏览器。`PORT` 默认 `5180`；`VITE_API_BASE_URL` 默认 `/api`；开发代理由 `API_PROXY_TARGET` 指向同一 CRM API。部署 Web 使用同源 API 或受控反向代理。环境加载复用[公共读取器](https://github.com/JinPen-G/Zelo/blob/bfaa1bfe752ec2e0f10ad4a0086251dae751d524/config/environment.cjs)的公开字段白名单，正常 dev/build 会读取项目环境文件；`ai-offline` 模式关闭此环境文件读取，但仍要求真实固定包和锁。

`predev/prebuild/prelint` 会构建公共 Core 宿主依赖；`build` 还会生成 Web 产物。运行前应核对本应用 [package scripts](package.json)，这些命令不负责安装、迁移或启用生产功能。

`CRM_PROCESS_ENV=1` 仅使用显式进程配置，不读取环境文件，并强制填写 `API_PROXY_TARGET`，适用于独占本地安装与部署。常规环境文件模式仍按上面的公共读取器办理。

构建和开发沿 Vite 的 `runner` 配置加载器消费公共 `@rental-os/platform-admin/vite` TypeScript出口；原CJS环境读取器通过Node `createRequire`加载。开发服务器每次启动重新预构建实际浏览器使用的公共和CRM合同CJS出口，避免链接workspace被当作原生ESM，或同版本合同重建后仍读取旧预构建缓存。两者保持各自模块语义，无须改写公共SDK或补装构建依赖。

公共应用会静态读取服务身份、联邦、Webhook与连接器的路径常量，因此这四个正式合同子出口也须预构建；登记它们不选装对应服务或启用外部接入。

完成服务端准备后，依次由 SaaS 管理者登记部署准入并开通租户 CRM，由租户管理者分配 CRM 成员和业务角色。首次绑定要求租户管理者本人也有 CRM 成员分配；日常维护要求 `crm:settings:manage`。未分配时菜单与直接地址均受公共会话目录限制，服务端对每个操作重新核权。未知结果保留原操作键，仅通过原收据核对。

本入口当前装配 CRM 配置页。Agent 页面、持续执行和对应宿主能力属于后续明确实现范围；导入后台或注册页面不会启用模型、后台任务或自动外发。

## 验证入口

离线源码类型检查复用现有入口，不加载 Vite 配置、不读取环境文件、不启动服务或生成磁盘产物：

```powershell
node scripts/check-selected-prisma-types.cjs --deps '<已有 node_modules 绝对路径>' --mode platform --config apps/crm-admin/tsconfig.json
```

类型检查不能代替固定标准包字节检查、实际 Web 构建、浏览器登录、首次绑定和保存验收。实际宿主还需覆盖缺包/错锁拒绝、无成员分配、无设置权限、切换身份、停止 CRM 新业务、原操作收据恢复，以及与公共后台共存的路径。
