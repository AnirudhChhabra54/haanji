import { ChevronDown, CircleCheck, CircleX, Loader2, ShieldAlert, TriangleAlert } from 'lucide-react';
import type { TraceView } from '@/lib/trace-view';

const OUTCOMES = {
  running: { label: 'Running', icon: Loader2, style: 'bg-husk text-walnut' },
  allowed: { label: 'Allowed', icon: CircleCheck, style: 'bg-cardamom-wash text-cardamom' },
  warning: { label: 'Warning', icon: TriangleAlert, style: 'bg-saffron-wash text-saffron-ink' },
  blocked: { label: 'Blocked', icon: ShieldAlert, style: 'bg-chili-wash text-chili' },
  failed: { label: 'Failed', icon: CircleX, style: 'bg-husk text-ink' },
};

/** One tool call. Guard blocks show their reason without opening the card. */
export function TraceCard({ trace }: { trace: TraceView }) {
  const { label, icon: Icon, style } = OUTCOMES[trace.outcome];
  const args = JSON.stringify(trace.args ?? {});
  return (
    <details className="group rounded-lg border border-line bg-white text-sm">
      <summary className="flex list-none flex-wrap items-center gap-2 px-3 py-2 [&::-webkit-details-marker]:hidden">
        <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-semibold ${style}`}>
          <Icon aria-hidden className={`size-3.5 ${trace.outcome === 'running' ? 'animate-spin' : ''}`} />
          {label}
        </span>
        <span className="font-mono text-[13px]">{trace.toolName}</span>
        {trace.code && <span className="font-mono text-xs text-chili">{trace.code}</span>}
        <span className="ml-auto flex items-center gap-1 text-xs text-walnut tabular-nums">
          {trace.durationMs !== undefined && `${Math.round(trace.durationMs)} ms`}
          <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" />
        </span>
        {trace.message && <span className="w-full text-walnut">{trace.message}</span>}
        {trace.warnings.length > 0 && (
          <span className="w-full text-saffron-ink">
            {trace.warnings[0]!.message}
            {trace.warnings.length > 1 && ` And ${trace.warnings.length - 1} more.`}
          </span>
        )}
      </summary>
      <div className="space-y-2 border-t border-line px-3 py-2">
        <p className="font-mono text-xs break-all">
          <span className="text-walnut">Arguments </span>
          {args}
        </p>
        {trace.warnings.map((w, i) => (
          <p key={i} className="text-xs"><span className="font-mono">{w.code}</span> {w.message}</p>
        ))}
        {trace.remediation && <p className="text-xs">{trace.remediation}</p>}
        {trace.result && (
          <pre className="max-h-60 overflow-auto rounded bg-canvas p-2 font-mono text-[11px] leading-relaxed">
            {trace.result}
          </pre>
        )}
        <p className="text-xs text-walnut">
          Ran on the same MCP tools and guard rules as <span className="font-mono">/mcp</span>, inside this server.
        </p>
      </div>
    </details>
  );
}
