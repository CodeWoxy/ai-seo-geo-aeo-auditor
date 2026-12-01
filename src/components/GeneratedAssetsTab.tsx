"use client";

/**
 * src/components/GeneratedAssetsTab.tsx
 * Ready-to-deploy generated llms.txt, robots.txt snippet, and JSON-LD panels.
 */

import React from "react";
import { Download, FileCode2 } from "lucide-react";
import type { GeneratedAssets } from "@/skills/contracts";
import { Card, CopyButton } from "./ui";

type GeneratedAssetsTabProps = {
  assets: GeneratedAssets | null | undefined;
};

function downloadTextFile(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function GeneratedAssetsTab({ assets }: GeneratedAssetsTabProps) {
  const llms = assets?.llmsTxtDraft ?? null;
  const robots = assets?.robotsTxtSnippet ?? null;
  const jsonLds = assets?.recommendedJsonLd ?? null;

  return (
    <div className="space-y-4">
      {/* llms.txt */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-white px-5 py-3.5">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              llms.txt draft
            </h3>
            <p className="text-xs text-slate-500">
              llmstxt.org v2.1 manifest for AI search and answer engines
            </p>
          </div>
          {llms && (
            <div className="flex items-center gap-2">
              <CopyButton text={llms} label="Copy llms.txt" />
              <button
                type="button"
                onClick={() => downloadTextFile("llms.txt", llms)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5 text-slate-500" />
                Download
              </button>
            </div>
          )}
        </div>
        {llms ? (
          <pre className="dark-scroll overflow-x-auto whitespace-pre-wrap bg-[#0B1120] p-4 font-mono text-xs leading-relaxed text-slate-100">
            {llms}
          </pre>
        ) : (
          <p className="p-4 text-xs text-slate-500">
            Not generated for this audit (requires an AI provider configured in Settings).
          </p>
        )}
      </Card>

      {/* robots.txt */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-white px-5 py-3.5">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              robots.txt directives
            </h3>
            <p className="text-xs text-slate-500">
              Recommended rules for search crawlers and AI answer-engine bots
            </p>
          </div>
          {robots && <CopyButton text={robots} label="Copy robots.txt" />}
        </div>
        {robots ? (
          <pre className="dark-scroll overflow-x-auto whitespace-pre-wrap bg-[#0B1120] p-4 font-mono text-xs leading-relaxed text-slate-100">
            {robots}
          </pre>
        ) : (
          <p className="p-4 text-xs text-slate-500">
            No robots.txt changes generated for this audit.
          </p>
        )}
      </Card>

      {/* Recommended JSON-LD */}
      <Card className="overflow-hidden">
        <div className="border-b border-slate-200/80 bg-white px-5 py-3.5">
          <h3 className="text-sm font-semibold text-slate-900">
            Recommended JSON-LD
          </h3>
          <p className="text-xs text-slate-500">
            Structured data blocks tailored to crawled page content
          </p>
        </div>
        <div className="p-4">
          {jsonLds && jsonLds.length > 0 ? (
            <div className="space-y-4">
              {jsonLds.map((item, idx) => (
                <div
                  key={idx}
                  className="overflow-hidden rounded-xl border border-slate-800 bg-[#0B1120]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-3.5 py-2">
                    <div className="flex items-center gap-2 text-xs">
                      <FileCode2 className="h-3.5 w-3.5 text-blue-400" />
                      <span className="font-semibold text-slate-100">
                        {item.schemaType}
                      </span>
                      <span className="font-mono text-slate-400">
                        {item.pageUrl}
                      </span>
                    </div>
                    <CopyButton
                      text={item.jsonLd}
                      label="Copy JSON-LD"
                      variant="dark"
                    />
                  </div>
                  <pre className="dark-scroll overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-slate-100">
                    {item.jsonLd}
                  </pre>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              No JSON-LD recommendations generated for this audit.
            </p>
          )}
        </div>
      </Card>
    </div>
  );
}
