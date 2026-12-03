import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import {
  CreateCrmOpportunitySchema, UpdateCrmOpportunitySchema, MoveCrmOpportunitySchema, CrmOpportunityCreateOptionsSchema,
  CrmOpportunityDetailSchema, CrmOpportunityListQuerySchema, CrmOpportunityListSchema, CrmOpportunityReceiptLookupSchema,
  CrmOpportunityReceiptSchema, CrmOpportunityTimelineQuerySchema, CrmOpportunityTimelineSchema,
  CloseCrmOpportunitySchema, ReopenCrmOpportunitySchema, CrmOpportunityCloseHistorySchema,
  CrmOpportunityMigrationPreviewSchema, PreviewCrmOpportunityMigrationSchema, MigrateCrmOpportunitySchema,
  CrmOpportunityStakeholdersSchema, ChangeCrmOpportunityStakeholderSchema, CrmOpportunityBoardQuerySchema, CrmOpportunityBoardSchema
} from "./opportunity-contracts";

import { ChangeCrmOpportunityTaskSchema, CreateCrmOpportunityTaskSchema, CrmOpportunityPendingTasksSchema,
  CrmOpportunityTaskListQuerySchema, CrmOpportunityTaskListSchema } from "./opportunity-task-contracts";

const customer = z.object({ customerId: CrmIdSchema }).strict();
const opportunity = customer.extend({ opportunityId: CrmIdSchema });
const base = "customers/:customerId/opportunities";
const route = { resource: "opportunity", purpose: "business", startsNewBusiness: false } as const;
const read = { ...route, permission: "read" } as const;
const write = { ...route, permission: "update", method: "POST" } as const;
export const CRM_OPPORTUNITY_HTTP = {
  opportunityBoard: { ...read, method: "POST", path: "opportunity-board/query",
    body: CrmOpportunityBoardQuerySchema, response: CrmOpportunityBoardSchema, summary: "按流程版本读取本人开放商机看板" },
  opportunityOptions: { ...read, method: "GET", path: `${base}/options`, params: customer,
    summary: "读取新建商机采用的当前流程", response: CrmOpportunityCreateOptionsSchema },
  opportunityList: { ...read, method: "POST", path: `${base}/query`, params: customer,
    summary: "查询客户下的获权商机", body: CrmOpportunityListQuerySchema, response: CrmOpportunityListSchema },
  opportunityDetail: { ...read, method: "GET", path: `${base}/records/:opportunityId`, params: opportunity,
    summary: "读取获权商机和采用的流程版本", response: CrmOpportunityDetailSchema },
  opportunityTimeline: { ...read, method: "POST", path: `${base}/records/:opportunityId/stages`, params: opportunity,
    summary: "读取历次阶段变化", body: CrmOpportunityTimelineQuerySchema, response: CrmOpportunityTimelineSchema },
  opportunityCreate: { ...route, method: "POST", permission: "create", startsNewBusiness: true, path: base, params: customer,
    summary: "按当前流程从客户直接新建商机", body: CreateCrmOpportunitySchema, response: CrmOpportunityReceiptSchema },
  opportunityUpdate: { ...write, path: `${base}/records/:opportunityId/update`, params: opportunity,
    summary: "按修订编辑在途商机", body: UpdateCrmOpportunitySchema, response: CrmOpportunityReceiptSchema },
  opportunityMove: { ...write, path: `${base}/records/:opportunityId/move`, params: opportunity,
    summary: "验证条件后推进或调整商机阶段", body: MoveCrmOpportunitySchema, response: CrmOpportunityReceiptSchema },
  opportunityStakeholders: { ...read, method: "GET", path: `${base}/records/:opportunityId/stakeholders`, params: opportunity,
    summary: "读取商机采购参与人与当前获权的关联联系方式", response: CrmOpportunityStakeholdersSchema },
  opportunityStakeholderChange: { ...write, permission: "stakeholder-edit", path: `${base}/records/:opportunityId/stakeholders/change`, params: opportunity,
    summary: "按商机修订保存或移除参与关系及联系点", body: ChangeCrmOpportunityStakeholderSchema, response: CrmOpportunityReceiptSchema },
  opportunityMigrationPreview: { ...write, permission: "migrate", path: `${base}/records/:opportunityId/migration-preview`, params: opportunity,
    summary: "预览本笔商机的流程版本迁移及进入条件", body: PreviewCrmOpportunityMigrationSchema, response: CrmOpportunityMigrationPreviewSchema },
  opportunityMigrate: { ...write, permission: "migrate", path: `${base}/records/:opportunityId/migrate`, params: opportunity,
    summary: "按原预览和当前商机修订迁移流程版本", body: MigrateCrmOpportunitySchema, response: CrmOpportunityReceiptSchema },
  opportunityTasks: { ...read, resource: "task", method: "POST", path: `${base}/records/:opportunityId/tasks/query`, params: opportunity,
    summary: "读取商机主关联的待办及处置状态", body: CrmOpportunityTaskListQuerySchema, response: CrmOpportunityTaskListSchema },
  opportunityPendingTasks: { ...read, resource: "task", method: "GET", path: `${base}/records/:opportunityId/tasks/pending`, params: opportunity,
    summary: "预览关单要逐项处置的未完待办", response: CrmOpportunityPendingTasksSchema },
  opportunityTaskCreate: { ...write, resource: "task", permission: "create", startsNewBusiness: true,
    path: `${base}/records/:opportunityId/tasks`, params: opportunity,
    summary: "在当前商机下新建本人待办", body: CreateCrmOpportunityTaskSchema, response: CrmOpportunityReceiptSchema },
  opportunityTaskChange: { ...write, resource: "task", permission: "process",
    path: `${base}/records/:opportunityId/tasks/:taskId/resolve`, params: opportunity.extend({ taskId: CrmIdSchema }),
    summary: "记录商机待办的完成或取消", body: ChangeCrmOpportunityTaskSchema, response: CrmOpportunityReceiptSchema },
  opportunityClose: { ...write, permission: "close", path: `${base}/records/:opportunityId/close`, params: opportunity,
    summary: "关闭商机并冻结赢单或失单原结果", body: CloseCrmOpportunitySchema, response: CrmOpportunityReceiptSchema },
  opportunityReopen: { ...write, permission: "reopen", path: `${base}/records/:opportunityId/reopen`, params: opportunity,
    summary: "引用原关闭结果并在当前流程重开", body: ReopenCrmOpportunitySchema, response: CrmOpportunityReceiptSchema },
  opportunityCloseHistory: { ...read, method: "POST", path: `${base}/records/:opportunityId/close-history`, params: opportunity,
    summary: "查看商机历次关闭快照", body: CrmOpportunityTimelineQuerySchema, response: CrmOpportunityCloseHistorySchema },
  opportunityReceipt: { ...read, purpose: "original_receipt", method: "GET", path: `${base}/operations/:operationId`,
    params: customer.extend({ operationId: CrmIdSchema }), summary: "核对本人商机原操作", response: CrmOpportunityReceiptLookupSchema }
} as const;
