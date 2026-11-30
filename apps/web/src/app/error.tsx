"use client";
import * as React from "react";
import { ErrorPage } from "@/sdk/error-page";
import { ApiError, describeError } from "@/sdk/errors";

/** Unexpected render/data errors below the root layout. `reset` re-renders the failed segment. */
export default function RootError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  React.useEffect(() => { console.error(error); }, [error]);
  // An ApiError thrown during render (e.g. a 401 or 413) gets its own copy; anything else is a 500.
  const d = error instanceof ApiError || error?.name === "NetworkError" ? describeError(error) : null;
  return (
    <ErrorPage status={d?.status ?? 500} title={d?.title} description={d?.description} details={d?.details}
      retryAfter={d?.retryAfter} limitBytes={d?.limitBytes} reference={error.digest ?? d?.requestId} reset={reset} />
  );
}
