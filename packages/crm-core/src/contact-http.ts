/** 联系人路由同源登记。列表与写入路径显式区分，原收据只走只读用途。 */
import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import { CreateCrmContactSchema, CrmContactPageSchema, CrmContactQuerySchema, CrmContactReceiptLookupSchema,
  CrmContactReceiptSchema, UpdateCrmContactSchema } from "./contact-contracts";

const customer = z.object({ customerId: CrmIdSchema }).strict();
export const CRM_CONTACT_HTTP = {
  contactList: { method: "POST", path: "customers/:customerId/contacts/query", resource: "contact", permission: "read",
    purpose: "business", startsNewBusiness: false, params: customer, body: CrmContactQuerySchema,
    summary: "读取当前企业客户的联系人关系", response: CrmContactPageSchema },
  contactCreate: { method: "POST", path: "customers/:customerId/contacts", resource: "contact", permission: "create",
    purpose: "business", startsNewBusiness: true, params: customer, body: CreateCrmContactSchema,
    summary: "建立企业联系人关系", response: CrmContactReceiptSchema },
  contactUpdate: { method: "POST", path: "customers/:customerId/contacts/:contactId/update", resource: "contact", permission: "update",
    purpose: "business", startsNewBusiness: false, params: customer.extend({ contactId: CrmIdSchema }), body: UpdateCrmContactSchema,
    summary: "按原修订修改或结束联系人关系", response: CrmContactReceiptSchema },
  contactReceipt: { method: "GET", path: "contact-operations/:operationId", resource: "contact", permission: "read",
    purpose: "original_receipt", startsNewBusiness: false, params: z.object({ operationId: CrmIdSchema }).strict(),
    summary: "核对本人联系人原操作", response: CrmContactReceiptLookupSchema }
} as const;
