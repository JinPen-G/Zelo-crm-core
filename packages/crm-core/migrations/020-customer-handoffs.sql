-- A handoff grants only the selected opportunity's relationship projection; it never shares a whole customer.
CREATE TABLE `crm_opportunity_customer_access` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `opportunity_id` VARCHAR(36) NOT NULL,
  `customer_id` VARCHAR(36) NOT NULL,
  `customer_owner_id` VARCHAR(200) NOT NULL,
  `opportunity_owner_id` VARCHAR(200) NOT NULL,
  `assignment_revision` BIGINT UNSIGNED NOT NULL,
  `operation_id` VARCHAR(36) NOT NULL,
  `granted_at` DATETIME(3) NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `opportunity_id`),
  INDEX `crm_opportunity_customer_access_owner` (`tenant_id`, `customer_id`, `opportunity_owner_id`),
  CONSTRAINT `crm_opportunity_customer_access_opportunity_fk` FOREIGN KEY (`tenant_id`, `opportunity_id`) REFERENCES `crm_opportunities` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_customer_handoff_previews` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `customer_id` VARCHAR(36) NOT NULL,
  `actor_id` VARCHAR(200) NOT NULL,
  `fingerprint` CHAR(64) NOT NULL,
  PRIMARY KEY (`tenant_id`, `customer_id`, `actor_id`),
  CONSTRAINT `crm_customer_handoff_preview_customer_fk` FOREIGN KEY (`tenant_id`, `customer_id`) REFERENCES `crm_customers` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_customer_handoff_operations` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `operation_id` VARCHAR(36) NOT NULL,
  `customer_id` VARCHAR(36) NOT NULL,
  `actor_id` VARCHAR(200) NOT NULL,
  `fingerprint` CHAR(64) NOT NULL,
  `result` JSON NOT NULL,
  `changes` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `operation_id`),
  INDEX `crm_customer_handoff_history` (`tenant_id`, `customer_id`, `operation_id`),
  CONSTRAINT `crm_customer_handoff_operation_customer_fk` FOREIGN KEY (`tenant_id`, `customer_id`) REFERENCES `crm_customers` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
