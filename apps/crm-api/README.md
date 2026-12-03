# CRM API 宿主

本应用在组合层显式选择 `@rental-os/crm-core`，复用公共平台的身份、Guard、请求上下文、数据库、Core 准入与成员分配。CRM 业务、SQL、迁移和页面仍由独立 Core 包持有；公共底座不反向导入 CRM，也不依赖 Rental 数据。

## 入口与事务

- [main.ts](src/main.ts)读取进程指定的部署锁，检查 Node 与合同版本后启动 Nest；API 前缀为 `/api`。入口不读取环境文件，不执行迁移。
- [assembly.ts](src/assembly.ts)核对实际安装的完整标准包与公共数据基线，组合公共 Core 服务和 CRM。HTTP 绑定与 CRM 初始化使用同一个 `composePlatformCoreBindings` 实例，原 opaque 事务句柄经该实例解析；事务中的部署观察复用原连接。
- [app.module.ts](src/app.module.ts)连接公共 Auth/Guard、CRM HTTP、同源 OpenAPI 和权限目录。宿主仅登记清单中的权限元数据，不自动授予任何角色、租户或成员。
- [lifecycle.ts](src/lifecycle.ts)持有唯一数据库生命周期：停止接收新请求，等权限初始化、Guard 和完整处理器结束，HTTP 关闭后断库。客户端放弃响应不取消已派发的业务操作。
- [CRM Core](../../packages/crm-core/README.md)提供业务实现，[CRM 管理端](../crm-admin/README.md)提供独立 Web 装配。

默认宿主提供首次绑定、配置、本人客户、联系人及联系偏好、基础资料共享、销售流程与商机、手工活动、客户及商机待办、附件 API、原服务记录/跟进查询与原操作核对。跨 Core 服务记录和跟进由下述正式协作参加者提交；缺少来源参加者保持不可用。线索、持久提醒、自动化获客和 Agent 继续建设。

## 可选 Rental 服务协作

[rental-collaboration.ts](src/rental-collaboration.ts)消费两个独立包的正式出口，沿 Rental 唯一 Auth/Guard/Client 和绑定事务实例装配 CRM、公共自动化与协作。默认单 CRM 不导入 Rental；显式安装同源 `@rental-os/rental-api`、`@rental-os/rental-core` 后使用：

```powershell
npm run build:collaboration -w @rental-os/crm-api
npm run start:collaboration -w @rental-os/crm-api
```

双Core构建消费原 `build-selected-prisma.cjs`，须先按Rental原入口生成宿主专属Client并将 `RENTAL_PRISMA_CLIENT` 指向该目录的绝对 `index.d.ts`。不使用默认 `node_modules/.prisma`。本仓[固定准备器](../../scripts/prepare-workspace.cjs)提供相同脚本与锁；新装迁移材料沿 `apps/rental-api/dist/prepare-deployment.js <公共发行JSON> <Rental完整包> <新迁移目录> --additional-core <CRM完整包>` 生成，公共及各Core SQL仍归各自原账。

启动沿 Rental 的 `DATABASE_URL`、`AUTH_TOKEN_SECRET`、`RENTAL_DEPLOYMENT_LOCK`、`RENTAL_AI_MODE=disabled` 正式进程配置，不读 `.env`、不迁移或默认授予成员。部署锁必须是同一次公共底座＋Rental＋CRM完整包与原迁移准备的组合。CRM 采用清单声明的完整前进 SQL，公共协作迁移须已按所选公共数据计划正式登记并经原物理观察；类型检查不能替代该前置。

先给操作者当前双方 Core 成员资格、客户主关联及原动作/字段权限，再沿原绑定入口初始化 CRM。后台明确建立原 Rental 订单与已有 CRM Customer 的关系；无关联/多关联进入待人工。通过原自动化页保存并发布 `ruleDefinitions()` 给出的两条规则，委托为发布人。普通 `order.settle` 的同事务原成功收据触发 `order.settled`，随后原 Activity 与 Task 分别提交。默认 worker 关闭，沿受权 `/api/platform/automation/advance` 有界推进，不在启动时自动发布规则。

目标暂不可用时，原事件和执行先留下同一协作定位；实际业务事务仍核当前双方权限。后继失败只接续后继原步骤；已派发只查询原键/收据。修正关系不改已采用版本，停用 Core 保留当前仍获权原结果读取，撤回成员或对象权后拒绝读取。删除预检保留协作引用，不把缺表或观察失败判作没有历史依赖。

