-- 客户资料的显式成员授权。负责人或成员分配修订变化后，旧授权不能自动恢复。
CREATE TABLE `crm_customer_shares` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `customer_id` VARCHAR(36) NOT NULL,
  `member_id` VARCHAR(200) NOT NULL,
  `owner_id` VARCHAR(200) NOT NULL,
  `assignment_revision` BIGINT UNSIGNED NOT NULL,
  `enabled` BOOLEAN NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (`tenant_id`, `customer_id`, `member_id`),
  INDEX `crm_customer_share_for_member` (`tenant_id`, `member_id`, `enabled`, `customer_id`),
  CONSTRAINT `crm_customer_share_customer_fk` FOREIGN KEY (`tenant_id`, `customer_id`) REFERENCES `crm_customers` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_customer_share_revision_valid` CHECK (`revision` BETWEEN 1 AND 9007199254740991)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_customer_share_operations` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `operation_id` VARCHAR(36) NOT NULL,
  `customer_id` VARCHAR(36) NOT NULL,
  `member_id` VARCHAR(200) NOT NULL,
  `actor_id` VARCHAR(200) NOT NULL,
  `fingerprint` CHAR(64) NOT NULL,
  `result` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `operation_id`),
  INDEX `crm_customer_share_operation_subject` (`tenant_id`, `customer_id`, `member_id`),
  CONSTRAINT `crm_customer_share_operation_fk` FOREIGN KEY (`tenant_id`, `customer_id`, `member_id`) REFERENCES `crm_customer_shares` (`tenant_id`, `customer_id`, `member_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
