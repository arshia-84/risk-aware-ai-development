"use client";

// Monaco Diff & Code Viewer (`src/components/editor/CodeDiff.tsx`)
//
// Phase 4 Deliverable 2:
//  - Uses `@monaco-editor/react` (`Editor` & `DiffEditor`) for syntax-highlighted
//    code and side-by-side diffs per task.
//  - Gracefully falls back to an accessible dark-obsidian code/diff viewer if
//    Monaco's CDN cannot load (e.g. offline / sandboxed browser) or throws.
//  - Provides Copy + Download actions and a visible GitHub PR link when
//    available (plus explicit non-silent VCS status notice when missing/blocked).

import React, { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DiffEditor, Editor, loader } from "@monaco-editor/react";
import {
  Check,
  Code2,
  Copy,
  Download,
  FileCode2,
  GitCompare,
  GitPullRequest,
  ExternalLink,
  AlertTriangle,
  Layers,
} from "lucide-react";

export interface CodeDiffFile {
  path: string;
  content: string;
  kind?: "implementation" | "test" | "other";
  originalContent?: string;
}

export interface CodeDiffProps {
  taskId: string;
  taskTitle: string;
  files?: readonly CodeDiffFile[];
  /** Optional single-file convenience props (used when `files` is not supplied). */
  fileName?: string;
  originalCode?: string;
  modifiedCode?: string;
  language?: string;
  /** Optional unified diff text (e.g. from `lib/autonomy/diff.ts`). */
  unifiedDiff?: string | null;
  /** Visible GitHub PR URL when a PR has been created. */
  prUrl?: string | null;
  prDraft?: boolean;
  prStatus?: string | null;
  /** Explicit notice when GITHUB_TOKEN is missing or PR creation is blocked. */
  githubNotice?: string | null;
  height?: number | string;
  forceFallback?: boolean;
  showDiffByDefault?: boolean;
  onCopy?: (content: string, fileName: string) => void;
  onDownload?: (fileName: string) => void;
}

type ViewMode = "code" | "diff" | "unified";

export function detectLanguage(fileName: string, explicit?: string): string {
  if (explicit) return explicit;
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".tsx") || lower.endsWith(".ts")) return "typescript";
  if (lower.endsWith(".jsx") || lower.endsWith(".js") || lower.endsWith(".mjs")) return "javascript";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".sql")) return "sql";
  if (lower.endsWith(".css")) return "css";
  if (lower.endsWith(".md")) return "markdown";
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) return "yaml";
  return "typescript";
}

function downloadTextFile(fileName: string, content: string): void {
  const safeName = fileName.split("/").pop() || "artifact.ts";
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = safeName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to textarea execCommand fallback.
    }
  }
  if (typeof document !== "undefined") {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  }
  return false;
}

