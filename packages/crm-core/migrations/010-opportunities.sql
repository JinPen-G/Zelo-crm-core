-- 商机固定引用客户和销售流程版本，阶段事件与原操作只追加。
CREATE TABLE `crm_opportunities` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `id` VARCHAR(36) NOT NULL,
  `customer_id` VARCHAR(36) NOT NULL,
  `owner_id` VARCHAR(200) NOT NULL,
  `pipeline_version` BIGINT UNSIGNED NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `id`),
  INDEX `crm_opportunity_customer` (`tenant_id`, `customer_id`, `owner_id`, `id`),
  INDEX `crm_opportunity_pipeline` (`tenant_id`, `pipeline_version`),
  CONSTRAINT `crm_opportunity_customer_fk` FOREIGN KEY (`tenant_id`, `customer_id`) REFERENCES `crm_customers` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_opportunity_pipeline_fk` FOREIGN KEY (`tenant_id`, `pipeline_version`) REFERENCES `crm_pipeline_versions` (`tenant_id`, `version`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_opportunity_revision_valid` CHECK (`revision` BETWEEN 1 AND 9007199254740991)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_opportunity_stage_events` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `opportunity_id` VARCHAR(36) NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `opportunity_id`, `revision`),
  CONSTRAINT `crm_opportunity_event_fk` FOREIGN KEY (`tenant_id`, `opportunity_id`) REFERENCES `crm_opportunities` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_opportunity_operations` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `operation_id` VARCHAR(36) NOT NULL,
  `opportunity_id` VARCHAR(36) NOT NULL,
  `actor_id` VARCHAR(200) NOT NULL,
  `fingerprint` CHAR(64) NOT NULL,
  `result` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `operation_id`),
  INDEX `crm_opportunity_operation_target` (`tenant_id`, `opportunity_id`),
  CONSTRAINT `crm_opportunity_operation_fk` FOREIGN KEY (`tenant_id`, `opportunity_id`) REFERENCES `crm_opportunities` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
