-- Sales activities own a single polymorphic parent, resolved by CRM under its transaction.
CREATE TABLE `crm_manual_activities` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `id` VARCHAR(36) NOT NULL,
  `object_type` VARCHAR(20) NOT NULL,
  `object_id` VARCHAR(36) NOT NULL,
  `occurred_at` DATETIME(3) NOT NULL,
  `revoked` BOOLEAN NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `id`),
  INDEX `crm_manual_activity_scope` (`tenant_id`, `object_type`, `object_id`, `occurred_at`, `id`),
  CONSTRAINT `crm_manual_activity_scope_fk` FOREIGN KEY (`tenant_id`) REFERENCES `crm_settings` (`tenant_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_manual_activity_versions` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `activity_id` VARCHAR(36) NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `activity_id`, `revision`),
  CONSTRAINT `crm_manual_activity_version_fk` FOREIGN KEY (`tenant_id`, `activity_id`) REFERENCES `crm_manual_activities` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_manual_activity_operations` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `operation_id` VARCHAR(36) NOT NULL,
  `activity_id` VARCHAR(36) NOT NULL,
  `actor_id` VARCHAR(200) NOT NULL,
  `fingerprint` CHAR(64) NOT NULL,
  `result` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `operation_id`),
  INDEX `crm_manual_activity_op_target` (`tenant_id`, `activity_id`),
  CONSTRAINT `crm_manual_activity_op_fk` FOREIGN KEY (`tenant_id`, `activity_id`) REFERENCES `crm_manual_activities` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
