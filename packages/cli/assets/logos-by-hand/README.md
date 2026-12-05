# Logos added by hand

For a service whose logo is in neither set Xerg bundles from (SVG Logos and Simple Icons), or
whose logo there is an older one. A file here is used before either set's.

Where a vendor publishes its square mark only as a picture (a PNG, JPEG or .ico favicon), the
file is that picture inside an `<svg>`, unchanged apart from an .ico being saved as PNG.

To add one:

1. Save the vendor's own SVG here, from its brand or press page: one `<svg>` with a `viewBox`, the
   square mark and not the wordmark. Do not redraw it or change its colours.
2. In `SOURCES.json`, add the file's name and the address of the vendor page it came from:
   `{ "acme.svg": "https://acme.example/brand" }`.
3. In the service's entry in `src/lib/scanner/catalog.ts`, name the file:
   `icon: { file: "acme.svg" }`.
4. Run `npm run build`. It stops if a file has no address, if no entry names it, or if the logo
   would not show clearly on the white tile the views draw under it.

A logo here is its owner's trademark, used to name the service and nothing more. Check that the
vendor's brand terms allow it before you add one.

A file the build turns away, which a person has looked at on the tile and finds plain to see, can be
named in `LOOKED_AT` (`scripts/logos.ts`) with why. That passes the one file and changes the measure
for nothing else.
