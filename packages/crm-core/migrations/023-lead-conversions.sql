-- Conversion previews are consumed atomically; one original result exists per tenant and lead.
CREATE TABLE `crm_lead_conversion_previews` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `id` VARCHAR(36) NOT NULL,
  `lead_id` VARCHAR(36) NOT NULL,
  `actor_id` VARCHAR(200) NOT NULL,
  `fingerprint` CHAR(64) NOT NULL,
  `expires_at` DATETIME(3) NOT NULL,
  `consumed` BOOLEAN NOT NULL DEFAULT FALSE,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `id`),
  INDEX `crm_lead_conversion_preview_lead` (`tenant_id`, `lead_id`, `id`),
  INDEX `crm_lead_conversion_preview_expiry` (`tenant_id`, `consumed`, `expires_at`),
  CONSTRAINT `crm_lead_conversion_preview_lead_fk` FOREIGN KEY (`tenant_id`, `lead_id`) REFERENCES `crm_leads` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_lead_conversions` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `id` VARCHAR(36) NOT NULL,
  `lead_id` VARCHAR(36) NOT NULL,
  `operation_id` VARCHAR(36) NOT NULL,
  `actor_id` VARCHAR(200) NOT NULL,
  `customer_id` VARCHAR(36) NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `id`),
  UNIQUE INDEX `crm_lead_conversion_once` (`tenant_id`, `lead_id`),
  UNIQUE INDEX `crm_lead_conversion_operation` (`tenant_id`, `operation_id`),
  INDEX `crm_lead_conversion_customer` (`tenant_id`, `customer_id`, `id`),
  CONSTRAINT `crm_lead_conversion_lead_fk` FOREIGN KEY (`tenant_id`, `lead_id`) REFERENCES `crm_leads` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_lead_conversion_customer_fk` FOREIGN KEY (`tenant_id`, `customer_id`) REFERENCES `crm_customers` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
