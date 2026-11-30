import { describe, expect, it } from "vitest";
import { EMPTY, nextStep, parseEmails, prevStep, restore, resumeStep, visibleSteps, workspaceType, type WizardData } from "./wizard-state";

const d = (p: Partial<WizardData>): WizardData => ({ ...EMPTY, ...p });
const owner = { mode: "create" as const, id: "o1", name: "Acme", slug: "acme", role: "owner" as const };

describe("wizard steps", () => {
  it("personal templates skip organisation and invite steps", () => {
    expect(visibleSteps(d({ template: "personal" }))).toEqual([2, 3, 4, 7]);
  });
  it("office shows organisation and invite (6 steps)", () => {
    expect(visibleSteps(d({ template: "office" }))).toEqual([2, 3, 4, 5, 6, 7]);
  });
  it("hides invite when the user joined as a member", () => {
    expect(visibleSteps(d({ template: "office", org: { ...owner, mode: "join", role: "member" } }))).toEqual([2, 3, 4, 5, 7]);
  });
  it("drops the invite step when the organisation step was skipped", () => {
    const data = d({ template: "office", orgSkipped: true });
    expect(visibleSteps(data)).toEqual([2, 3, 4, 5, 7]);
    expect(prevStep(7, data)).toBe(5);
  });
  it("hides the organisation step when ?org= fixed it", () => {
    expect(visibleSteps(d({ template: "office", org: owner }), { fixedOrg: true })).toEqual([2, 3, 4, 6, 7]);
  });
  it("navigates over hidden steps", () => {
    const data = d({ template: "personal" });
    expect(nextStep(4, data)).toBe(7);
    expect(prevStep(7, data)).toBe(4);
    expect(prevStep(2, data)).toBeNull();
  });
  it("resumes only where the data allows", () => {
    expect(resumeStep(5, d({}))).toBe(2);
    expect(resumeStep(5, d({ template: "office", name: "" }))).toBe(3);
    expect(resumeStep(6, d({ template: "office", name: "Office", modules: [] }))).toBe(4);
    expect(resumeStep(7, d({ template: "office", name: "Office", modules: ["tasks"] }))).toBe(7);
    expect(resumeStep(5, d({ template: "personal", name: "Home", modules: ["tasks"] }))).toBe(7);
  });
  it("maps steps saved by the older 8-step wizard onto the final step", () => {
    const ready = d({ template: "personal", name: "Home", modules: ["tasks"] });
    expect(resumeStep(8, ready)).toBe(7);
    expect(resumeStep(8, d({}))).toBe(2);
    expect(restore({ template: "personal", layout: "focus" })).not.toHaveProperty("layout");
  });
  it("only uses an organisation the user can create workspaces in", () => {
    expect(workspaceType(d({ template: "office", org: owner }))).toBe("organisation");
    expect(workspaceType(d({ template: "office", org: { ...owner, pending: true } }))).toBe("personal");
    expect(workspaceType(d({ template: "office", org: { ...owner, role: "member" } }))).toBe("personal");
    expect(workspaceType(d({ template: "personal", org: owner }))).toBe("personal");
  });
  it("restores malformed persisted data safely", () => {
    expect(restore(null)).toEqual(EMPTY);
    expect(restore({ template: "bogus", name: 5, modules: ["a", 2] })).toMatchObject({ template: null, name: "", modules: ["a"] });
  });
});

describe("parseEmails", () => {
  it("splits on commas, semicolons and new lines and de-duplicates", () => {
    expect(parseEmails("a@x.com, B@x.com\nc@x.com; a@x.com")).toEqual({ valid: ["a@x.com", "b@x.com", "c@x.com"], invalid: [] });
  });
  it("reports invalid entries", () => {
    expect(parseEmails("ok@x.com nope <z@y.io>")).toEqual({ valid: ["ok@x.com", "z@y.io"], invalid: ["nope"] });
  });
});
