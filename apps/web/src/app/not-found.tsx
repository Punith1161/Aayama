import type { Metadata } from "next";
import { ErrorPage } from "@/sdk/error-page";

export const metadata: Metadata = { title: "Page not found", robots: { index: false } };

/** 404 for unknown routes and `notFound()` calls. Rendered inside the root layout. */
export default function NotFound() {
  return <ErrorPage status={404} description="The page you're looking for doesn't exist, was moved, or you no longer have access to it." />;
}
