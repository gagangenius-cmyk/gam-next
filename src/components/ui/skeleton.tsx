import type { HTMLAttributes } from 'react';

/**
 * Loading placeholders. Server-safe (no hooks), so they work in route
 * `loading.tsx` files, in `next/dynamic` fallbacks and in client pages while a
 * query is pending. Every block is aria-hidden; the wrappers announce "Loading".
 */

function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(' ');
}

export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden className={cx('animate-pulse rounded-md bg-gray-200/80', className)} {...props} />;
}

/** Inline placeholder (a <span>), safe inside <p>, headings and table cells. */
export function SkeletonText({ className }: { className?: string }) {
  return <span aria-hidden className={cx('inline-block h-4 w-16 animate-pulse rounded bg-gray-200/80 align-middle', className)} />;
}

function LoadingRegion({ label = 'Loading', className, children }: { label?: string; className?: string; children: React.ReactNode }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className={className}>
      <span className="sr-only">{label}…</span>
      {children}
    </div>
  );
}

/** Small inline spinner for buttons and tight spaces. */
export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cx('inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent align-[-0.125em]', className)}
    />
  );
}

/** Page title + subtitle + action button placeholder. */
export function PageHeaderSkeleton({ actions = 1 }: { actions?: number }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="space-y-2">
        <Skeleton className="h-7 w-56" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <div className="flex gap-2">
        {Array.from({ length: actions }, (_, i) => <Skeleton key={i} className="h-9 w-28" />)}
      </div>
    </div>
  );
}

/** Row of KPI / stat cards. */
export function StatCardsSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="mt-3 h-8 w-20" />
          <Skeleton className="mt-2 h-3 w-32" />
        </div>
      ))}
    </div>
  );
}

/** Table body rows only, for use inside an existing <tbody>. */
export function TableRowsSkeleton({ rows = 8, columns = 6 }: { rows?: number; columns?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, r) => (
        <tr key={r} aria-hidden className="border-b border-gray-100">
          {Array.from({ length: columns }, (_, c) => (
            <td key={c} className="px-4 py-3">
              <Skeleton className={cx('h-4', c === 0 ? 'w-32' : c % 3 === 0 ? 'w-16' : 'w-24')} />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

/** Whole table card: toolbar, header and rows. */
export function TableSkeleton({ rows = 8, columns = 6, toolbar = true, label }: { rows?: number; columns?: number; toolbar?: boolean; label?: string }) {
  return (
    <LoadingRegion label={label} className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
      {toolbar && (
        <div className="flex flex-wrap items-center gap-3 border-b border-gray-100 p-4">
          <Skeleton className="h-9 w-64 max-w-full" />
          <Skeleton className="h-9 w-32" />
          <Skeleton className="h-9 w-32" />
        </div>
      )}
      <table className="w-full">
        <thead>
          <tr className="border-b border-gray-200 bg-gray-50">
            {Array.from({ length: columns }, (_, c) => (
              <th key={c} className="px-4 py-3 text-left"><Skeleton className="h-3 w-20" /></th>
            ))}
          </tr>
        </thead>
        <tbody>
          <TableRowsSkeleton rows={rows} columns={columns} />
        </tbody>
      </table>
    </LoadingRegion>
  );
}

/** Stacked list rows (avatar-less), for side panels and "recent items" lists. */
export function ListSkeleton({ rows = 5, label }: { rows?: number; label?: string }) {
  return (
    <LoadingRegion label={label} className="divide-y divide-gray-50">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-3 w-3/5" />
          </div>
          <Skeleton className="h-5 w-16 rounded-full" />
        </div>
      ))}
    </LoadingRegion>
  );
}

/** Grid of content cards. */
export function CardGridSkeleton({ count = 6, label }: { count?: number; label?: string }) {
  return (
    <LoadingRegion label={label} className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-3 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-3">
            <Skeleton className="h-10 w-10 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </div>
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-5/6" />
        </div>
      ))}
    </LoadingRegion>
  );
}

/** Labelled form fields. */
export function FormSkeleton({ fields = 6, label }: { fields?: number; label?: string }) {
  return (
    <LoadingRegion label={label} className="space-y-5 rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        {Array.from({ length: fields }, (_, i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="h-3 w-28" />
            <Skeleton className="h-10 w-full" />
          </div>
        ))}
      </div>
      <div className="flex justify-end gap-2">
        <Skeleton className="h-10 w-24" />
        <Skeleton className="h-10 w-32" />
      </div>
    </LoadingRegion>
  );
}

/** Chart placeholder. */
export function ChartSkeleton({ height = 'h-72', label }: { height?: string; label?: string }) {
  return (
    <LoadingRegion label={label} className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <Skeleton className="h-5 w-40" />
      <div className={cx('mt-4 flex items-end gap-2', height)}>
        {[40, 65, 50, 80, 35, 70, 55, 90, 45, 60, 75, 50].map((h, i) => (
          <Skeleton key={i} className="flex-1 rounded-b-none" style={{ height: `${h}%` }} />
        ))}
      </div>
    </LoadingRegion>
  );
}

/** Detail / profile page: header block, tabs and two content columns. */
export function DetailSkeleton({ label }: { label?: string }) {
  return (
    <LoadingRegion label={label} className="space-y-6">
      <div className="flex items-center gap-4 rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
        <Skeleton className="h-16 w-16 rounded-full" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-6 w-56" />
          <Skeleton className="h-4 w-72 max-w-full" />
        </div>
        <Skeleton className="h-9 w-28" />
      </div>
      <div className="flex gap-2">
        {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-9 w-24" />)}
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-3 rounded-xl border border-gray-200 bg-white p-6 shadow-sm lg:col-span-2">
          {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-4 w-full" />)}
        </div>
        <div className="space-y-3 rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
          {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-4 w-full" />)}
        </div>
      </div>
    </LoadingRegion>
  );
}

/** Default route-level skeleton: header + table. */
export function PageSkeleton({ variant = 'table', label }: { variant?: 'table' | 'cards' | 'form' | 'detail' | 'dashboard'; label?: string }) {
  return (
    <div className="space-y-6 p-4 sm:p-6">
      {variant !== 'detail' && <PageHeaderSkeleton />}
      {variant === 'table' && <TableSkeleton label={label} />}
      {variant === 'cards' && <CardGridSkeleton label={label} />}
      {variant === 'form' && <FormSkeleton label={label} />}
      {variant === 'detail' && <DetailSkeleton label={label} />}
      {variant === 'dashboard' && (
        <LoadingRegion label={label} className="space-y-6">
          <StatCardsSkeleton />
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <ChartSkeleton />
            <ChartSkeleton />
          </div>
          <TableSkeleton rows={5} toolbar={false} />
        </LoadingRegion>
      )}
    </div>
  );
}

/** Centered loader for small panels, modals and drawers. */
export function PanelLoader({ label = 'Loading', className }: { label?: string; className?: string }) {
  return (
    <LoadingRegion label={label} className={cx('flex items-center justify-center gap-2 py-10 text-sm text-gray-500', className)}>
      <Spinner className="h-5 w-5 text-blue-600" />
      <span aria-hidden>{label}…</span>
    </LoadingRegion>
  );
}
