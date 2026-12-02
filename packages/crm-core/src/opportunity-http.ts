import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import {
  CreateCrmOpportunitySchema, UpdateCrmOpportunitySchema, MoveCrmOpportunitySchema, CrmOpportunityCreateOptionsSchema,
  CrmOpportunityDetailSchema, CrmOpportunityListQuerySchema, CrmOpportunityListSchema, CrmOpportunityReceiptLookupSchema,
  CrmOpportunityReceiptSchema, CrmOpportunityTimelineQuerySchema, CrmOpportunityTimelineSchema
} from "./opportunity-contracts";

const customer = z.object({ customerId: CrmIdSchema }).strict();
const opportunity = customer.extend({ opportunityId: CrmIdSchema });
const base = "customers/:customerId/opportunities";
const route = { resource: "opportunity", purpose: "business", startsNewBusiness: false } as const;
const read = { ...route, permission: "read" } as const;
const write = { ...route, permission: "update", method: "POST" } as const;
export const CRM_OPPORTUNITY_HTTP = {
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
  opportunityReceipt: { ...read, purpose: "original_receipt", method: "GET", path: `${base}/operations/:operationId`,
    params: customer.extend({ operationId: CrmIdSchema }), summary: "核对本人商机原操作", response: CrmOpportunityReceiptLookupSchema }
} as const;
