"use client";

import { ErrorBoundary } from "@sentry/nextjs";

export function SentryNextJsErrorBoundary(props: { children: React.ReactNode }) {
  return (
    <ErrorBoundary
      fallback={({ resetError }) => (
        <div className="mx-auto flex min-h-[40vh] max-w-lg flex-col items-center justify-center px-4 text-center">
          <h2 className="font-mono text-lg font-bold text-white">Admin error</h2>
          <p className="mt-2 text-sm text-zinc-400">This error was reported. You can try again.</p>
          <button
            type="button"
            onClick={resetError}
            className="mt-6 rounded-lg bg-white px-4 py-2 font-mono text-xs font-bold text-black"
          >
            Retry
          </button>
        </div>
      )}
    >
      {props.children}
    </ErrorBoundary>
  );
}

export function SentryClientComponentBoundary(props: { children: React.ReactNode }) {
  return <>{props.children}</>;
}
