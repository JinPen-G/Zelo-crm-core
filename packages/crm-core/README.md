# 销售 CRM Core

`@rental-os/crm-core` 是独立、租户范围的销售 CRM。公共平台提供身份、成员授权、绑定事务、后台外壳及审计；CRM 拥有业务合同、配置、数据迁移和页面。公共平台不导入本包，宿主按所选组合显式装配。

当前 `0.1.26` 开发候选包含首次设置、本人客户、企业联系人、关系内联系偏好、基础资料共享、销售流程发布、商机推进与关闭历史、附件 API、手工活动及其附件、客户和商机待办、客户综合时间线、持久站内提醒、客户与待办交接，以及线索建档、状态、公海领取、本人联系点、线索活动/附件/待办和原子转化中的逐项任务去向。线索历史管理交接、团队范围、导入导出、自动化获客、自动化客户维护和 **CRM Agent** 继续按后继切片交付。此前双 Core 预览固定 Rental `0.2.2`＋CRM `0.1.18`；宿主负责人正在迁入统一 Zelo workspace 并改为源码热更新，新运行来源由该宿主核定。CRM `0.1.18` 已通过标准包冷安装、真实 Auth/MySQL 业务冒烟及 Web 生产构建；`0.1.26` 尚未安装，后续候选的宿主联验、提醒进程重启、活动附件真实存储及页面验收待完成。

CRM Agent 的目标能力是接受业务目标，分析获权资料，拆解并执行计划，根据客户回复调整后续行动，持续完成潜客发现、资料补全、触达转化及客户跟进、复访和沉默唤醒。计划、工作记忆、等待与人工接管须可持久恢复；真实业务结果以原领域和渠道收据为准。范围内自动执行须有明确委托、额度与停止条件，超范围动作重新核定批准。

Agent 工具和销售策略由本 Core 提供，宿主通过公开出口组合公共 Runner 与原 AI Native 的 Gateway、预算、批准和持久化参加者。当前清单尚无 AI 入口或工具，不能把上述目标能力视为已经接通。早期接入分析在原固定版本发现 Rental 依赖及租户级 Gateway 范围缺口，后继接入须按实际所选公共 SDK 重新核定；不能伪造 Rental workspace、复制模型网关或将 CRM 写入底座。手工 CRM 可独立于模型运行；完整 CRM 交付仍须包含 Agent 的实际获客与维护闭环。

## 入口与依赖

| 正式出口 | 用途 |
| --- | --- |
| 根出口、`/server` | 清单、生命周期与领域配置服务；无自动宿主注册 |
| `/contracts` | CRM 的请求、响应和运行时校验 |
| `/http`、`/openapi` | 同源 HTTP 政策及接口资料 |
| `/mysql` | 参数化 SQL 仓储、事务、物理结构与移除依赖观察 |
| `/platform-host` | 真实公共身份、Core 使用权、绑定和审计适配 |
| `/nest` | 由宿主显式注册的 HTTP 模块 |
| `/admin` | 客户、线索、商机、活动、待办与配置页面贡献，使用公共 React/UIArc 页面与表单 |
| `/collaboration` | 显式来源参加者、CRM原动作/收据与同事务后继事件；不导入Rental |
| `/timeline-contracts` | 服务记录、跟进、受权时间线及原收据的同源校验 |
| `/package` | 生成并检查标准 Core 归档 |

领域入口只消费 `core-contracts`、Zod 和 Node 标准库。SQL、Nest、公共身份及 React 依赖位于对应适配出口，不依赖 Rental、AI、行业 Prisma 模型或另一工作树的生成物。构建先准备所选正式公共包，`npm run build` 只编译本包，不触发公共包重建。

源码链路：[HTTP声明](src/http.ts) → [Nest适配](src/nest.ts) → [配置服务](src/service.ts) → [窄端口](src/ports.ts) → [MySQL](src/mysql.ts)。[平台适配](src/platform-host.ts)提供当前身份与授权租约，[生命周期](src/server.ts)在原绑定事务中初始化；[后台页面](admin/index.tsx)是直接消费者。

## 宿主装配

