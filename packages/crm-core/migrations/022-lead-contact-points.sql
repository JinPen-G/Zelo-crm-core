-- Leads own their contact evidence before conversion; reusing a destination does not grant consent.
CREATE TABLE `crm_lead_contact_points` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `id` VARCHAR(36) NOT NULL,
  `lead_id` VARCHAR(36) NOT NULL,
  `kind` VARCHAR(20) NOT NULL,
  `normalized` VARCHAR(254) NOT NULL,
  `destination_key` CHAR(64) NOT NULL,
  `active` BOOLEAN NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `id`),
  UNIQUE INDEX `crm_lead_point_identity` (`tenant_id`, `lead_id`, `kind`, `normalized`),
  INDEX `crm_lead_point_list` (`tenant_id`, `lead_id`, `active`, `id`),
  INDEX `crm_lead_point_destination` (`tenant_id`, `destination_key`, `id`),
  CONSTRAINT `crm_lead_point_lead_fk` FOREIGN KEY (`tenant_id`, `lead_id`) REFERENCES `crm_leads` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_lead_point_revision_valid` CHECK (`revision` BETWEEN 1 AND 9007199254740991)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_lead_contact_preference_events` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `point_id` VARCHAR(36) NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `channel` VARCHAR(20) NOT NULL,
  `purpose` VARCHAR(32) NOT NULL,
  `decision` VARCHAR(20) NOT NULL,
  `evidence_scope` VARCHAR(20) NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `point_id`, `revision`),
  INDEX `crm_lead_preference_find` (`tenant_id`, `point_id`, `channel`, `purpose`, `decision`, `evidence_scope`),
  CONSTRAINT `crm_lead_preference_point_fk` FOREIGN KEY (`tenant_id`, `point_id`) REFERENCES `crm_lead_contact_points` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_lead_contact_point_operations` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `operation_id` VARCHAR(36) NOT NULL,
  `lead_id` VARCHAR(36) NOT NULL,
  `point_id` VARCHAR(36) NOT NULL,
  `actor_id` VARCHAR(200) NOT NULL,
  `fingerprint` CHAR(64) NOT NULL,
  `result` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `operation_id`),
  INDEX `crm_lead_point_operation_actor` (`tenant_id`, `actor_id`, `operation_id`),
  CONSTRAINT `crm_lead_point_operation_point_fk` FOREIGN KEY (`tenant_id`, `point_id`) REFERENCES `crm_lead_contact_points` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_lead_point_operation_lead_fk` FOREIGN KEY (`tenant_id`, `lead_id`) REFERENCES `crm_leads` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
