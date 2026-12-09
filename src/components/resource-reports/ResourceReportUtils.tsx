"use client";

import React from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  FileWarning,
  Info,
  Loader2,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type {
  ReportPagination,
  ReportScopeLevel,
  ReportWindowMeta,
  RolePopulation,
  TrainingStatusMeta,
} from '@/types/resourceReports';

export function fmtNum(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
  return Number(val).toFixed(digits);
}

export function fmtPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return 'N/A';
  return `${Number(val).toFixed(1)}%`;
}

export function fmtInt(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return '0';
  return String(Math.round(Number(val)));
}

export function RemainingBidCell({ value, className }: { value: number | null | undefined; className?: string }) {
  const num = Number(value ?? 0);
  const isNegative = num < 0;
  return (
    <span
      className={cn(
        'font-mono font-semibold tabular-nums',
        isNegative
          ? 'text-red-400 bg-red-950/60 border border-red-700/60 px-2 py-0.5 rounded'
          : 'text-emerald-400',
        className
      )}
    >
      {fmtNum(num)}
    </span>
  );
}

export function OverUtilIndicator({
  isOverUtilized,
  remainingBid,
  label,
}: {
  isOverUtilized?: boolean;
  remainingBid?: number;
  label?: string;
}) {
  const over = isOverUtilized ?? Number(remainingBid ?? 0) < 0;
  if (over) {
    return (
      <Badge variant="outline" className="bg-red-950/70 text-red-300 border-red-700/60 text-[10px] font-bold">
        {label || 'OVER-UTILIZED'}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="bg-emerald-950/40 text-emerald-300 border-emerald-700/40 text-[10px] font-semibold">
      {label === 'OVER_UTILIZED' ? 'WITHIN BID' : label || 'WITHIN BID'}
    </Badge>
  );
}

export function SortableTh({
  label,
  sortKey,
  activeSortKey,
  sortDir,
  onSort,
  align = 'left',
  className,
}: {
  label: string;
  sortKey: string;
  activeSortKey: string;
  sortDir: 'asc' | 'desc';
  onSort: (key: string) => void;
  align?: 'left' | 'right' | 'center';
  className?: string;
}) {
  const active = activeSortKey === sortKey;
  return (
    <th
      className={cn(
        'h-10 px-3 text-[11px] font-bold uppercase tracking-wider text-muted-foreground select-none cursor-pointer hover:text-white transition-colors whitespace-nowrap',
        align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left',
        active && 'text-white',
        className
      )}
      onClick={() => onSort(sortKey)}
    >
      <span className={cn('inline-flex items-center gap-1', align === 'right' && 'flex-row-reverse')}>
        <span>{label}</span>
        {active ? (
          sortDir === 'asc' ? (
            <ArrowUp className="w-3 h-3 text-crimson" />
          ) : (
            <ArrowDown className="w-3 h-3 text-crimson" />
          )
        ) : (
          <ArrowUpDown className="w-3 h-3 opacity-40" />
        )}
      </span>
    </th>
  );
}

export function ReportWindowBanner({
  windowMeta,
  scope,
  rolePopulation,
  training,
  extraNote,
}: {
  windowMeta?: ReportWindowMeta | null;
  scope?: ReportScopeLevel;
  rolePopulation?: RolePopulation;
  training?: TrainingStatusMeta | null;
  extraNote?: string;
}) {
  if (!windowMeta && !training && !extraNote) return null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {windowMeta && (
          <Badge variant="outline" className="bg-sidebar border-sidebar-border text-zinc-200 gap-1.5 py-1">
            <CalendarClock className="w-3.5 h-3.5 text-crimson" />
            <span>
              Availability Window: <strong>{windowMeta.availStart}</strong> to <strong>{windowMeta.availEnd}</strong>
            </span>
            <span className="text-muted-foreground">|</span>
            <span className="uppercase font-bold text-amber-300">
              {windowMeta.availabilityMode === 'full_month' ? 'FULL MONTH' : 'MTD'}
            </span>
            {windowMeta.isTruncatedToMtd && (
              <span className="text-muted-foreground">(capped at {windowMeta.asOfDate})</span>
            )}
          </Badge>
        )}

        {rolePopulation && (
          <Badge variant="outline" className="bg-sidebar border-sidebar-border text-zinc-200 gap-1.5 py-1">
            <Users className="w-3.5 h-3.5 text-blue-400" />
            <span>
              Population:{' '}
              <strong>{rolePopulation === 'artists_and_leads' ? 'Artists + Leads' : 'Artists Only'}</strong>
            </span>
          </Badge>
        )}

        {scope && (
          <Badge variant="outline" className="bg-sidebar border-sidebar-border text-zinc-300 py-1 uppercase text-[10px]">
            Scope: {scope}
          </Badge>
        )}

        {training && (
          <Badge
            variant="outline"
            className="bg-amber-950/30 border-amber-700/40 text-amber-200 gap-1.5 py-1"
            title={training.note}
          >
            <Info className="w-3.5 h-3.5 text-amber-400" />
            <span>Training: {training.status || 'NOT_TRACKED'}</span>
          </Badge>
        )}
      </div>

      {windowMeta?.includesFutureDays && (
        <div className="flex items-start gap-2.5 rounded-md border border-amber-600/50 bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <strong>Full Month / Future Capacity Included:</strong> Availability spans through{' '}
            <span className="font-mono">{windowMeta.availEnd}</span>, which includes future working days beyond{' '}
            <span className="font-mono">{windowMeta.asOfDate}</span>. Switch Availability Mode to <strong>MTD</strong>{' '}
            to compare actuals strictly against month-to-date capacity.
          </div>
        </div>
      )}

      {extraNote && (
        <div className="flex items-start gap-2 rounded-md border border-sidebar-border bg-sidebar/60 px-3 py-2 text-xs text-muted-foreground">
          <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
          <span>{extraNote}</span>
        </div>
      )}
    </div>
  );
}

