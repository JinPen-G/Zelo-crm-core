-- Leads retain their original identity and source; assignment is separate from the sales state.
CREATE TABLE `crm_leads` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `id` VARCHAR(36) NOT NULL,
  `owner_id` VARCHAR(200) NULL,
  `state` VARCHAR(16) NOT NULL,
  `archived` BOOLEAN NOT NULL DEFAULT FALSE,
  `revision` BIGINT UNSIGNED NOT NULL,
  `name` VARCHAR(160) NOT NULL,
  `kind` VARCHAR(16) NOT NULL,
  `source_id` VARCHAR(36) NOT NULL,
  `demand` TEXT NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `id`),
  INDEX `crm_leads_owner_state` (`tenant_id`, `owner_id`, `archived`, `state`, `id`),
  INDEX `crm_leads_source` (`tenant_id`, `source_id`, `id`),
  CONSTRAINT `crm_leads_state` CHECK (`state` IN ('new', 'following', 'invalid', 'converted')),
  CONSTRAINT `crm_leads_kind` CHECK (`kind` IN ('unknown', 'organization', 'person')),
  CONSTRAINT `crm_leads_following_owner` CHECK (`state` <> 'following' OR `owner_id` IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_lead_versions` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `lead_id` VARCHAR(36) NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `lead_id`, `revision`),
  CONSTRAINT `crm_lead_version_lead_fk` FOREIGN KEY (`tenant_id`, `lead_id`) REFERENCES `crm_leads` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_lead_operations` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `operation_id` VARCHAR(36) NOT NULL,
  `lead_id` VARCHAR(36) NOT NULL,
  `actor_id` VARCHAR(200) NOT NULL,
  `fingerprint` CHAR(64) NOT NULL,
  `result` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `operation_id`),
  INDEX `crm_lead_operation_actor` (`tenant_id`, `actor_id`, `operation_id`),
  CONSTRAINT `crm_lead_operation_lead_fk` FOREIGN KEY (`tenant_id`, `lead_id`) REFERENCES `crm_leads` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
