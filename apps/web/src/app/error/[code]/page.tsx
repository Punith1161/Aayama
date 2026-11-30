import type { Metadata } from "next";
import { ErrorPage } from "@/sdk/error-page";
import { httpErrorInfo } from "@/sdk/errors";

type Params = Promise<{ code: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

function parseCode(code: string) {
  const n = Number.parseInt(code, 10);
  return Number.isInteger(n) && n >= 400 && n <= 599 ? n : 500;
}
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const positive = (v: string | undefined) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : null;
};

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const info = httpErrorInfo(parseCode((await params).code));
  return { title: `${info.status} ${info.label}`, robots: { index: false } };
}

/**
 * Explicit error screens: /error/413?limit=26214400, /error/429?retry_after=30, /error/401?next=/w/home.
 * Used for redirects (auth, proxies, upload flows) and as a reference for every supported status.
 */
export default async function ErrorCodePage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const status = parseCode((await params).code);
  const q = await searchParams;
  return (
    <ErrorPage status={status} returnTo={one(q.next) ?? null} retryAfter={positive(one(q.retry_after))}
      limitBytes={positive(one(q.limit))} reference={one(q.ref) ?? null} />
  );
}
