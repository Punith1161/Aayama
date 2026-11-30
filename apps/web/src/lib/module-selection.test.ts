import { describe, expect, it } from "vitest";
import {
  availableModules, dependenciesOf, dependentsOf, groupByCategory, recommendedModules, restrictToType, toggleModule,
  type CatalogueModule,
} from "./module-selection";

const mod = (key: string, name: string, extra: Partial<CatalogueModule> = {}): CatalogueModule => ({
  key, name, category: "work", description: "", icon: "box", requires: [], recommended_for: [],
  workspace_types: ["personal", "organisation"], system: false, ...extra,
});

const CAT: CatalogueModule[] = [
  mod("clients", "Clients", { category: "money", recommended_for: [] }),
  mod("invoices", "Invoices", { category: "money", requires: ["clients"], recommended_for: ["freelance"] }),
  mod("payments", "Payments", { category: "money", requires: ["invoices"] }),
  mod("tasks", "Tasks", { recommended_for: ["personal", "office", "freelance"] }),
  mod("habits", "Habits", { category: "life", workspace_types: ["personal"], recommended_for: ["personal", "office"] }),
  mod("mailbox", "Mailbox", { category: "collaboration", workspace_types: ["organisation"] }),
  mod("timeline", "Timeline", { category: "system", system: true }),
];

describe("module selection", () => {
  it("hides system modules and filters by workspace type", () => {
    expect(availableModules(CAT, "organisation").map((m) => m.key)).not.toContain("habits");
    expect(availableModules(CAT, "personal").map((m) => m.key)).not.toContain("mailbox");
    expect(availableModules(CAT, "personal").map((m) => m.key)).not.toContain("timeline");
  });

  it("groups by category in a fixed order", () => {
    expect(groupByCategory(availableModules(CAT, "personal")).map((g) => g.label)).toEqual(["Work", "Money", "Life"]);
  });

  it("resolves transitive dependencies and dependents", () => {
    expect(dependenciesOf("payments", CAT).sort()).toEqual(["clients", "invoices"]);
    expect(dependentsOf("clients", ["clients", "invoices", "payments", "tasks"], CAT).sort()).toEqual(["invoices", "payments"]);
  });

  it("auto-ticks dependencies with a note", () => {
    const r = toggleModule(["tasks"], "invoices", true, CAT);
    expect(r.selected).toEqual(["tasks", "invoices", "clients"]);
    expect(r.note).toBe("Invoices needs Clients — added");
  });

  it("does not add a note when dependencies are already ticked", () => {
    expect(toggleModule(["clients"], "invoices", true, CAT).note).toBeNull();
  });

  it("unticking a dependency unticks its dependents with a note", () => {
    const r = toggleModule(["tasks", "clients", "invoices", "payments"], "clients", false, CAT);
    expect(r.selected).toEqual(["tasks"]);
    expect(r.note).toBe("Invoices and Payments need Clients — removed too");
  });

  it("unticking a leaf module touches nothing else", () => {
    expect(toggleModule(["tasks", "clients", "invoices"], "invoices", false, CAT)).toEqual({ selected: ["tasks", "clients"], note: null });
  });

  it("recommends per template, including dependencies, respecting workspace type", () => {
    expect(recommendedModules(CAT, "freelance", "personal").sort()).toEqual(["clients", "invoices", "tasks"]);
    expect(recommendedModules(CAT, "office", "organisation")).toEqual(["tasks"]); // habits is personal-only
    expect(recommendedModules(CAT, "personal", "personal").sort()).toEqual(["habits", "tasks"]);
  });

  it("restricts a selection to the final workspace type", () => {
    expect(restrictToType(["tasks", "mailbox"], CAT, "personal")).toEqual(["tasks"]);
  });
});
