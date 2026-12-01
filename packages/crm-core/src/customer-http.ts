/** 客户HTTP合同与政策同源。列表查询通过POST读取以保持严格数值schema；不创建业务。 */
import { z } from "zod";
import { CrmIdSchema } from "./contracts";
import { CreateCrmCustomerSchema, CrmCustomerOptionsSchema, CrmCustomerPageSchema, CrmCustomerQuerySchema, CrmCustomerReceiptLookupSchema,
  CrmCustomerReceiptSchema, CrmCustomerSchema, UpdateCrmCustomerSchema } from "./customer-contracts";
export const CRM_CUSTOMER_HTTP = {
  customerOptions: { method: "GET", path: "customer-options", resource: "customer", permission: "read", purpose: "business", startsNewBusiness: false,
    summary: "读取客户录入可选来源", response: CrmCustomerOptionsSchema },
  customerList: { method: "POST", path: "customers/query", resource: "customer", permission: "read", purpose: "business", startsNewBusiness: false,
    summary: "读取本人负责的客户列表与总数", body: CrmCustomerQuerySchema, response: CrmCustomerPageSchema },
  customerRead: { method: "GET", path: "customers/:customerId", resource: "customer", permission: "read", purpose: "business", startsNewBusiness: false,
    summary: "读取获权客户", params: z.object({ customerId: CrmIdSchema }).strict(), response: CrmCustomerSchema },
  customerCreate: { method: "POST", path: "customers", resource: "customer", permission: "create", purpose: "business", startsNewBusiness: true,
    summary: "创建本人负责的企业或个人客户", body: CreateCrmCustomerSchema, response: CrmCustomerReceiptSchema },
  customerUpdate: { method: "POST", path: "customers/:customerId/update", resource: "customer", permission: "update", purpose: "business", startsNewBusiness: false,
    summary: "按原修订修改客户关系资料", params: z.object({ customerId: CrmIdSchema }).strict(), body: UpdateCrmCustomerSchema, response: CrmCustomerReceiptSchema },
  customerReceipt: { method: "GET", path: "customer-operations/:operationId", resource: "customer", permission: "read", purpose: "original_receipt", startsNewBusiness: false,
    summary: "核对本人客户操作的原结果标识", params: z.object({ operationId: CrmIdSchema }).strict(), response: CrmCustomerReceiptLookupSchema }
} as const;
