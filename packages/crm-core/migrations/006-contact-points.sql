-- 联系方式按客户关系保存。偏好历史只追加，原收据不包含地址和依据正文。
CREATE TABLE `crm_contact_points` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `id` VARCHAR(36) NOT NULL,
  `customer_id` VARCHAR(36) NOT NULL,
  `contact_id` VARCHAR(36) NULL,
  `relation_key` VARCHAR(44) NOT NULL,
  `kind` VARCHAR(20) NOT NULL,
  `normalized` VARCHAR(254) NOT NULL,
  `destination_key` CHAR(64) NOT NULL,
  `active` BOOLEAN NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `id`),
  UNIQUE INDEX `crm_contact_point_per_relation` (`tenant_id`, `customer_id`, `relation_key`, `kind`, `normalized`),
  INDEX `crm_contact_point_list` (`tenant_id`, `customer_id`, `relation_key`, `active`, `id`),
  INDEX `crm_contact_point_relation` (`tenant_id`, `customer_id`, `contact_id`),
  INDEX `crm_contact_point_destination` (`tenant_id`, `destination_key`, `id`),
  CONSTRAINT `crm_contact_point_customer_fk` FOREIGN KEY (`tenant_id`, `customer_id`) REFERENCES `crm_customers` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_contact_point_relation_fk` FOREIGN KEY (`tenant_id`, `customer_id`, `contact_id`) REFERENCES `crm_contact_relations` (`tenant_id`, `customer_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_contact_point_revision_valid` CHECK (`revision` BETWEEN 1 AND 9007199254740991)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_contact_preference_events` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `point_id` VARCHAR(36) NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `channel` VARCHAR(20) NOT NULL,
  `purpose` VARCHAR(32) NOT NULL,
  `decision` VARCHAR(20) NOT NULL,
  `evidence_scope` VARCHAR(20) NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `point_id`, `revision`),
  INDEX `crm_contact_preference_find` (`tenant_id`, `point_id`, `channel`, `purpose`, `decision`, `evidence_scope`),
  CONSTRAINT `crm_contact_preference_point_fk` FOREIGN KEY (`tenant_id`, `point_id`) REFERENCES `crm_contact_points` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_contact_point_operations` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `operation_id` VARCHAR(36) NOT NULL,
  `point_id` VARCHAR(36) NOT NULL,
  `actor_id` VARCHAR(200) NOT NULL,
  `fingerprint` CHAR(64) NOT NULL,
  `result` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `operation_id`),
  INDEX `crm_contact_point_operation_target` (`tenant_id`, `point_id`),
  CONSTRAINT `crm_contact_point_operation_fk` FOREIGN KEY (`tenant_id`, `point_id`) REFERENCES `crm_contact_points` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
