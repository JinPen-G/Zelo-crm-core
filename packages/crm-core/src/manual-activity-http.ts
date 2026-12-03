/** 手工活动 HTTP、授权元数据和 OpenAPI 使用同一登记。 */
import { CrmIdSchema } from "./contract-values";
import { CrmManualActivityScopeSchema as scope, CrmManualActivityReceiptSchema, CrmManualActivityReceiptLookupSchema,
  CrmManualActivityPageSchema, CrmManualActivityQuerySchema, CrmManualActivityHistoryQuerySchema, CrmManualActivityHistorySchema,
  CreateCrmManualActivitySchema, ChangeCrmManualActivitySchema } from "./manual-activity-contracts";
const root = "activities/manual/:objectType/:objectId";
const record = scope.extend({ activityId: CrmIdSchema });
const action = { method: "POST", resource: "activity", purpose: "business", startsNewBusiness: false } as const;
export const CRM_MANUAL_ACTIVITY_HTTP = {
  manualActivityList: { ...action, path: `${root}/query`, permission: "read", params: scope,
    summary: "按当前获权主关联读取销售活动", body: CrmManualActivityQuerySchema, response: CrmManualActivityPageSchema },
  manualActivityCreate: { ...action, path: root, permission: "create", params: scope, startsNewBusiness: true,
    summary: "登记已发生的销售活动", body: CreateCrmManualActivitySchema, response: CrmManualActivityReceiptSchema },
  manualActivityChange: { ...action, path: `${root}/records/:activityId/change`, permission: "update", params: record,
    summary: "按当前修订修正或撤销销售活动", body: ChangeCrmManualActivitySchema, response: CrmManualActivityReceiptSchema },
  manualActivityHistory: { ...action, path: `${root}/records/:activityId/history`, permission: "read", params: record,
    summary: "读取获权活动的原版本和修订", body: CrmManualActivityHistoryQuerySchema, response: CrmManualActivityHistorySchema },
  manualActivityReceipt: { ...action, path: `${root}/operations/:operationId`, method: "GET", permission: "read", purpose: "original_receipt",
    params: scope.extend({ operationId: CrmIdSchema }), summary: "核对本人活动原操作", response: CrmManualActivityReceiptLookupSchema }
} as const;