双Core宿主在同一自动化实例静态装配协作 `executionRetention` 与 `eventRetention`，清理前核当前租户的原执行/事件引用。时间线所需事件及成功步骤引用继续保留；只有引用按正式生命周期释放后才交原有界清理器处理，不删除第18外键或另记成功账。

### 显式服务身份与原事件出站

`composeRentalCrmCollaboration().serviceIntegration` 给出两Core各自的 `participants.cores`、`participants.operations` 与 `connectors`。`rental/order.settled/v1` 读取原订单完成事件；`crm/service.recorded/v1` 读取原Activity及其受权Rental来源。只接受显式选定对象，字段从各Core同源schema选取；服务主体始终是 `ServicePrincipal`，负责人仅用于当前委托复权。未登记普通订单、客户、Activity或Task写操作，也没有入站写连接器。

选装入口 [rental-external-integrations-main.ts](src/rental-external-integrations-main.ts) 调用 `rentalCrmCollaborationModule(lock, { externalIntegrations: {} })`，将这组 `participants` 传给公共 `createPlatformServiceIdentities`，把 `connectors` 传给 `createPlatformWebhooks`。模块通过Rental的 `additionalHttp(assembly, platform)` 复用唯一公共模块、数据库、原 `PlatformAuthenticationRepository` 与 `SecretBox`；经营模块只创建一份 `PLATFORM_COMMERCE`，服务占用登记沿 `serviceIdentityCommerceAuthority()`。不另建缺extension的身份仓储，不把Rental负责人变成AutomationActor。上述工厂、Guard、模块及OpenAPI分别沿 `@rental-os/platform-server/service-identities`、`/external-webhooks` 正式出口组合。

沿已有 `build:collaboration` 构建后，显式运行 `node apps/crm-api/dist-collaboration/rental-external-integrations-main.js`。进程配置与普通双Core入口相同，须先准备包含公共第19迁移的固定三仓组合和原库账；入口不执行迁移或开户，不自动授予服务配额、创建连接或启用投递。普通 `start:collaboration` 和单CRM构建继续关闭该选装，不新增安装依赖。

同一Webhook实例的 `application.outbound` / `application.retention` 经宿主的可选 `outbound` / `eventRetention` 交给**这个**自动化实例。闭包在接收请求前由唯一Nest provider完成，缺件抛错；既有协作execution/event保留参加者仍登记。`createPlatformDiagnosticsRuntime` 创建一份有界Recorder，自动化与Webhook复用同一实例，采样和worker默认关闭。受信调用方可显式使用 `bootstrapRentalCrmExternalIntegrations({ network, diagnostics })`；`network` 仅接受正式 `StaticIntegrationNetworkPolicy` 的精确独占origin/IP，不能从环境或租户输入取得内网例外。默认仍拒绝私网，未选择联邦登录或任何入站行业写操作。

请求沿原Rental身份middleware、精确分流和生命周期，选装Guard只接受实际登记的两个服务POST及原签名接收GET/POST；错误方法、未登记服务、staff路径均不借用该入口。服务管理和Webhook管理仍走当前人类租户权限，服务凭据不能进入普通人类API。原Nest `rawBody:true` 与Webhook控制器直接消费原始Buffer，签名/时效/限流及持久回执仍由公共实现负责。

公开输入是各Core的 `RentalServiceCompletionReadSchema` / `CrmServiceRecordedReadSchema`；正式HTTP路由分别为 `/api/integrations/services/rental/order.settled/v1` 与 `/api/integrations/services/crm/service.recorded/v1`。原服务凭据、租户头、租约和服务范围仍由公共运行器验证。当前合成库定向证据只覆盖Core参加者的当前成员/对象/字段及原事实读取，不包括第19迁移、真实凭据管理或外部Webhook投递。

当前公开接线仍为开发候选；原独占合成库已验证真实双Core原业务、撤权/停用、部分成功和unknown同键恢复。最终纠错/分页/排队换会话页面尚未实页复验；API、内存行为及构建分别留证，不能互相替代。验收组合须列明三个仓库完整固定SHA，无模型调用、外发、发布或生产迁移证据。

