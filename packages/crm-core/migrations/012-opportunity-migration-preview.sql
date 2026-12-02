-- One pending preview per opportunity; the final transaction consumes this fingerprint.
ALTER TABLE `crm_opportunities`
  ADD COLUMN `migration_preview_fingerprint` CHAR(64) NULL;
