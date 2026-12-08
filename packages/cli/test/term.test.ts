// How printed text looks: when it is coloured, where it wraps, how a path is written, and the words
// that start the command again.
import assert from "node:assert/strict";
import { sep } from "node:path";
import { describe, it } from "node:test";
import { invocation, paint, startedByNpx, tidyPath, shouldColor, wrap, wrapWidth } from "../src/term";
import { COMMAND, PACKAGE } from "../src/version";

const ESC = String.fromCharCode(27);

describe("colour", () => {
  const terminal = { isTTY: true };
  const pipe = { isTTY: false };

  it("is for a terminal, and not for a pipe or a file", () => {
    assert.equal(shouldColor(terminal, {}), true);
    assert.equal(shouldColor(pipe, {}), false);
    assert.equal(shouldColor({}, {}), false);
  });

  it("is off on a terminal with NO_COLOR, or one that says it is dumb", () => {
    assert.equal(shouldColor(terminal, { NO_COLOR: "1" }), false);
    assert.equal(shouldColor(terminal, { NO_COLOR: "" }), true, "an empty NO_COLOR is not set");
    assert.equal(shouldColor(terminal, { TERM: "dumb" }), false);
  });

  it("is on anywhere with FORCE_COLOR, off with FORCE_COLOR=0, and FORCE_COLOR decides when NO_COLOR is set too", () => {
    assert.equal(shouldColor(pipe, { FORCE_COLOR: "1" }), true);
    assert.equal(shouldColor(pipe, { FORCE_COLOR: "" }), true);
    assert.equal(shouldColor(terminal, { FORCE_COLOR: "0" }), false);
    assert.equal(shouldColor(terminal, { FORCE_COLOR: "false" }), false);
    assert.equal(shouldColor(pipe, { FORCE_COLOR: "1", NO_COLOR: "1" }), true);
  });

  it("adds codes only when it is on, and never to nothing", () => {
    const on = paint(true);
    const off = paint(false);
    assert.equal(on.amber("3 of 5"), `${ESC}[33m3 of 5${ESC}[39m`);
    assert.equal(on.bold("4"), `${ESC}[1m4${ESC}[22m`);
    assert.equal(on.dim(""), "");
    for (const tint of Object.values(off)) assert.equal(tint("as it was"), "as it was");
  });
});

describe("wrapping", () => {
  it("wraps at the terminal's width, between 60 and 100, and at 80 where there is no terminal", () => {
    assert.equal(wrapWidth({ isTTY: true, columns: 72 }), 72);
    assert.equal(wrapWidth({ isTTY: true, columns: 20 }), 60);
    assert.equal(wrapWidth({ isTTY: true, columns: 240 }), 100);
    assert.equal(wrapWidth({ isTTY: false, columns: 240 }), 80);
    assert.equal(wrapWidth({}), 80);
  });

  it("breaks a sentence at its spaces", () => {
    const lines = wrap("Names set only outside the repos or built at run time never show.", 30);
    assert.deepEqual(lines, ["Names set only outside the", "repos or built at run time", "never show."]);
    assert.ok(lines.every((l) => l.length <= 30));
    assert.deepEqual(wrap("short", 30), ["short"]);
    assert.deepEqual(wrap("", 30), []);
  });

  it("breaks a list between its entries, keeping a comma and dropping a dot", () => {
    assert.deepEqual(wrap("example env files (1), source files (4), CI workflows (1)", 40, ", "), ["example env files (1), source files (4),", "CI workflows (1)"]);
    assert.deepEqual(wrap("Email and messaging 1 · Hosting 3 · Payments 1", 34, " · "), ["Email and messaging 1 · Hosting 3", "Payments 1"]);
  });

  it("breaks an entry that is itself too long at its spaces", () => {
    const lines = wrap("example env files and CI workflows (kinds not recorded by this scan)", 40, ", ");
    assert.deepEqual(lines, ["example env files and CI workflows", "(kinds not recorded by this scan)"]);
  });
});

describe("a path", () => {
  it("is written with ~ for the home folder, except on Windows", () => {
    const home = ["", "home", "ada"].join(sep);
    assert.equal(tidyPath([home, ".xerg", "graphs", "shop"].join(sep), home, "linux"), ["~", ".xerg", "graphs", "shop"].join(sep));
    assert.equal(tidyPath(home, home, "darwin"), "~");
    assert.equal(tidyPath(`${home}-other${sep}data`, home, "linux"), `${home}-other${sep}data`, "a folder that only starts with the same letters is not in it");
    assert.equal(tidyPath([home, ".xerg"].join(sep), home, "win32"), [home, ".xerg"].join(sep));
    assert.equal(tidyPath(["", "tmp", "data"].join(sep), home, "linux"), ["", "tmp", "data"].join(sep));
  });
});

describe("what starts the command again", () => {
  it("is xerg from an install, and npx with the package's name when npx started it", () => {
    assert.equal(startedByNpx(["", "home", "ada", ".npm", "_npx", "0a1b", "node_modules", ".bin", "xerg"].join(sep)), true);
    assert.equal(startedByNpx(["", "usr", "local", "bin", "xerg"].join(sep)), false);
    assert.equal(startedByNpx(""), false);
    assert.equal(invocation(false), COMMAND);
    assert.equal(invocation(true), `npx ${PACKAGE}`);
  });
});