## 固定材料与准备

宿主只接受一个租户范围的 `crm` Core，不接受额外 Core 或未装配的数据能力。部署须使用同一组固定材料：公共底座发行 JSON、完整 CRM 标准包、由二者生成的 `core.deployment.lock.json`。实际 npm 解析的 CRM 包须含清单声明的编译入口、后台源码、API 资料和原始迁移，并通过 `requireCorePackagePin` 完整摘要核验；仅有源码、版本号或单独的 `dist` 不足以启动。

先按[公开接入手册](https://github.com/JinPen-G/Zelo/blob/bfaa1bfe752ec2e0f10ad4a0086251dae751d524/packages/core-contracts/README.md)和[平台 API](https://github.com/JinPen-G/Zelo/blob/bfaa1bfe752ec2e0f10ad4a0086251dae751d524/apps/platform-api/README.md)准备固定公共包、公共数据库 Client 与依赖，再构建本宿主。`build` 仅编译本应用，不重建已核定的 CRM 包。标准 CRM 包的生成入口见其 README；应在独立准备目录安装和核验，不能覆盖正在使用的包字节来临时补齐材料。

```powershell
npm run build -w @rental-os/crm-api
node apps/crm-api/dist/prepare-deployment.js '<固定底座发行JSON>' '<完整CRM包目录>' '<新部署目录>'
```

[prepare-deployment.ts](src/prepare-deployment.ts)只在新的目标目录生成固定部署锁和公共＋CRM Prisma 迁移组合，不执行安装、迁移或数据库连接。生成目录是部署材料，尚未代表数据库已就绪。部署者须另行执行原受控迁移流程，并核定公共表、CRM 自有表和完整迁移原账。

## 启动与开通

环境值由部署方通过进程提供。`DATABASE_URL`、`AUTH_TOKEN_SECRET`、`CORE_DEPLOYMENT_LOCK` 必填；`API_PORT` 默认 `3000`，`TRUST_PROXY_HOPS` 默认 `0`，只接受范围内的十进制整数。`DATABASE_CONNECT_ON_START=true` 可显式提前连接，权限目录初始化本身也会访问数据库。`CORE_PACKAGE_STORAGE_ROOT` 指定公共包管理材料目录。

完成 CRM 数据版本 `0.1.18` 的部署和绑定核定后，可为单 CRM 宿主设置 `CRM_TASK_REMINDERS_ENABLED=true`。执行器默认关闭，只生成持久站内提醒。宿主关停会等待已派发的生成事务结束，再释放数据库连接。多进程使用同一业务排期键去重。

```powershell
$env:CORE_DEPLOYMENT_LOCK = 'C:\crm-host\prepared\core.deployment.lock.json'
npm run start -w @rental-os/crm-api
```

权限登记在启动时只执行一次，也可由部署者显式运行 `npm run register:permissions -w @rental-os/crm-api`。该命令核固定包并同步清单权限，结束时释放连接；它不授予角色、不迁移、不启用 CRM。

部署者完成真实数据库准备后，SaaS 管理者登记部署准入并给租户开通 CRM，租户管理者分配 CRM 成员及业务角色。首次绑定还要求操作者具备公共租户管理资格且本人已分配 CRM；日常配置另核 `crm:settings:manage`。授权收回、CRM 停用、修订冲突和未知结果均由原服务边界处理。未知结果只用原操作键核对收据，不能换键重发。

宿主挂接公共 Core 包管理 HTTP 和 OpenAPI，但默认组合未提供部署执行器或编译材料读取器，安装/升级执行保持不可用。可由受控组合通过 `CrmCorePackageOptions` 注入实际实现；不能将页面或接口存在当作升级链路已接通。完整发行打包、升级与恢复属于后续交付。

## 验证范围

源码类型检查使用现有离线入口，不加载启动文件、环境文件或真实数据库：

```powershell
node scripts/check-selected-prisma-types.cjs --deps '<已有 node_modules 绝对路径>' --mode platform --config apps/crm-api/tsconfig.json
```

Core 的 SQL、事务与绑定行为继续使用其现有内存测试。生命周期可用受控数据库/权限端口验证排空和失败行为，但这些证据不替代真实 Auth、MySQL、迁移、标准包启动或浏览器首次配置验收。本阶段没有独立运行包发布证据。
