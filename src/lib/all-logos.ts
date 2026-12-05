import logoData from "../../packages/cli/assets/logos.json";
import { logoUrl, type BundledLogo } from "../../packages/cli/src/export/logo-svg";

/**
 * Every logo Xerg bundles (packages/cli/assets/logos.json), by service, as a data: URL. Hosted Xerg
 * draws from these (src/components/tool-logo.tsx). A page the command makes carries only its own
 * graph's logos, so its build leaves this file out.
 */
export function allLogoUrls(): Record<string, string> {
  const icons = (logoData as unknown as { icons: Record<string, BundledLogo> }).icons;
  return Object.fromEntries(Object.entries(icons).map(([id, logo]) => [id, logoUrl(logo)]));
}
