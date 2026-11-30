"use client";
import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

/** View state lives in the query string (§10): ?view=board&status=blocked&assignee=me&task=<id>. */
export function useQueryState() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const set = React.useCallback((patch: Record<string, string | null | undefined>, opts: { push?: boolean } = {}) => {
    const next = new URLSearchParams(params?.toString() ?? "");
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === undefined || v === "") next.delete(k);
      else next.set(k, v);
    }
    const qs = next.toString();
    const href = `${pathname}${qs ? `?${qs}` : ""}`;
    if (opts.push) router.push(href, { scroll: false });
    else router.replace(href, { scroll: false });
  }, [params, pathname, router]);
  return { params: params ?? new URLSearchParams(), set };
}

export function useOpenTask() {
  const { set } = useQueryState();
  return React.useCallback((id: string | null) => set({ task: id }, { push: !!id }), [set]);
}
