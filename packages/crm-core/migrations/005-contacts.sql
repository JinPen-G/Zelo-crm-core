-- 企业联系人按客户关系保存，Person 引用仅供 CRM 原事务使用。
CREATE TABLE `crm_contact_relations` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `customer_id` VARCHAR(36) NOT NULL,
  `id` VARCHAR(36) NOT NULL,
  `person_id` VARCHAR(36) NOT NULL,
  `active` BOOLEAN NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `customer_id`, `id`),
  INDEX `crm_contact_customer_status` (`tenant_id`, `customer_id`, `active`, `id`),
  INDEX `crm_contact_customer_person` (`tenant_id`, `customer_id`, `person_id`, `active`),
  INDEX `crm_contact_person` (`tenant_id`, `person_id`),
  CONSTRAINT `crm_contact_customer_fk` FOREIGN KEY (`tenant_id`, `customer_id`) REFERENCES `crm_customers` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_contact_person_fk` FOREIGN KEY (`tenant_id`, `person_id`) REFERENCES `crm_parties` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_contact_revision_valid` CHECK (`revision` BETWEEN 1 AND 9007199254740991)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_contact_operations` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `operation_id` VARCHAR(36) NOT NULL,
  `customer_id` VARCHAR(36) NOT NULL,
  `contact_id` VARCHAR(36) NOT NULL,
  `actor_id` VARCHAR(200) NOT NULL,
  `fingerprint` CHAR(64) NOT NULL,
  `result` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `operation_id`),
  INDEX `crm_contact_operation_relation` (`tenant_id`, `customer_id`, `contact_id`),
  CONSTRAINT `crm_contact_operation_relation_fk` FOREIGN KEY (`tenant_id`, `customer_id`, `contact_id`) REFERENCES `crm_contact_relations` (`tenant_id`, `customer_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
