import { describe, expect, it } from "vitest";
import { filterCommands, filterOptions, findCommand, groupBy, parseSlash, pushRecent, readRecents, RECENT_KEY } from "./palette-logic";

const cmds = [
  { name: "task", aliases: ["todo"], title: "New task", group: "Create" as const },
  { name: "theme", title: "Change theme", group: "Appearance" as const, keywords: ["dark", "light"] },
  { name: "tour", title: "Replay the tour", group: "Help" as const },
  { name: "settings", title: "Workspace settings", group: "Workspace" as const },
];

describe("parseSlash", () => {
  it("ignores plain text", () => expect(parseSlash("buy milk")).toBeNull());
  it("parses a bare slash", () => expect(parseSlash("/")).toEqual({ name: "", arg: "", hasArg: false }));
  it("parses a partial name", () => expect(parseSlash("/Ta")).toEqual({ name: "ta", arg: "", hasArg: false }));
  it("detects the start of an argument", () => expect(parseSlash("/task ")).toEqual({ name: "task", arg: "", hasArg: true }));
  it("keeps the argument text", () => expect(parseSlash("/expense 250 lunch upi")).toEqual({ name: "expense", arg: "250 lunch upi", hasArg: true }));
});

describe("filterCommands", () => {
  it("returns everything for an empty query", () => expect(filterCommands(cmds, "")).toHaveLength(4));
  it("ranks exact and prefix matches first", () => expect(filterCommands(cmds, "t").map((c) => c.name)).toEqual(["task", "tour", "theme"]));
  it("matches aliases", () => expect(filterCommands(cmds, "todo")[0]?.name).toBe("task"));
  it("matches keywords", () => expect(filterCommands(cmds, "dark")[0]?.name).toBe("theme"));
  it("finds exact commands", () => {
    expect(findCommand(cmds, "todo")?.name).toBe("task");
    expect(findCommand(cmds, "ta")).toBeUndefined();
  });
});

describe("options and grouping", () => {
  it("filters options by value and label", () => {
    const opts = [{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }, { value: "system", label: "Match system" }];
    expect(filterOptions(opts, "d").map((o) => o.value)).toEqual(["dark"]);
    expect(filterOptions(opts, "")).toHaveLength(3);
  });
  it("groups in fixed order", () => expect(groupBy(cmds, true).map(([g]) => g)).toEqual(["Create", "Workspace", "Appearance", "Help"]));
});

describe("recents", () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };
  it("dedupes and caps", () => {
    const kv = mem();
    ["/a", "/b", "/a", "/c", "/d", "/e", "/f"].forEach((e) => pushRecent(e, kv));
    expect(readRecents(kv)).toEqual(["/f", "/e", "/d", "/c", "/a"]);
  });
  it("survives corrupt or blocked storage", () => {
    const kv = mem();
    kv.setItem(RECENT_KEY, "{nope");
    expect(readRecents(kv)).toEqual([]);
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readRecents(blocked)).toEqual([]);
    expect(pushRecent("/x", blocked)).toEqual(["/x"]);
  });
});
