/// <reference types="vite/client" />
declare module "virtual:crm-core-manifest" {
  import type { CoreManifest } from "@rental-os/core-contracts";
  const manifest: CoreManifest;
  export const collaboration: boolean;
  export const rental: CoreManifest | null;
  export default manifest;
}