按固定版本的[公开 Core 接入手册](https://github.com/JinPen-G/Zelo/blob/bdf4956b79e18b37d6d2cc3ce184b49ba8c5cee7/packages/core-contracts/README.md)准备公共底座和显式部署锁。仓库提供独立 [CRM API 宿主](../../apps/crm-api/README.md)与 [CRM 管理端宿主](../../apps/crm-admin/README.md)，在组合层选择本包；本包不默认加载到零 Core 应用。宿主源码接线与离线验证不替代真实安装、数据库和浏览器验收。

后台遵循 Zelo `cc16804f8c167f8cece379c3ea1a1d32a2eed596` 的[职责边界](https://github.com/JinPen-G/Zelo/blob/cc16804f8c167f8cece379c3ea1a1d32a2eed596/packages/core-contracts/README.md#后台接入的职责边界)与[UI/token 接入](https://github.com/JinPen-G/Zelo/blob/cc16804f8c167f8cece379c3ea1a1d32a2eed596/packages/platform-admin/src/core/README.md#ui-与-token-接入)。页面消费公共 `/core`、`/ui`、`/styles`，业务保存与提交使用原异步生命周期；Shell、主题、容器、公共按钮语义、会话与 QueryClient 由底座统一提供。CRM 为租户范围，不登记 Rental 经营空间。本片类型检查仍使用固定 `f8ae0b966f53777a2ddb188df22f82c4b2d263f0` SDK，新规范固定版本的宿主验收另行核定。

1. 从已检查的 CRM 标准包取得清单；对当前代码使用 `createCrmManifest` 时，必须传真实固定源码仓库和提交。使用 `createCrmHttpContribution` 登记受控 HTTP 政策，数据库观察接入 `readCrmPhysicalData`。
2. 使用 `composeCrmPlatformHost`，注入公共数据库、用户、审计、订阅与部署可用性；`deploymentForTransaction` 复用当前原事务，避免持锁时重新等待根连接。
3. 使用公共 `composePlatformCoreBindings` 的实际返回值，将其 `resolveTransaction(handle, scope)` 传给 CRM。它必须与 HTTP 绑定入口的运行时是同一个实例。注册表、部署目录和运行时可在宿主同步构造阶段通过闭包连接，构造结束前不能接收业务请求。不要把 opaque 句柄强制转换为数据库客户端，不在 initializer 中开启新事务。
4. 公共 `composePlatformCoreApplication` 的返回类型未暴露事务解析器；消费方可使用细粒度公共组合，并让 `application.management.bindings` 指向上一步实际运行时。不能从另建的绑定实例解析已有句柄。配置接口装配 `CrmHttpModule.registerFactory`，同一 `service/principals` 供 HTTP 使用，继续保留公共 Guard 和响应信封。
5. 后台通过 `registerCoreAdminPages([{ manifest, contribution: createCrmAdmin() }])` 将页面交给 `createPlatformAdminApplication`；Vite、主题和样式沿公共 `platformAdminVite()` 与正式样式出口，不新建后台壳。

首次绑定由公共租户管理资格、CRM 成员分配及订阅准入决定；配置管理权不能代替绑定资格。初始化在同一事务建立默认来源“手工录入”、流程版本 1 及“需求确认 → 方案沟通 → 商务协商 → 待决策”四个开放阶段。公共绑定、初始化事实、绑定收据和审计一起提交或回滚。

日常配置须当前 `crm:settings:manage`，只修改业务时区和默认币种，不授予对象读权、不编辑公共角色、不修改已有流程版本、来源字典或历史快照。首版录入币种为 CNY、HKD、USD、EUR、JPY、GBP、SGD、AUD、CAD、TWD；没有换汇、税费或支付计算。销售流程通过下文的独立版本发布入口维护；来源编辑仍待后续实现。

## 数据与恢复

[原迁移](migrations/001-crm.sql)保留三个配置表及原摘要；[客户增量](migrations/002-customers.sql)和[服务跟进增量](migrations/003-service-followup.sql)分别增加客户主关联与原操作、Activity/Task及原操作表。主键、索引、关联与每条业务查询均含租户边界。迁移必须经过所选 Core 的原部署流程，不能追加到零 Core 平台迁移或应用启动逻辑。

[成员引用增量](migrations/004-platform-member-ids.sql)将七个成员引用列扩大为200字符，沿公共 `MemberCoreAssignmentSchema` 接受正常建号的 `user_` 前缀。CRM自有对象及原操作ID仍限制36字符，账号与权限仍由原平台决定。部署先执行这份前进迁移，再启用0.1.3；旧三份SQL和历史收据不重写，不在应用启动时自动执行DDL。

[物理观察](src/data-plan.ts)先核全部已登记SQL摘要，再将显式InnoDB与早期省略外键动作的写法转换为公共结构解释器支持的等价表示；MySQL原账和迁移字节不改。实际引擎、列、索引、CHECK与外键仍须从当前数据库核定，不能只凭迁移成功放行。

客户修改使用 `POST /api/cores/crm/customers/:customerId/update`，与列表查询的 `/customers/query` 明确分开；HTTP政策、Nest、OpenAPI和后台沿同一合同，不能依赖路由登记顺序区分读取与修改权限。

## 企业联系人

企业客户详情进入“企业联系人”，可查有效和已结束的关系，按修订修改称呼、职务及业务角色，保留离职前的关系记录。新增可创建最小自然人，或明确引用当前获权的个人客户或企业联系人。两家企业引用同一人时，各自的资料独立编辑，列表与原结果只返回当前关系字段。

[同源路由](src/contact-http.ts)由独立宿主显式装配，[领域服务](src/contact-service.ts)先锁当前本人范围内的企业客户，再写关系，[MySQL 适配](src/contact-mysql.ts)同事务写原收据及公共审计。查阅需要客户和联系人读权限，写入另外核对应创建或修改权限。已结束的关系只读，后续重新任职可用原身份创建新关系。归档客户不能新增、引用或编辑联系人。

[联系人前进迁移](migrations/005-contacts.sql)自数据版本 `0.1.4` 生效。

## 联系方式与偏好

从客户资料或企业联系人进入“联系方式与偏好”，录入邮箱或含国家代码的电话，按邮件、电话或短信分别记录销售跟进、服务或营销的联系依据。新地址的联系依据为未知。停用后保留历史，并允许补录明确拒绝。

[联系点服务](src/contact-point-service.ts)要求当前获权客户和独立的联系点权限。企业联系人还需当前联系人读取权限。登记联系依据时保存来源、发生时间、录入人和修订，追加原记录，并同事务保存原收据和审计。按地址或待核定范围暂停其他关系的触达需专门权限。其他关系的确认接口只返回该用途的当前判断。普通编辑保留原拒绝，重新核定暂停范围的流程仍待接入。

[联系点迁移](migrations/006-contact-points.sql)自数据版本 `0.1.5` 生效。当前判断接口核查联系依据，外发由自动化执行链负责派发前权限复核、审批、频率限制和真实回执。

## 线索与公海

“线索”入口可建档、修改需求和下次联系时间、核定依据后开始跟进、标无效及沿原编号恢复。线索可暂不确定企业或个人身份；建档不会自动产生客户或自然人。开始跟进选择已发生的接洽，或当前有效的销售跟进联系路径。路径核定仅记录原联系点及修订，不产生电话、邮件或活动事实。转化通过下文的预览与原子提交完成。

分配须核接收人当前账号、CRM 成员分配以及线索读取、维护和跟进权限。退回公海保留原资料和历史，清除待联系时间。公海只显示未分配、未归档的新建线索摘要；领取同时核原归属、状态和修订。全租户读、租户分配、公海读、领取与退回分别核显式权限，公共 `all` 或客户共享不自动授予这些能力。

[同源合同与 HTTP](src/lead-http.ts) → [线索服务](src/lead-service.ts) → [MySQL 执行](src/lead-mysql.ts)由独立宿主装配，[页面](admin/leads.tsx)沿同一权限和原操作核对。线索、版本、原收据与审计同事务，列表与总数处于同一配置行锁观察边界。分配后旧负责人不能读取完整资料，但仍可按本人原键核对最小收据。数据版本 `0.1.20` 增量见 [021-leads.sql](migrations/021-leads.sql)。

## 线索联系方式与依据

本人线索可在转化前独立录入邮箱或电话；租户线索读取权不开放他人的联系点。新地址默认 unknown，依据按渠道、用途和拒绝范围记录，普通编辑不能解除明确拒绝。停用保留原证据，无效或归档线索仍可补录拒绝，已转化线索的联系点只读。

[同源 HTTP](src/lead-contact-point-http.ts) → [联系点服务](src/lead-contact-point-service.ts) → [原线索事务参加者](src/lead-contact-point-mysql.ts)，由[后台页面](admin/lead-contact-points.tsx)消费。原收据只返回操作、线索、联系点、动作和修订；失应答按原编号核对。地址级或未核定范围的拒绝需要显式权限，[地址判断](src/contact-destination-mysql.ts)同时消费客户和线索的原拒绝，只返回判断，不释放其他关系资料。旧绑定数据不查询新的线索联系表。

跟进资格在同一事务重查主线索、有效联系点、销售跟进允许依据和地址拒绝，再保存线索、原版本、收据及审计。数据版本 `0.1.21` 增量见 [022-lead-contact-points.sql](migrations/022-lead-contact-points.sql)，前 21 条 SQL 字节保持。Core/API/Admin 类型、AntD lint、同源路由与真实 MySQL 连接内临时表冒烟通过；单连接授权夹具不代表完整 Auth、并发或页面验收。

## 线索转化

[转化页面](admin/lead-conversion.tsx)先确认主体类型，明确新建客户或关联本人同类型的有效客户，再选择企业联系人及可选商机。个人客户复用客户自身的自然人身份；企业联系人可明确新建身份、关联该客户的已有关系，API 还支持复用当前获权身份来源。新建线索可以直接转化，无须补造一次跟进。无效、归档、未分配或已转化线索不能转化。

[同源 HTTP](src/lead-conversion-http.ts) → [转化服务](src/lead-conversion-service.ts) → [原事务参加者](src/lead-conversion-mysql.ts)复用客户、联系人、商机、联系点和客户待办的原用例。预览只保存方案，五分钟内提交仍须重核原线索、目标修订、关系、有效来源、销售流程及当前权限；创建资格由对应领域逐项核定。消费预览、各对象、原线索版本、唯一转化映射、收据及审计一起提交，失败全部回滚。相同操作返回原映射，同一线索不会二次建出客户。

每次显式选择至多 50 个原联系点及目标关系。无法确认同一联系对象的允许依据保持未知；当前地址拒绝阻止继承允许，明确拒绝保留并优先于目标已有允许，新建停用点保持停用。映射保留原点及修订、原证据来源，未选项留在线索。原下次联系日期可保留，也可明确按原时间建立本人客户待办。历史继续按原线索授权查看，目标关系不自动获得历史。完整历史管理交接仍待后继切片。

数据版本 `0.1.22` 增量见 [023-lead-conversions.sql](migrations/023-lead-conversions.sql)，前 22 条 SQL 保持。0.1.25 的 Core/API/Admin 类型、AntD lint、108 条同源 HTTP/OpenAPI/Nest 路由、公共结构解释和独占 MySQL 临时表原子冒烟通过。真实 Auth、多连接并发、浏览器和新版本标准安装尚未验。

## 线索活动、附件与待办

线索详情提供[手工活动](admin/manual-activities.tsx)、[线索附件](admin/lead-attachments.tsx)和[线索待办](admin/customer-tasks.tsx)入口。活动仍按已发生事实、原版本和原收据记录；附件消费原公共文件会话及 CRM 字节释放前授权。线索处于无效、归档或已转化状态时，不接受普通新活动、改期或附件写入，原记录沿当前本人范围读取。租户线索读取权不开放其他人的这些记录。

待办的[同源合同](src/lead-task-contracts.ts) → [服务](src/lead-task-service.ts) → [原线索事务仓储](src/lead-task-mysql.ts)保留独立主关联、修订、排期、处置原因与审计。转化须完整列出当前全部未完待办，逐项选择原线索保留、转交客户、转交本次新建商机、实际完成或取消。目标待办复用对应原用例，保留原截止与提醒时间；源版本、最小映射、原收据及审计一起提交或回滚。已转化线索仅能完成或取消与原转化匹配的保留待办。仅保留不改变排期修订，已有提醒继续沿原编号展示，不重复生成。

数据候选 `0.1.23` 增量见 [024-lead-tasks.sql](migrations/024-lead-tasks.sql)。原 23 条迁移字节保持。必要类型与单连接 MySQL 临时表冒烟通过，授权和审计使用明确夹具，未进行完整 Auth、多连接、浏览器或新版本安装验收。普通分配、无效、退公海和恢复仍要求先处置未完待办；这些动作的完整逐项方案、纠错说明与历史管理交接继续建设，历史不会因转化自动扩大可见范围。

## 客户资料共享

具备公共租户管理资格及 `crm:access:manage` 的 CRM 成员可在“客户共享”授予或撤回基础资料读取。可授范围来自本人负责的客户，或持有明确 `crm:customer:read-tenant` 且公共数据范围为 `all` 时的本租户客户。受邀成员仍须当前可用、已分配 CRM 并持有客户读取权限。

列表、数量和详情使用同一授权条件。撤回和成员重新分配可使旧共享失效。共享只覆盖客户基础资料，编辑、企业联系人、联系方式、活动和附件继续由自身权限和关系决定。授权与原收据、审计同事务。此版本采用显式成员共享，团队映射继续后置；负责人转交使用下文的专门交接命令。迁移见 [008-customer-access.sql](migrations/008-customer-access.sql)。

## 销售流程版本

在“CRM 设置 → 销售流程版本”调整开放阶段的名称、顺序、默认概率和进入条件，填写原因后发布新版本。当前支持预计金额和预计成交日期两种进入条件。旧版本完整保留，页面可读版本内容及发布记录。

发布基于打开编辑时的配置修订。版本定义、发布记录、当前版本、原收据和审计同事务提交。发布应答未知时沿原操作编号查询。新建商机采用当前版本，在途商机继续使用原版本。迁移见 [009-pipeline-publications.sql](migrations/009-pipeline-publications.sql)。

## 客户商机

从本人负责的客户详情进入“商机”，可直接建档、修改预计成交日期和获权销售字段、查看并调整阶段。建档与推进核验该版本的阶段条件，跨阶段跳转或回退另需权限和原因。新阶段默认采用该阶段的概率，手动覆盖需权限和原因。预计金额使用最多两位小数的十进制字符串并附币种，未填与零额分别保存。

列表和详情按租户、当前客户及商机负责人核权。金额、概率与覆盖原因按字段授权返回。当前状态、阶段轨迹、原操作及审计同事务保存。已发布流程不会改变在途状态。迁移见 [010-opportunities.sql](migrations/010-opportunities.sql)。

关闭商机时选赢单或失单。赢单填写成交金额、币种和文字依据，零额须说明原因。失单填写原因，可补竞争对手或备注。保存后冻结关闭时的预计值、阶段、负责人、结果及记录时间。日期按租户本地日期核对，新建记录另外保存建档时的本地日期。0.1.9 的历史记录在关闭时用当前租户时区换算原建档时间。

持重开权限的成员可引用当前关闭结果重开，选择当前流程的开放阶段并说明纠正误关闭或恢复原购买计划。重开保留历史快照及预计值，默认采用目标阶段概率。关闭快照的金额继续按字段授权返回。迁移见 [011-opportunity-close-results.sql](migrations/011-opportunity-close-results.sql)。

持有 `crm:opportunity:migrate` 的成员可逐笔迁移仍开放的旧版本商机。先选择当前发布版本的目标阶段，查看原阶段、进入条件缺项和获权概率变化。预览单独保存一份指纹，调整目标或刷新预览会替换它。提交按预览锁定的原版本、阶段及修订核对，在持有当前流程配置锁时再验证目标版本与条件。同一事务消耗该预览、写入新的阶段进入时间、阶段历史和原收据。失败保留原商机，同键可核对原结果。迁移后采用目标阶段默认概率，原预计金额与历史不改写。新增列见 [012-opportunity-migration-preview.sql](migrations/012-opportunity-migration-preview.sql)。

商机可关联企业客户下的联系人或个人客户本人，登记参与角色及选中的关系联系点。读取仍同时核商机、客户、联系人和联系点权限。结束联系人关系或停用联系点后，后台保留关联并停止显示对应联系值。更新沿商机修订和原操作执行，关闭后的参与信息只读。联系点关联用于定位关系，实际联系仍须按渠道和用途查询当前联系依据。数据表见 [013-opportunity-stakeholders.sql](migrations/013-opportunity-stakeholders.sql)。

“商机”菜单提供本人开放商机列表和按版本分组的阶段看板。看板只展示本人负责的有效客户及获权销售字段，按版本和商机编号分页。历史版本有开放商机时可切换。卡片拖动带入目标阶段和原修订，原商机工作页确认后调用同一阶段命令及原操作核对。也可打开任意卡片，通过“调整阶段”操作。看板查询索引见 [014-opportunity-board-index.sql](migrations/014-opportunity-board-index.sql)。

商机可创建和处理本人待办。关单表单展示当前未完待办，并逐项选择保留、完成或取消。完成和取消需要说明，处置目标按原任务修订复核。关闭、任务更新、处置结果、附件依据和原收据同事务。保留项仍为未完状态，重开不更改历史任务。已关闭商机仍可新建及处理待办。见 [016-opportunity-tasks.sql](migrations/016-opportunity-tasks.sql)。

## 手工活动

客户和商机详情进入“活动记录”，登记电话、会议或沟通，查看历史并按当前修订修正摘要或撤销。参与者只表达发生事实。首次登记时间由服务端产生，摘要修正与撤销保留原发生时间、原版本及原因；关闭后的商机可以继续跟进，销售结果保持原快照。归档客户下的活动只读，历史查询须明确包含归档范围。

[同源合同与 HTTP](src/manual-activity-http.ts) → [活动服务](src/manual-activity-service.ts) → [MySQL 适配](src/manual-activity-mysql.ts)由独立宿主装配，[后台页面](admin/manual-activities.tsx)消费同一合同。活动按一个主关联核当前客户和商机负责人，不从历史记录人取得访问权，也不因客户基础资料共享而开放活动。

登记、修正或撤销前持久保存原操作编号，应答未知时从同一对象入口核对。确认的收据和当前活动分别读取。活动、版本、原收据与审计同事务提交，释放或提交前重新检查当前主体。数据版本 `0.1.16` 增量见 [017-manual-activities.sql](migrations/017-manual-activities.sql)。

## 客户待办

客户详情的“待办”入口提供下一步行动、截止时间、完成与取消，以及修改和改期。处理人由服务端设为当前有效成员；创建需要独立的创建与处理权限，修改和改期需要更新权限。列表按截止时间和编号稳定分页，页面依据服务端读取时点显示逾期。每个客户最多保留 100 个未完待办。

[同源合同与 HTTP](src/customer-task-http.ts) → [待办服务](src/customer-task-service.ts) → [MySQL 适配](src/customer-task-mysql.ts)由独立宿主装配，[后台页面](admin/customer-tasks.tsx)消费同一合同。访问仍核当前客户主关联、成员和对象权限，基础资料共享不开放待办。客户归档后禁止写入，历史读取须显式选择归档范围。

修改保留当时的标题、截止时间、处理结果、记录人和原因。业务、版本、原操作收据与审计同事务提交；应答未知时只核原操作。安排客户或商机的存量跟进不占用新业务准入。数据版本 `0.1.17` 增量见 [018-customer-tasks.sql](migrations/018-customer-tasks.sql)。

## 持久站内提醒

客户和商机待办按 CRM 配置时区输入截止时间与可选提醒时间，省略提醒时间时使用截止时间。独立 CRM 宿主可显式启用提醒执行器。候选任务在生成事务内核对当前接收人、客户或商机、成员资格、部署准入和原绑定。排期修订与接收人共同决定唯一生成键。改期失效旧排期，完成和取消停止生成，已生成的当前排期提醒保留为已处理。

提醒列表仅展示当前获权的本人待办，已读按原编号持久记录。宿主未启用执行器时，列表显示生成状态。实现见[提醒事务](src/task-reminder-mysql.ts)、[同源路由](src/task-reminder-http.ts)和[提醒页面](admin/task-reminders.tsx)。数据版本 `0.1.18` 增量见 [019-task-reminders.sql](migrations/019-task-reminders.sql)，保留前 18 条迁移。

## 客户与待办交接

客户详情的“客户与跟进交接”先列出该客户、全部商机和未完待办。逐项选择交接后的负责人及待办保留、转交、实际完成或取消，填写原因后取得预览。提交重新核定对象修订、关系与联系点、接收人的当前成员资格和必要权限，原子消耗预览。客户、商机、待办、限定关系投影、原收据和审计同事务提交，失败全部回滚。已发生的活动保留原作者和发生时间，按当前主关联授权读取。

客户和商机转交分别需要显式 `crm:customer:transfer`、`crm:opportunity:transfer`。管理非本人对象还需公共 `dataScope=all`、显式 `crm:customer:read-tenant` 和 `crm:opportunity:transfer-tenant`，基础资料读取或共享不能代替交接资格。接收人候选只返回获权范围内的最小成员信息，提交再次核资格。

保留原商机负责人时，仅授该商机使用的客户名称、已选业务联系人及指定联系点。投影绑定当前客户和商机负责人、成员分配修订及关系修订；修订或资格变化后停止释放旧联系值。普通客户、联系人和联系点入口不因此扩大范围，保留商机也不能用于新建他人客户商机。关闭商机可交接管理归属，关闭快照与历史成交依据保持。待办保留必须在交接后仍可合法办理，否则需转交、完成或取消。原服务跟进待办须通过其获权来源处理，不自动转交跨 Core 服务权限。

[同源交接路由](src/customer-handoff-http.ts) → [交接服务](src/customer-handoff-service.ts) → [事务与原收据](src/customer-handoff-mysql.ts)，由[后台交接页](admin/customer-handoff.tsx)消费。派发前只保存原操作编号，未知结果沿本人原收据核对，成功后失去客户读权也不换键重做。数据版本候选 `0.1.19` 增量见 [020-customer-handoffs.sql](migrations/020-customer-handoffs.sql)。保留前 19 条 SQL 字节；升级须先核原账并按正式部署流程前进，不能用旧应用直接读取新结构或重写迁移账回退。

当前已通过 Core/API/Admin 类型检查及独占演示 MySQL 的连接内临时表冒烟，覆盖原子回滚、接收人撤权、原键恢复、限定联系投影、关闭快照、提醒接收和成员修订失效。测试身份与审计为参加者，尚未完成新版本标准安装、真实 Auth 宿主联验及浏览器验收。

## 客户综合时间线

本人客户详情可按记录类型与日期查看活动和待办的变更、商机阶段、关闭及重开。已接入来源权威的宿主还可展示当前获权的服务协作记录。时间线沿当前客户、商机、待办接收人及原服务范围读取，仅返回获权摘要，金额、概率与文件沿各自详情授权。分页按原观察时间和稳定游标读取，下一页只基于可见记录生成。

[同源 HTTP 合同](src/customer-history-http.ts) → [只读服务](src/customer-history-service.ts) → [MySQL 原事实查询](src/customer-history-mysql.ts)，由[独立宿主适配](src/platform-host.ts)提供当前授权，[后台入口](admin/customer-history.tsx)消费同一合同。查询使用既有数据版本 `0.1.17` 的表。

## 客户附件

独立 API 宿主通过[附件路由](src/attachment-http.ts)提供客户附件清单、上传会话、原操作查验、冻结完成、受控下载和解除关联。上传支持 PDF、JPEG、PNG 和纯文本，每个文件限 10 MiB。调用方先创建上传会话，用签发的 PUT 写入原暂存对象，再提交原会话完成上传。失应答按原操作或会话编号核对。

[附件运行时](src/attachment-runtime.ts)复用公共文件生命周期。文件激活、CRM 关联和审计同事务提交。下载通过始终需要当前对象授权的接口返回完整文件，单个 API 实例同时处理至多四个下载。读取在事务外完成，核对长度与冻结摘要后再次检查当前对象权限、文件、绑定和存储配置。解绑保存原操作和冻结记录。

[附件迁移](migrations/007-attachments.sql)对应数据版本 `0.1.6`。客户、商机与手工活动的附件 API 已装配到独立 CRM 宿主。线索场景须等待线索对象权威。普通客户/商机附件的上传和关联管理页面及清理调度待接入。

### 手工活动附件

手工活动的附件沿活动所属客户或商机授权。撤销或归档后只允许获权读取。上传走原公共会话，文件冻结、关联和审计同事务提交。客户端按原操作键核对未知结果。解绑将文件移出当前清单，已获权人员可从活动附件历史读取原冻结文件。详见[附件页面](admin/activity-attachments.tsx)与[附件授权](src/platform-host.ts)。

### 商机成交附件

商机附件要求当前客户与商机负责人范围，以及独立的附件权限。通过当前商机的附件 API 上传并冻结文件后，赢单表单可从普通附件中选择至多 10 个文件。关闭事务核对同对象的活跃绑定和文件冻结摘要，将引用和关闭快照同事务提交。原文字依据仍可独立保存。

普通解绑移除普通清单和下载路径。原关闭结果保留该文件引用和摘要，重开及随后关单保留各次依据。历史入口重新核商机、文件和当前权限，从后台下载时，借公共 JSON 请求信封交付原字节。API 也提供完整二进制响应。两条历史入口复用同一校验和审计。迁移见 [015-opportunity-close-files.sql](migrations/015-opportunity-close-files.sql)。

## 原服务完成与跟进

[collaboration](src/collaboration.ts) 的 `createCrmServiceCollaboration` 接收来源Core正式清单、完成事件、当前对象投影和 `confirm` 原事实参加者；标准公共服务只持有引用。Rental场景使用其正式 `createRentalServiceCompletion`，完成终点是原 `order.settle` 成功收据。客户由用户明确选择，缺失或多关联保存待人工状态，绝不按名称或联系方式建客户。

活动与跟进分别调用 [CrmTimelineService](src/timeline-service.ts)，在各自原事务内写业务、收据、审计及必要后继事件。`activity.recordService` 只接受原协作上下文中已确认的来源事实；`task.createFollowUp` 保留同一客户、Activity、映射版本和原动作键，接收者限当前本人且仍有CRM成员、客户主关联和 `crm:task:process` 权限。跟进标题及1～30个24小时间隔由发布规则明确固定，截止时间从原Activity登记时间计算，重开不顺延。

宿主先构造同一个CRM实例，用闭包将 `timelineParticipants` 接回该实例，再建立同一个公共自动化与协作runtime；`handoff()` 必须指向该自动化实例。所有闭包须在接收请求前完成，缺参加者拒绝。`ruleDefinitions` 只返回待确认规则，不自动保存、授权、发布或运行。发布继续由当前本人沿原自动化API办理。

公开自动化动作采用小写稳定码 `activity.record-service`、`task.create-follow-up`，静态目录、规则和参加者沿同一映射；领域服务及其原收据动作名保持 `activity.recordService`、`task.createFollowUp`。普通服务调用不能通过提供动作码取得协作授权。

当前双方成员、对象及字段权限在列表、详情、动作和原结果读取中重核；有CRM读权不等于有Rental源订单读权。Core关闭新业务后允许的原收据仍沿当前成员及对象读权，不能从unknown再建服务记录。原动作键通过固定摘要映射满足CRM标识长度，准备、执行、恢复使用同一映射；每个协作只允许一个Activity及一个后续Task。页面从客户详情进入“服务记录与跟进”，只读核对两步原收据；失败或未知的步骤在公共协作页接续。

显式服务身份通过同一 `composeCrmPlatformHost().serviceReads` 及来源Core的 `services.confirm` 接入 `createCrmServiceCollaboration({ serviceReads })`，返回 `services`；缺任一参加者保持未装配。只登记 `crm / service.recorded / v1`，对象范围必须显式选客户，字段仅 `collaborationId/activityId/customerRevision`。管理者和负责人均须当前CRM成员、客户主关联及原活动/待办读权；投影再次核原Activity、原事件摘要和Rental来源事实，撤销源侧读权也会拒绝。服务读口使用 `CrmServiceRecordedReadSchema`，不调用人类会话或自动化执行入口；`crm.service-recorded@1` 连接器只出站，不接受外部创建Customer、Activity或Task。

独占合成MySQL已验证普通41字符成员创建本人客户、原Rental结算至Activity/Task、部分成功及提交后失应答按原键恢复，结果仍各一条；31条映射与30版历史的API分页已完整读取。最终纠错/分页等页面尚未复验，不能用上述API或构建结果代替页面验收。服务身份/Webhook参加者的验证范围随宿主固定来源说明，公共协议与外部接收结果由其原运行器核定。

当前最小来源投影仅含完成事实与引用，无客户电话、邮箱、金额或任意URL。源Core撤权、删除或依据不可读时，时间线和通知消费者也不得再释放存储的源引用；本候选没有外发、联系客户或自动执行跟进内容。

HTTP 路由为 `GET /api/cores/crm/settings`、`POST /api/cores/crm/settings`、`GET /api/cores/crm/operations/:operationId`，全部仅面向 `operator`。首次绑定仍走公共绑定接口。配置页的 `purpose: configuration` 只控制页面准入；配置 HTTP 使用 `business`，原收据使用 `original_receipt`。

配置更新先核原权限，再锁配置行；业务修改、收据和审计同事务。请求包含原 `expectedRevision` 与 `operationId`，同键同内容读取原结果，不同内容拒绝。返回读取结果和提交写入前都重新核权限。原收据须当前管理权且属于本人，停用后的核对不重新开放普通业务。

日常配置在请求派发前将最小原操作编号存入按租户、成员、Core 和操作意图隔离的浏览器存储；不保存表单或凭据。Web Locks 防止同浏览器多个标签页换键提交同一未决意图。存储不可用或结果未知时暂停新提交，刷新或重新进入后先核原结果；收据暂不可用不表示未提交。首次绑定复用公共 `useCoreBinding` 的会话内原操作引用及绑定唯一性。

业务就绪实际读取配置、有效默认来源与被引用流程版本。缺失、损坏或读取失败保持不可用，物理结构和迁移账仍由宿主另行核定。移除检查保留配置、流程和原收据依赖，不因停用删除历史。

## 安装兼容

`0.1.18` 修正尚未安装的第 10～18 项候选迁移标识，改用 `crm.w0010` 起的固定宽度序号，使原 Prisma 安装器按声明顺序执行。第 1～9 项身份及全部 SQL 原字节、摘要保持。数据版本仍为 `0.1.17`。旧 `0.1.9`～`0.1.17` 开发候选未通过完整安装预检，不作为升级基线；若手动应用过旧标识，须先核原账，不能覆盖账或直接重放。

## 验证与发行

源码工作区可使用已有依赖执行，不启动服务、生成 Client 或连接业务库：

```sh
node packages/crm-core/test/settings.test.cjs --deps /absolute/path/to/existing/node_modules
node scripts/check-selected-prisma-types.cjs --deps /absolute/path/to/existing/node_modules --mode platform --config packages/crm-core/admin/tsconfig.json
```

第一条复用仓库现有内存构建器，按正式包配置编译公共依赖及 CRM，并通过真实领域/SQL/公共绑定运行时验证提交、回滚、幂等、修订、隔离、就绪及接口一致性。SQL 运输和授权租约是测试 fixture，不代替真实 MySQL 或完整 Auth 验收。全部测试产物留在内存，临时目录必须保持不存在。第二条依赖公共后台源码 SDK 的开发配置；发行的后台入口只包含 `admin/index.tsx`，由消费者自己的宿主构建配置处理。

构建后使用 `node dist/metadata.js manifest <仓库HTTPS地址> <固定提交>` 或 `openapi` 生成元数据；使用 `package <仓库HTTPS地址> <固定提交> <底座来源JSON> <新包.tgz> --source-repo <CRM Git根目录> --platform-repo <底座Git根目录>` 生成标准归档。两个仓库使用绝对路径，准备后的CRM源码须与固定Git原字节一致；公共接入手册只从指定底座提交读取，不要求独立CRM仓库持有底座历史。命令不覆盖已有归档。迁移摘要随原字节核验，归档只收清单声明文件，不包含根 `docs/`、测试依赖、环境或用户数据。

真实数据库迁移、独立宿主启动、浏览器操作、标准包安装/升级/恢复与多 Core 并存验收仍须取得各自证据；静态包检查或离线通过不表示这些步骤已完成。
