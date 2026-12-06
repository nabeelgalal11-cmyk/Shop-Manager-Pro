import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  AlignLeft,
  Link2,
  RotateCw,
  ExternalLink,
} from 'lucide-react';

type TextOp = { type: 'text'; text: string; x: number; y: number; size: number; bold: boolean; color: string; width: number; url?: string };
type RectOp = { type: 'rect'; x: number; y: number; w: number; h: number; color: string };
type Op = TextOp | RectOp;
type Page = { title: string; ops: Op[] };
type Source = { id: string | number; title: string; url: string };
type Layout = { title: string; subtitle: string; width: number; height: number; pages: Page[]; sources: Source[] };

const BASE = import.meta.env.BASE_URL;
const PDF_URL = BASE + 'tekmetric-vs-915motors.pdf';
const S = 4 / 3;
const BASELINE = 0.85; // Arial/Helvetica baseline position within a line-height:1 box

type View = 'pages' | 'text' | 'sources';

function PdfPage({ page, layout, index }: { page: Page; layout: Layout; index: number }) {
  const W = layout.width * S;
  const H = layout.height * S;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  // PDF Helvetica and the browser's Helvetica substitute have slightly
  // different metrics. Match each measured PDF line rather than clipping it.
  const lineScales = useMemo(() => {
    const context = document.createElement('canvas').getContext('2d');
    if (!context) throw new Error('Text measurement is unavailable. Please download the PDF.');
    return page.ops.map(op => {
      if (op.type !== 'text' || !op.text) return 1;
      context.font = `${op.bold ? 700 : 400} ${op.size * S}px Helvetica, Arial, sans-serif`;
      return op.width * S / context.measureText(op.text).width;
    });
  }, [page.ops]);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setScale(Math.min(1, e.contentRect.width / W)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [W]);
  return (
    <div ref={wrapRef} className="w-full" style={{ maxWidth: W }}>
      <div style={{ height: H * scale, width: W * scale }} className="mx-auto">
        <article
          aria-label={`Page ${index + 1}: ${page.title}`}
          data-testid={`page-${index + 1}`}
          className="pdf-page relative overflow-hidden shadow-[0_1px_2px_rgba(23,47,60,.12),0_18px_40px_-18px_rgba(23,47,60,.35)]"
          style={{ width: W, height: H, transform: `scale(${scale})`, transformOrigin: 'top left' }}
        >
          {page.ops.map((op, i) => {
            if (op.type === 'rect')
              return (
                <div
                  key={i}
                  aria-hidden
                  className="absolute"
                  style={{ left: op.x * S, top: op.y * S, width: op.w * S, height: op.h * S, background: op.color }}
                />
              );
            const fs = op.size * S;
            const span = (
              <span
                style={{
                  left: op.x * S,
                  top: op.y * S - fs * BASELINE,
                  fontSize: fs,
                  fontWeight: op.bold ? 700 : 400,
                  color: op.color,
                  transform: `scaleX(${lineScales[i]})`,
                  transformOrigin: 'left center',
                }}
              >
                {op.text}
              </span>
            );
            return op.url ? (
              <a key={i} href={op.url} target="_blank" rel="noreferrer" className="focus-visible:outline-2" data-testid={`link-op-${index}-${i}`}>
                {span}
              </a>
            ) : (
              <span key={i} style={span.props.style}>{op.text}</span>
            );
          })}
        </article>
      </div>
    </div>
  );
}

function ReflowPage({ page, index }: { page: Page; index: number }) {
  // group text ops into lines by baseline, ordered top-to-bottom, left-to-right
  const lines = useMemo(() => {
    const t = page.ops.filter((o): o is TextOp => o.type === 'text');
    const sorted = [...t].sort((a, b) => a.y - b.y || a.x - b.x);
    const out: TextOp[][] = [];
    for (const op of sorted) {
      const last = out[out.length - 1];
      if (last && Math.abs(last[0].y - op.y) < 1.5) last.push(op);
      else out.push([op]);
    }
    return out;
  }, [page]);
  return (
    <section aria-label={`Page ${index + 1}: ${page.title}`} className="page-in mx-auto max-w-2xl rounded-md border border-card-border bg-card px-5 py-6 sm:px-8">
      <p className="font-mono text-[11px] uppercase tracking-[.14em] text-primary">Page {String(index + 1).padStart(2, '0')}</p>
      <h2 className="mt-1 text-xl font-semibold leading-tight">{page.title}</h2>
      <div className="mt-4 space-y-1.5 text-[15px] leading-relaxed">
        {lines.map((line, li) => {
          const big = Math.max(...line.map((o) => o.size));
          const bold = line.every((o) => o.bold);
          return (
            <p key={li} className={big >= 14 ? 'pt-3 text-lg font-semibold' : bold ? 'pt-2 font-semibold' : ''}>
              {line.map((o, oi) => (
                <span key={oi}>
                  {oi > 0 && <span className="text-muted-foreground"> · </span>}
                  {o.url ? (
                    <a href={o.url} target="_blank" rel="noreferrer" className="break-words text-primary underline underline-offset-2">{o.text}</a>
                  ) : (
                    <span style={{ color: o.color === '#FFFFFF' || o.color.toLowerCase() === '#ffffff' ? undefined : o.color }}>{o.text}</span>
                  )}
                </span>
              ))}
            </p>
          );
        })}
      </div>
    </section>
  );
}

