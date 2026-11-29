# Zelo CRM Core

独立 CRM 源码与显式选择的 API/Web 宿主。业务入口见 [CRM Core](packages/crm-core/README.md)，宿主见 [API](apps/crm-api/README.md) 与 [后台](apps/crm-admin/README.md)。

## 来源与当前边界

初始来源为 Zelo 固定提交 `05a7e054ee8d65e85aed7f2e6b493abe5fe70fc5`，仅保留 `packages/crm-core`、`apps/crm-api`、`apps/crm-admin`、许可和必要根编译配置。43 个原文件按“排序路径＋NUL＋原字节”汇总 SHA-256：`c3369cb073a0db3ae229538c8065201f1dbab5c9ac038396bc4ceca3cb88fcb0`。原文件逐字节一致；旧仓未修改。

[source-dependencies.lock.json](source-dependencies.lock.json) 是该固定版本 CRM 与公共 SDK 的依赖闭包投影；保留原版本、resolved、integrity，并明确记录原锁缺失的29项嵌套/可选依赖。它不是可执行安装锁，不把底座workspace链接当作本仓已有包。公共 SDK 必须从固定 Zelo 来源经正式准备入口取得；在准备完成前不运行根 npm install/ci，不从同名外部包猜测依赖。

本基线仅冻结原配置切片，尚未在独立仓验证构建、数据库或页面。旧宿主相对平台配置与测试构建器仍指向原组合，应通过固定公共 SDK 接续；没有复制底座、原测试运行器、依赖、构建产物或私有资料。包内原 settings.test.cjs 完整保留，已有断言不删减。跨Core接入的客户持久化、Activity和Task仍待后继实现。