export function ServerPaginationBar({
  pagination,
  onPageChange,
  onPageSizeChange,
  itemLabel = 'records',
}: {
  pagination?: ReportPagination;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: number) => void;
  itemLabel?: string;
}) {
  if (!pagination) return null;
  const { page, pageSize, totalRecords, totalPages } = pagination;
  const startIdx = totalRecords === 0 ? 0 : (page - 1) * pageSize + 1;
  const endIdx = Math.min(page * pageSize, totalRecords);

  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-sidebar-border/50 text-xs text-muted-foreground">
      <div>
        Showing <span className="text-white font-semibold">{startIdx}</span>–
        <span className="text-white font-semibold">{endIdx}</span> of{' '}
        <span className="text-white font-semibold">{totalRecords}</span> {itemLabel}
      </div>

      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2">
          <span>Rows:</span>
          <Select value={String(pageSize)} onValueChange={(v) => onPageSizeChange(Number(v))}>
            <SelectTrigger className="h-8 w-[76px] bg-sidebar border-sidebar-border text-xs text-white">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="bg-card border-sidebar-border text-white text-xs">
              <SelectItem value="25">25</SelectItem>
              <SelectItem value="50">50</SelectItem>
              <SelectItem value="100">100</SelectItem>
              <SelectItem value="200">200</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="sm"
            className="h-8 px-2 border-sidebar-border bg-sidebar"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <span className="px-2 text-white font-medium">
            Page {page} / {Math.max(1, totalPages)}
          </span>
          <Button
            variant="outline"
            size="sm"
            className="h-8 px-2 border-sidebar-border bg-sidebar"
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
          >
            <ChevronRight className="w-4 h-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}

export function LoadingReportState({ label = 'Loading report data...' }: { label?: string }) {
  return (
    <Card className="bg-card/80 border-sidebar-border">
      <CardContent className="py-16 flex flex-col items-center justify-center gap-3 text-muted-foreground">
        <Loader2 className="w-8 h-8 animate-spin text-crimson" />
        <p className="text-sm">{label}</p>
      </CardContent>
    </Card>
  );
}

export function EmptyReportState({ title = 'No matching records found', description }: { title?: string; description?: string }) {
  return (
    <Card className="bg-card/80 border-sidebar-border">
      <CardContent className="py-14 flex flex-col items-center justify-center gap-2 text-center">
        <FileWarning className="w-9 h-9 text-muted-foreground/60" />
        <h3 className="text-base font-semibold text-white">{title}</h3>
        <p className="text-xs text-muted-foreground max-w-md">
          {description || 'Adjust the date window, department, project, or search filters and click Apply Filters.'}
        </p>
      </CardContent>
    </Card>
  );
}

export function ReportErrorAlert({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const isForbidden = /forbidden|permission|authorized/i.test(message);
  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-red-700/60 bg-red-950/50 p-4 text-sm text-red-200">
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
        <div>
          <p className="font-semibold text-red-100">{isForbidden ? 'Access Restricted' : 'Report Error'}</p>
          <p className="text-xs text-red-200/90 mt-0.5">{message}</p>
        </div>
      </div>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry} className="border-red-700/60 bg-red-950/80 text-xs hover:bg-red-900">
          Retry
        </Button>
      )}
    </div>
  );
}
