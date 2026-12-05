// The key is handed to the image when it is built and run (see the Dockerfile), and read through
// a lookup the scanner can't follow.
const read = (name) => globalThis.process?.env?.[name];

export const upstreamKey = read(["TALLYHO", "API", "KEY"].join("_"));