interface ErrorBoundaryProps {
  fallback: ReactNode;
  onError?: () => void;
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class MonacoErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(): void {
    this.props.onError?.();
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

function UnifiedDiffFallback({ diffText }: { diffText: string }) {
  const lines = diffText.split("\n");
  return (
    <div
      data-testid="fallback-unified-diff"
      className="h-full overflow-auto bg-[#060910] p-3 font-mono text-[11px] leading-relaxed"
    >
      {lines.map((line, index) => {
        const isAddition = line.startsWith("+") && !line.startsWith("+++");
        const isRemoval = line.startsWith("-") && !line.startsWith("---");
        const isHunk = line.startsWith("@@");
        const isHeader = line.startsWith("diff --git") || line.startsWith("index ");
        const cls = isAddition
          ? "bg-emerald-950/40 text-emerald-300"
          : isRemoval
            ? "bg-rose-950/40 text-rose-300"
            : isHunk
              ? "text-cyan-400"
              : isHeader
                ? "text-slate-400"
                : "text-slate-300";
        return (
          <div key={index} className={`flex gap-3 px-1 ${cls}`}>
            <span className="w-7 shrink-0 select-none text-right text-slate-600">{index + 1}</span>
            <span className="whitespace-pre">{line || " "}</span>
          </div>
        );
      })}
    </div>
  );
}

function CodeLinesFallback({ content, testId }: { content: string; testId: string }) {
  const lines = content.split("\n");
  return (
    <div
      data-testid={testId}
      className="h-full overflow-auto bg-[#060910] p-3 font-mono text-[11px] leading-relaxed text-cyan-100"
    >
      {lines.map((line, index) => (
        <div key={index} className="flex gap-3 px-1">
          <span className="w-7 shrink-0 select-none text-right text-slate-600">{index + 1}</span>
          <span className="whitespace-pre">{line || " "}</span>
        </div>
      ))}
    </div>
  );
}

function SimpleDiffFallback({ original, modified }: { original: string; modified: string }) {
  const origLines = original ? original.split("\n") : [];
  const modLines = modified.split("\n");
  return (
    <div
      data-testid="fallback-diff-view"
      className="grid h-full grid-cols-1 divide-y divide-slate-800 bg-[#060910] font-mono text-[11px] leading-relaxed sm:grid-cols-2 sm:divide-x sm:divide-y-0"
    >
      <div className="overflow-auto p-3">
        <div className="mb-1.5 text-[10px] uppercase tracking-wider text-rose-300/80">Original</div>
        {origLines.length > 0 ? (
          origLines.map((line, index) => (
            <div key={index} className="flex gap-2 bg-rose-950/25 px-1 text-rose-200">
              <span className="w-6 shrink-0 select-none text-right text-rose-400/50">{index + 1}</span>
              <span className="whitespace-pre">- {line || " "}</span>
            </div>
          ))
        ) : (
          <div className="text-slate-500">New file (no original baseline)</div>
        )}
      </div>
      <div className="overflow-auto p-3">
        <div className="mb-1.5 text-[10px] uppercase tracking-wider text-emerald-300/80">Generated</div>
        {modLines.map((line, index) => (
          <div key={index} className="flex gap-2 bg-emerald-950/20 px-1 text-emerald-200">
            <span className="w-6 shrink-0 select-none text-right text-emerald-400/50">{index + 1}</span>
            <span className="whitespace-pre">+ {line || " "}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function CodeDiff({
  taskId,
  taskTitle,
  files,
  fileName,
  originalCode = "",
  modifiedCode = "",
  language,
  unifiedDiff,
  prUrl,
  prDraft,
  prStatus,
  githubNotice,
  height = 300,
  forceFallback = false,
  showDiffByDefault,
  onCopy,
  onDownload,
}: CodeDiffProps) {
  const normalizedFiles = useMemo<CodeDiffFile[]>(() => {
    if (files && files.length > 0) {
      return files.map((file) => ({
        path: file.path,
        content: file.content,
        kind: file.kind,
        originalContent: file.originalContent ?? "",
      }));
    }
    return [
      {
        path: fileName ?? `src/${taskId}.ts`,
        content: modifiedCode,
        kind: "implementation",
        originalContent: originalCode,
      },
    ];
  }, [files, fileName, modifiedCode, originalCode, taskId]);

  const hasAnyDiff = Boolean(unifiedDiff) || normalizedFiles.some((f) => Boolean(f.originalContent));
  const initialMode: ViewMode =
    showDiffByDefault ?? hasAnyDiff
      ? unifiedDiff && normalizedFiles.every((f) => !f.originalContent)
        ? "unified"
        : "diff"
      : "code";

  const [activeFileIndex, setActiveFileIndex] = useState(0);
  const [viewMode, setViewMode] = useState<ViewMode>(initialMode);
  const [copied, setCopied] = useState(false);
  const [monacoStatus, setMonacoStatus] = useState<"loading" | "ready" | "fallback">(
    forceFallback ? "fallback" : "loading",
  );
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setActiveFileIndex((idx) => Math.min(idx, Math.max(0, normalizedFiles.length - 1)));
  }, [normalizedFiles.length]);

  useEffect(() => {
    setViewMode(initialMode);
  }, [taskId, initialMode]);

  useEffect(() => {
    if (forceFallback) {
      setMonacoStatus("fallback");
      return;
    }
    let cancelled = false;
    const timeout = setTimeout(() => {
      if (!cancelled) setMonacoStatus((current) => (current === "loading" ? "fallback" : current));
    }, 4_000);

    const initResult = loader.init();
    initResult
      .then(() => {
        if (!cancelled) {
          clearTimeout(timeout);
          setMonacoStatus("ready");
        }
      })
      .catch(() => {
        if (!cancelled) {
          clearTimeout(timeout);
          setMonacoStatus("fallback");
        }
      });

    return () => {
      cancelled = true;
      clearTimeout(timeout);
      initResult.cancel();
    };
  }, [forceFallback]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const activeFile = normalizedFiles[activeFileIndex] ?? normalizedFiles[0];
  const activeLanguage = detectLanguage(activeFile.path, language);
  const activeContent = viewMode === "unified" && unifiedDiff ? unifiedDiff : activeFile.content;
  const activeOriginal = activeFile.originalContent ?? "";

  const handleCopy = useCallback(async () => {
    const textToCopy = activeContent;
    await copyToClipboard(textToCopy);
    setCopied(true);
    onCopy?.(textToCopy, activeFile.path);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopied(false), 2_000);
  }, [activeContent, activeFile.path, onCopy]);

  const handleDownload = useCallback(() => {
    if (viewMode === "unified" && unifiedDiff) {
      const diffName = `${taskId}.diff`;
      downloadTextFile(diffName, unifiedDiff);
      onDownload?.(diffName);
      return;
    }
    downloadTextFile(activeFile.path, activeFile.content);
    onDownload?.(activeFile.path);
  }, [viewMode, unifiedDiff, taskId, activeFile.path, activeFile.content, onDownload]);

  const fallbackNode = useMemo(() => {
    if (viewMode === "unified" && unifiedDiff) {
      return <UnifiedDiffFallback diffText={unifiedDiff} />;
    }
    if (viewMode === "diff") {
      return <SimpleDiffFallback original={activeOriginal} modified={activeFile.content} />;
    }
    return <CodeLinesFallback content={activeFile.content} testId="fallback-code-view" />;
  }, [viewMode, unifiedDiff, activeOriginal, activeFile.content]);

  const editorOptions = useMemo(
    () => ({
      readOnly: true,
      minimap: { enabled: false },
      fontSize: 12,
      lineHeight: 19,
      scrollBeyondLastLine: false,
      wordWrap: "on" as const,
      renderSideBySide: true,
      automaticLayout: true,
      padding: { top: 10, bottom: 10 },
    }),
    [],
  );

  return (
    <div
      data-testid="code-diff-viewer"
      className="overflow-hidden rounded-xl border border-slate-800 bg-[#0b111c]"
    >
      {/* Header: title, mode toggles, Copy + Download, PR link */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/80 px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Code2 className="h-4 w-4 text-cyan-400" />
          <span className="text-xs font-semibold text-white">{taskTitle}</span>
          <span className="rounded border border-slate-700 bg-slate-950/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
            {activeLanguage}
          </span>
          {monacoStatus === "fallback" && (
            <span
              data-testid="monaco-fallback-badge"
              className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300"
            >
              Fallback Viewer
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div
            className="inline-flex rounded-md border border-slate-800 bg-[#070b12] p-0.5"
            role="tablist"
            aria-label="Editor view mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "code"}
              onClick={() => setViewMode("code")}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 font-mono text-[11px] transition ${
                viewMode === "code"
                  ? "bg-cyan-500/20 text-cyan-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <FileCode2 className="h-3 w-3" />
              Code
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "diff"}
              onClick={() => setViewMode("diff")}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 font-mono text-[11px] transition ${
                viewMode === "diff"
                  ? "bg-cyan-500/20 text-cyan-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <GitCompare className="h-3 w-3" />
              Diff
            </button>
            {unifiedDiff && (
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "unified"}
                onClick={() => setViewMode("unified")}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 font-mono text-[11px] transition ${
                  viewMode === "unified"
                    ? "bg-cyan-500/20 text-cyan-200"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Layers className="h-3 w-3" />
                Unified
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleCopy}
            aria-label={`Copy ${activeFile.path}`}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-cyan-500/50 hover:text-white"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            {copied ? "Copied" : "Copy"}
          </button>

          <button
            type="button"
            onClick={handleDownload}
            aria-label={`Download ${activeFile.path}`}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-cyan-500/50 hover:text-white"
          >
            <Download className="h-3 w-3" />
            Download
          </button>
        </div>
      </div>

      {/* PR link / VCS notice strip */}
      {(prUrl || githubNotice || prStatus) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#080d16] px-3.5 py-2 text-xs">
          {prUrl ? (
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={prUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="pr-link"
                className="inline-flex items-center gap-1.5 font-medium text-cyan-300 underline decoration-cyan-500/50 underline-offset-2 transition hover:text-cyan-200"
              >
                <GitPullRequest className="h-3.5 w-3.5" />
                Open Pull Request
                <ExternalLink className="h-3 w-3" />
              </a>
              {prStatus && (
                <span
                  data-testid="pr-status-badge"
                  className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${
                    prDraft
                      ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                      : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  }`}
                >
                  {prStatus}
                </span>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-amber-300">
              <GitPullRequest className="h-3.5 w-3.5 shrink-0" />
              <span>{prStatus ?? "No GitHub PR opened yet."}</span>
            </div>
          )}

          {githubNotice && (
            <div
              data-testid="github-notice"
              className="inline-flex items-center gap-1.5 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-200"
            >
              <AlertTriangle className="h-3 w-3 shrink-0" />
              <span>{githubNotice}</span>
            </div>
          )}
        </div>
      )}

      {/* File Tabs */}
      {normalizedFiles.length > 1 && viewMode !== "unified" && (
        <div className="flex flex-wrap items-center gap-1 border-b border-slate-800/80 bg-[#080d16] px-3 py-1.5">
          {normalizedFiles.map((file, index) => {
            const isActive = index === activeFileIndex;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => setActiveFileIndex(index)}
                aria-selected={isActive}
                role="tab"
                className={`inline-flex items-center gap-1.5 rounded px-2 py-1 font-mono text-[11px] transition ${
                  isActive
                    ? "border border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                    : "border border-transparent text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
                }`}
              >
                <span className="max-w-[220px] truncate">{file.path}</span>
                {file.kind && <span className="text-[9px] uppercase text-slate-500">{file.kind}</span>}
              </button>
            );
          })}
        </div>
      )}

      {/* Editor Surface */}
      <div style={{ height }} className="relative w-full bg-[#060910]">
        {monacoStatus === "ready" ? (
          <MonacoErrorBoundary
            fallback={fallbackNode}
            onError={() => setMonacoStatus("fallback")}
          >
            {viewMode === "diff" ? (
              <div data-testid="monaco-diff-editor" className="h-full w-full">
                <DiffEditor
                  key={`diff-${taskId}-${activeFile.path}`}
                  height="100%"
                  language={activeLanguage}
                  original={activeOriginal}
                  modified={activeFile.content}
                  theme="vs-dark"
                  options={editorOptions}
                />
              </div>
            ) : viewMode === "unified" && unifiedDiff ? (
              <UnifiedDiffFallback diffText={unifiedDiff} />
            ) : (
              <div data-testid="monaco-code-editor" className="h-full w-full">
                <Editor
                  key={`code-${taskId}-${activeFile.path}`}
                  height="100%"
                  language={activeLanguage}
                  value={activeFile.content}
                  theme="vs-dark"
                  options={editorOptions}
                />
              </div>
            )}
          </MonacoErrorBoundary>
        ) : (
          fallbackNode
        )}
      </div>

      {/* Footer file path */}
      <div className="flex items-center justify-between border-t border-slate-800 bg-[#080d16] px-3.5 py-1.5 font-mono text-[10px] text-slate-500">
        <span className="truncate">
          {viewMode === "unified" && unifiedDiff ? `${taskId}.diff` : activeFile.path}
        </span>
        <span>
          {activeContent.split("\n").length} lines · {activeContent.length} chars
        </span>
      </div>
    </div>
  );
}

export default CodeDiff;
