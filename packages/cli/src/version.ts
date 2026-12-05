/** The package's version and name, put in by build.ts from package.json. */
declare const __XERG_VERSION__: string | undefined;
declare const __XERG_PACKAGE__: string | undefined;
export const VERSION = typeof __XERG_VERSION__ === "string" ? __XERG_VERSION__ : "0.0.0-dev";
/**
 * The package's name on npm: what npx and npm install are given. Run from source, with no build,
 * it is this copy of package.json's name: a test fails if the two differ.
 */
export const PACKAGE = typeof __XERG_PACKAGE__ === "string" ? __XERG_PACKAGE__ : "@xerg/xerg";
/** The command's name: what people type once it is installed, and what an exported page says made it. */
export const COMMAND = "xerg";
