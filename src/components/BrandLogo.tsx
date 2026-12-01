"use client";

/**
 * src/components/BrandLogo.tsx
 * Minimalist architectural telemetry mark and typographic lockup.
 */

import React from "react";

export function BrandLogo() {
  return (
    <div className="flex items-center gap-3">
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 32 32"
        fill="none"
        className="h-8 w-8 shrink-0"
        aria-hidden="true"
      >
        <path
          d="M17.5 5.5H9.5C7.291 5.5 5.5 7.291 5.5 9.5V22.5C5.5 24.709 7.291 26.5 9.5 26.5H22.5C24.709 26.5 26.5 24.709 26.5 22.5V14.5"
          stroke="#0F172A"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <rect x="10.5" y="16.5" width="2.6" height="5.5" rx="1.3" fill="#64748B" />
        <rect x="14.7" y="13" width="2.6" height="9" rx="1.3" fill="#0F172A" />
        <rect x="18.9" y="9.5" width="2.6" height="12.5" rx="1.3" fill="#2563EB" />
        <circle cx="25.5" cy="6.5" r="2.2" fill="#2563EB" />
      </svg>

      <div className="flex items-baseline gap-2">
        <span className="text-[15px] font-bold tracking-tight text-slate-900">
          AI SEO
        </span>
        <span className="h-3.5 w-px self-center bg-slate-300" aria-hidden="true" />
        <span className="text-xs font-medium tracking-wide text-slate-500">
          GEO / AEO Auditor
        </span>
      </div>
    </div>
  );
}
