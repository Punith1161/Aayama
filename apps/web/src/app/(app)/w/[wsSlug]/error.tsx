"use client";
import * as React from "react";
import { ErrorPage } from "@/sdk/error-page";
import { ApiError, describeError } from "@/sdk/errors";

/** Errors inside a workspace page: keeps the sidebar and top bar, replaces only the content area. */
export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  React.useEffect(() => { console.error(error); }, [error]);
  const d = error instanceof ApiError || error?.name === "NetworkError" ? describeError(error) : null;
  return (
    <ErrorPage embedded status={d?.status ?? 500} title={d?.title} description={d?.description} details={d?.details}
      retryAfter={d?.retryAfter} limitBytes={d?.limitBytes} reference={error.digest ?? d?.requestId} reset={reset} />
  );
}
