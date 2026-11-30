import { describe, expect, it } from "vitest";
import { friendlyAuthError } from "./auth-errors";

describe("friendlyAuthError", () => {
  it("explains wrong credentials", () => {
    expect(friendlyAuthError("Invalid login credentials", "signin")).toMatch(/don't match/);
  });
  it("points existing users to sign in", () => {
    expect(friendlyAuthError("User already registered", "signup")).toMatch(/Sign in instead/);
  });
  it("asks for confirmation when required", () => {
    expect(friendlyAuthError("Email not confirmed", "signin")).toMatch(/confirm your email/);
  });
  it("explains rate limits and weak passwords", () => {
    expect(friendlyAuthError("email rate limit exceeded", "signup")).toMatch(/Too many/);
    expect(friendlyAuthError("Password should be at least 8 characters", "signup")).toMatch(/stronger password/);
  });
  it("passes unknown messages through", () => {
    expect(friendlyAuthError("Something odd", "signin")).toBe("Something odd");
  });
});
