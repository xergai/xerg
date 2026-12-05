/**
 * A logo Xerg bundles (assets/logos.json, written by scripts/logos.ts), and how it becomes a picture.
 * Either a colour logo, kept exactly as its set draws it, or a one-colour glyph in the brand's colour.
 */
export type BundledLogo =
  | { from: string; body: string; width: number; height: number; left?: number; top?: number }
  | { from: string; hex: string; path: string };

/**
 * The logo as an SVG document, in a square: the views draw every logo in a square box on a white
 * tile. A colour logo that is not square is centred in it, unchanged.
 */
export function logoSvg(logo: BundledLogo): string {
  if ("path" in logo) return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="128" height="128"><path fill="#${logo.hex}" d="${logo.path}"/></svg>`;
  const side = Math.max(logo.width, logo.height);
  // A logo that reuses a shape by its older attribute needs that attribute's namespace to load.
  const xlink = logo.body.includes("xlink:") ? ' xmlns:xlink="http://www.w3.org/1999/xlink"' : "";
  return `<svg xmlns="http://www.w3.org/2000/svg"${xlink} viewBox="0 0 ${side} ${side}" width="128" height="128"><svg x="${(side - logo.width) / 2}" y="${(side - logo.height) / 2}" width="${logo.width}" height="${logo.height}" viewBox="${logo.left ?? 0} ${logo.top ?? 0} ${logo.width} ${logo.height}">${logo.body}</svg></svg>`;
}

/** The logo as a data: URL, so a page that shows it asks nothing of the network. */
export function logoUrl(logo: BundledLogo): string {
  return `data:image/svg+xml,${encodeURIComponent(logoSvg(logo))}`;
}