export default function Report() {
  const [layout, setLayout] = useState<Layout | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [current, setCurrent] = useState(0);
  const [view, setView] = useState<View>('pages');
  const pageRefs = useRef<(HTMLDivElement | null)[]>([]);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    setLayout(null);
    fetch(BASE + 'report-layout.json')
      .then((r) => {
        if (!r.ok) throw new Error(`The report layout returned HTTP ${r.status}.`);
        return r.json() as Promise<Layout>;
      })
      .then((j) => {
        if (!alive) return;
        if (!Array.isArray(j.pages) || !j.pages.length) throw new Error('The report layout contains no pages.');
        setLayout(j);
      })
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : 'Could not load the report.'));
    return () => {
      alive = false;
    };
  }, [attempt]);

  useEffect(() => {
    if (layout) document.title = `${layout.title} — ${layout.subtitle}`;
  }, [layout]);

  // track visible page in page view
  useEffect(() => {
    if (!layout || view !== 'pages') return;
    const io = new IntersectionObserver(
      (entries) => {
        const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (vis) setCurrent(Number((vis.target as HTMLElement).dataset.index));
      },
      { threshold: [0.25, 0.5, 0.75] },
    );
    pageRefs.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, [layout, view]);

  const go = useCallback(
    (i: number) => {
      if (!layout) return;
      const n = Math.max(0, Math.min(layout.pages.length - 1, i));
      setCurrent(n);
      if (view === 'sources') setView('pages');
      requestAnimationFrame(() => {
        const el = pageRefs.current[n];
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        el?.focus({ preventScroll: true });
      });
    },
    [layout, view],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); go(current + 1); }
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(current - 1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, current]);

  const total = layout?.pages.length ?? 0;

  return (
    <div className="min-h-[100dvh] bg-background text-foreground lg:grid lg:grid-cols-[280px_1fr]">
      <a href="#report-main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground">
        Skip to report
      </a>

      {/* Sidebar */}
      <aside className="hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground lg:sticky lg:top-0 lg:flex lg:h-[100dvh] lg:flex-col">
        <div className="border-b border-sidebar-border px-5 py-5">
          <div className="h-1 w-10 bg-sidebar-primary" />
          <p className="mt-3 font-mono text-[10.5px] uppercase tracking-[.16em] text-sidebar-foreground/60">915motors / product review</p>
          <h1 className="mt-1 text-[17px] font-semibold leading-snug" data-testid="text-report-title">{layout?.title ?? 'Tekmetric vs 915motors'}</h1>
          <p className="mt-1 text-[13px] leading-snug text-sidebar-foreground/70">{layout?.subtitle ?? 'Loading report…'}</p>
        </div>
        <nav aria-label="Report pages" className="flex-1 overflow-y-auto px-2 py-3">
          <ol className="space-y-0.5">
            {(layout?.pages ?? Array.from({ length: 10 }, () => null)).map((p, i) => (
              <li key={i}>
                {p ? (
                  <button
                    onClick={() => go(i)}
                    aria-current={view !== 'sources' && current === i ? 'page' : undefined}
                    data-testid={`button-nav-page-${i + 1}`}
                    className={`group flex w-full items-baseline gap-3 rounded px-3 py-1.5 text-left text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-sidebar-ring ${
                      view !== 'sources' && current === i ? 'bg-sidebar-accent text-sidebar-accent-foreground' : 'text-sidebar-foreground/70 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground'
                    }`}
                  >
                    <span className={`font-mono text-[11px] ${view !== 'sources' && current === i ? 'text-[hsl(182_70%_55%)]' : 'text-sidebar-foreground/40'}`}>{String(i + 1).padStart(2, '0')}</span>
                    <span className="leading-snug">{p.title}</span>
                  </button>
                ) : (
                  <div className="skel mx-3 my-2 h-3 rounded bg-sidebar-accent" />
                )}
              </li>
            ))}
          </ol>
        </nav>
        <div className="space-y-2 border-t border-sidebar-border p-4">
          <button
            onClick={() => setView('sources')}
            disabled={!layout}
            data-testid="button-sources-index"
            className={`flex w-full items-center gap-2 rounded px-3 py-2 text-[13px] transition-colors disabled:opacity-40 ${view === 'sources' ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent/60'}`}
          >
            <Link2 className="h-4 w-4" /> Sources index {layout && <span className="ml-auto font-mono text-[11px] text-sidebar-foreground/50">{layout.sources.length}</span>}
          </button>
          <a
            href={PDF_URL}
            download
            data-testid="link-download-pdf"
            className="flex w-full items-center justify-center gap-2 rounded bg-sidebar-primary px-3 py-2.5 text-[13px] font-semibold text-sidebar-primary-foreground transition-transform hover:-translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sidebar-ring"
          >
            <Download className="h-4 w-4" /> Download PDF
          </a>
        </div>
      </aside>

      <div className="min-w-0">
        {/* Toolbar */}
        <header className="sticky top-0 z-20 border-b border-border bg-background/90 backdrop-blur">
          <div className="flex flex-wrap items-center gap-2 px-3 py-2 sm:px-5">
            <div className="min-w-0 flex-1 lg:hidden">
              <p className="truncate text-sm font-semibold">{layout?.title ?? 'Tekmetric vs 915motors'}</p>
            </div>
            <div role="radiogroup" aria-label="Reading mode" className="flex rounded-md border border-border bg-card p-0.5">
              {([
                ['pages', 'Pages', FileText],
                ['text', 'Text', AlignLeft],
                ['sources', 'Sources', Link2],
              ] as const).map(([v, label, Icon]) => (
                <button
                  key={v}
                  role="radio"
                  aria-checked={view === v}
                  onClick={() => setView(v)}
                  data-testid={`button-view-${v}`}
                  className={`flex items-center gap-1.5 rounded px-2.5 py-1.5 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-ring ${view === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  <Icon className="h-3.5 w-3.5" /> {label}
                </button>
              ))}
            </div>
            {view !== 'sources' && (
              <div className="flex items-center gap-1">
                <button onClick={() => go(current - 1)} disabled={!layout || current === 0} aria-label="Previous page" data-testid="button-prev-page" className="rounded p-1.5 hover:bg-muted disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-ring">
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <label className="flex items-center gap-1.5 font-mono text-[12px] text-muted-foreground">
                  <span className="sr-only">Jump to page</span>
                  <select
                    value={current}
                    disabled={!layout}
                    onChange={(e) => go(Number(e.target.value))}
                    data-testid="select-page"
                    className="max-w-[9rem] rounded border border-input bg-card px-1.5 py-1 text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    {layout?.pages.map((p, i) => (
                      <option key={i} value={i}>{i + 1} · {p.title}</option>
                    ))}
                  </select>
                  <span data-testid="text-page-count">/ {total || '–'}</span>
                </label>
                <button onClick={() => go(current + 1)} disabled={!layout || current >= total - 1} aria-label="Next page" data-testid="button-next-page" className="rounded p-1.5 hover:bg-muted disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-ring">
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            )}
            <a href={PDF_URL} download data-testid="link-download-pdf-toolbar" className="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-[13px] font-semibold text-primary-foreground lg:hidden">
              <Download className="h-3.5 w-3.5" /> PDF
            </a>
          </div>
          {layout && view !== 'sources' && (
            <div className="h-0.5 bg-muted" aria-hidden>
              <div className="h-full origin-left bg-accent transition-transform duration-300" style={{ transform: `scaleX(${(current + 1) / total})` }} />
            </div>
          )}
        </header>

        <main id="report-main" ref={mainRef} className="px-3 py-6 sm:px-6 sm:py-8">
          {error ? (
            <div role="alert" className="mx-auto mt-10 max-w-md rounded-md border border-card-border bg-card p-6" data-testid="status-error">
              <p className="font-mono text-[11px] uppercase tracking-[.14em] text-destructive">Report unavailable</p>
              <h2 className="mt-1 text-lg font-semibold">The page layout could not be loaded.</h2>
              <p className="mt-2 text-sm text-muted-foreground">{error} The PDF itself may still be available.</p>
              <div className="mt-4 flex gap-2">
                <button onClick={() => setAttempt((a) => a + 1)} data-testid="button-retry" className="flex items-center gap-1.5 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground">
                  <RotateCw className="h-4 w-4" /> Try again
                </button>
                <a href={PDF_URL} download className="flex items-center gap-1.5 rounded-md border border-border px-3 py-2 text-sm">
                  <Download className="h-4 w-4" /> Download PDF
                </a>
              </div>
            </div>
          ) : !layout ? (
            <div aria-busy="true" aria-live="polite" className="mx-auto flex max-w-[816px] flex-col gap-4" data-testid="status-loading">
              <span className="sr-only">Loading report pages…</span>
              <div className="skel aspect-[612/792] w-full bg-card p-[6%]">
                <div className="h-2 w-full bg-primary/30" />
                <div className="mt-[8%] h-3 w-1/3 bg-muted" />
                <div className="mt-4 h-7 w-2/3 bg-muted" />
                <div className="mt-6 space-y-3">{[90, 82, 95, 70, 88, 60].map((w, i) => <div key={i} className="h-2.5 bg-muted" style={{ width: `${w}%` }} />)}</div>
              </div>
            </div>
          ) : view === 'pages' ? (
            <div className="flex flex-col items-center gap-6 sm:gap-10">
              <p className="max-w-[816px] text-center text-[12.5px] text-muted-foreground">
                Exact page previews of the PDF. Text is selectable and source links open in a new tab. Use ← → to move between pages.
              </p>
              {layout.pages.map((p, i) => (
                <div
                  key={i}
                  ref={(el) => { pageRefs.current[i] = el; }}
                  data-index={i}
                  tabIndex={-1}
                  className="page-in flex w-full scroll-mt-20 flex-col items-center outline-none"
                  style={{ animationDelay: `${Math.min(i, 3) * 60}ms` }}
                >
                  <PdfPage page={p} layout={layout} index={i} />
                  <p className="mt-2 font-mono text-[11px] text-muted-foreground">{i + 1} / {total} · {p.title}</p>
                </div>
              ))}
            </div>
          ) : view === 'text' ? (
            <div className="flex flex-col gap-5">
              <p className="mx-auto max-w-2xl text-[12.5px] text-muted-foreground">Reflowed text for small screens and screen readers. Wording is identical to the PDF; table cells on a line are separated by dots.</p>
              {layout.pages.map((p, i) => (
                <div key={i} ref={(el) => { pageRefs.current[i] = el; }} data-index={i} tabIndex={-1} className="scroll-mt-20 outline-none">
                  <ReflowPage page={p} index={i} />
                </div>
              ))}
            </div>
          ) : (
            <section aria-labelledby="sources-h" className="page-in mx-auto max-w-3xl">
              <p className="font-mono text-[11px] uppercase tracking-[.14em] text-primary">Evidence</p>
              <h2 id="sources-h" className="mt-1 text-2xl font-semibold">Sources index</h2>
              <p className="mt-1 text-sm text-muted-foreground">Every external source cited in the report. Check the claim against the original before paying for anything.</p>
              <ol className="mt-6 divide-y divide-border border-y border-border">
                {layout.sources.map((s, i) => (
                  <li key={s.id} data-testid={`row-source-${s.id}`}>
                    <a href={s.url} target="_blank" rel="noreferrer" className="group grid grid-cols-[2.5rem_1fr_auto] items-baseline gap-3 py-3 hover:bg-card focus-visible:outline-2 focus-visible:outline-ring">
                      <span className="pl-2 font-mono text-[12px] text-accent">{typeof s.id === 'number' ? `[${s.id}]` : String(s.id) || i + 1}</span>
                      <span className="min-w-0">
                        <span className="block text-[14.5px] font-medium group-hover:text-primary">{s.title}</span>
                        <span className="block truncate font-mono text-[11.5px] text-muted-foreground">{s.url}</span>
                      </span>
                      <ExternalLink className="mr-2 h-3.5 w-3.5 text-muted-foreground group-hover:text-primary" aria-hidden />
                    </a>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
