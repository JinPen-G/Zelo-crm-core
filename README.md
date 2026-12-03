# Zelo CRM Core

独立 CRM 源码与显式选择的 API/Web 宿主。业务入口见 [CRM Core](packages/crm-core/README.md)，宿主见 [API](apps/crm-api/README.md) 与 [后台](apps/crm-admin/README.md)。

## 来源与当前边界

初始来源为 Zelo 固定提交 `05a7e054ee8d65e85aed7f2e6b493abe5fe70fc5`，仅保留 `packages/crm-core`、`apps/crm-api`、`apps/crm-admin`、许可和必要根编译配置。43 个原文件按“排序路径＋NUL＋原字节”汇总 SHA-256：`c3369cb073a0db3ae229538c8065201f1dbab5c9ac038396bc4ceca3cb88fcb0`。原文件逐字节一致；旧仓未修改。

[source-dependencies.lock.json](source-dependencies.lock.json) 是该固定版本 CRM 与公共 SDK 的依赖闭包投影；保留原版本、resolved、integrity，并明确记录原锁缺失的29项嵌套/可选依赖。它不是可执行安装锁，不把底座workspace链接当作本仓已有包。公共 SDK 必须从固定 Zelo 来源经正式准备入口取得；在准备完成前不运行根 npm install/ci，不从同名外部包猜测依赖。

[正式准备入口](scripts/prepare-workspace.cjs)从固定Zelo与本仓Git提交生成可安装的开发源码归档及原锁闭包。默认只选CRM；显式追加Rental固定仓库/提交时复用其原准备器生成普通双Core组合，业务不进入底座归档。准备器不安装或连库，运行入口仍须同源标准包、部署锁及当前成员授权。

```powershell
node scripts/prepare-workspace.cjs --platform-repo '<固定Zelo目录>' --platform-commit '<Zelo完整SHA>' --commit '<本仓完整SHA>' --deps '<已锁工具链node_modules>' --out '<新归档绝对路径.tgz>'
# 双Core在同一命令追加 --rental-repo '<独立Rental目录>' --rental-commit '<Rental完整SHA>'
```

解包后按 [API说明](apps/crm-api/README.md) 使用唯一宿主Client和正式迁移准备入口。输出 `crm.workspace.json` 固定所有源码、可执行npm锁和三方来源；来源投影文件不再被误当安装锁。当前源码候选未发布，准备成功也不代表数据库、HTTP或页面已通过。

初始基线仅冻结原配置切片。后继候选在此来源之上补客户持久化、Activity/Task及跨Core窄适配，当前状态见[模块说明](packages/crm-core/README.md)。0.1.18 已在固定公共底座上通过本地单 CRM 标准包冷安装、真实 Auth/MySQL 冒烟及 Web 生产构建；浏览器和完整发行验收尚未完成。旧宿主相对平台配置与测试构建器仍须通过固定公共SDK接续；没有复制底座、原测试运行器、依赖、构建产物或私有资料。包内原 settings.test.cjs 完整保留，已有断言不删减。

## 原客户WIP检查点（未完成）

保全自同一固定05a工作树的15份原作者未提交文件；复制前后逐文件SHA-256相同，旧树和索引未修改。该历史检查点当时缺客户MySQL仓储/前进迁移及Activity/Task，后继候选在本独立仓接续，当前实现见模块说明。

| 原路径 | 实际字节SHA-256 |
| --- | --- |
| `packages/crm-core/admin/index.tsx` | `845f0e593b46060d4398eff4e1039584f98b82853c44c908fdef612dbcd8a700` |
| `packages/crm-core/src/contracts.ts` | `d3e38bc2347ce912084b01483f7ebfda3f70a71ec1bb9e1ce15ed369cf03dd7c` |
| `packages/crm-core/src/http.ts` | `5a8f71aa9df50c5a3660392a12eed9178dc9d225105d304abbc5fa953adf240a` |
| `packages/crm-core/src/index.ts` | `faae4a6afcb9870f6e964e24e81a45664ef27b009e82f50d7048ab4b67851e57` |
| `packages/crm-core/src/manifest.ts` | `5fe7fc029249f40cf1b5c90dabc3a8e4d22d6ebb7f9a5e9e8b41dac393122535` |
| `packages/crm-core/src/nest.ts` | `32754cb403b486278ec999b478b757987f4d2177c3fa762eb8355a0061efd587` |
| `packages/crm-core/src/openapi.ts` | `e77ada9c7d36a1359544c2acd5ddc2f443d8f3cf03b78ac8315efebd31f2da86` |
| `packages/crm-core/src/platform-host.ts` | `efa5b0988dc9dd401bb009248ac382d315bebef464bbe70656cc355fb98fd6c0` |
| `packages/crm-core/admin/customers.tsx` | `876b81b08f63413c3b38408370d7b25dc1c5df49e86b8cabde713c682d860721` |
| `packages/crm-core/src/contract-values.ts` | `30e1b4919f22889bac71c0055f3720fd188b400cf88abee83a4f191561ed87de` |
| `packages/crm-core/src/customer-contracts.ts` | `bfe62fa1215f67603f491c44173a5e4925ddbac4a6701575282bf74d6091203a` |
| `packages/crm-core/src/customer-http.ts` | `a48dc402eb9d874df0a36a77c996322a181da680cf43615ef1e03cabb7cbad36` |
| `packages/crm-core/src/customer-platform.ts` | `5d4aca2d3612a26e7551e7a1a0dbb15e3f65541b7807abd035f2c54ba9e4bf4d` |
| `packages/crm-core/src/customer-ports.ts` | `6f61578a7b6356957cc3d28e40e7a9d276d3b93658d5e08e307653dc624b9242` |
| `packages/crm-core/src/customer-service.ts` | `339530f48411c3847d812b046184fafac99eb71e5559b6430d3f828429f3c8aa` |
