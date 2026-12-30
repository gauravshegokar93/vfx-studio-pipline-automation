"use client";

import React, { useMemo, useState } from 'react';
import { Calendar, FileSpreadsheet, Layers, Loader2, RotateCcw, Search, UserCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { resourceReportService } from '@/services/resourceReportService';
import {
  EmptyReportState,
  LoadingReportState,
  ReportErrorAlert,
  SortableTh,
  fmtNum,
} from '../ResourceReportUtils';
import type {
  ArtistEfficiencyItem,
  ArtistEfficiencyResponse,
  ReportScopeLevel,
  ResourceReportFilterOptions,
  ResourceReportFilterState,
} from '@/types/resourceReports';

interface Props {
  data: ArtistEfficiencyResponse | null;
  loading: boolean;
  error: string | null;
  filters: ResourceReportFilterState;
  filterOptions: ResourceReportFilterOptions | null;
  scope: ReportScopeLevel;
  authorizedDepartmentId: number | null;
  onUpdateFilters: (patch: Partial<ResourceReportFilterState>) => void;
  onClearFilters: () => void;
  onRetry: () => void;
  onExportError: (msg: string | null) => void;
}

const EXCEL_DEPTS = ['CG', 'Comp', 'Paint', 'Roto'];

export function ArtistEfficiencyView({
  data,
  loading,
  error,
  filters,
  filterOptions,
  scope,
  authorizedDepartmentId,
  onUpdateFilters,
  onClearFilters,
  onRetry,
  onExportError,
}: Props) {
  const [sortKey, setSortKey] = useState<string>('artistName');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [exporting, setExporting] = useState(false);

  const isDepartmentLocked = scope !== 'studio' && authorizedDepartmentId !== null;
  const isArtistLocked = scope === 'self';

  const departmentOptions = useMemo(() => {
    const allDepts = filterOptions?.departments || [];
    const ordered = EXCEL_DEPTS
      .map((name) => allDepts.find((d) => d.departmentName.toLowerCase() === name.toLowerCase()))
      .filter((d): d is NonNullable<typeof d> => Boolean(d));
    if (ordered.length > 0) return ordered;
    return allDepts;
  }, [filterOptions?.departments]);

  const dateMode: 'all' | 'single' | 'range' = useMemo(() => {
    if (filters.dateRange === 'custom' && filters.startDate && filters.endDate) {
      return filters.startDate === filters.endDate ? 'single' : 'range';
    }
    return 'all';
  }, [filters.dateRange, filters.startDate, filters.endDate]);

  const handleDateModeChange = (mode: 'all' | 'single' | 'range') => {
    if (mode === 'all') {
      onUpdateFilters({ dateRange: 'all', startDate: '', endDate: '', month: 'all', year: 'all' });
      return;
    }
    const todayYmd = new Date().toISOString().slice(0, 10);
    if (mode === 'single') {
      const target = filters.startDate || todayYmd;
      onUpdateFilters({ dateRange: 'custom', startDate: target, endDate: target, month: 'all', year: 'all' });
      return;
    }
    const from = filters.startDate || `${todayYmd.slice(0, 7)}-01`;
    const to = filters.endDate && filters.endDate >= from ? filters.endDate : todayYmd;
    onUpdateFilters({ dateRange: 'custom', startDate: from, endDate: to, month: 'all', year: 'all' });
  };

  const handleSort = (key: string) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir(key === 'artistName' ? 'asc' : 'desc');
    }
  };

  const sortedItems = useMemo<ArtistEfficiencyItem[]>(() => {
    const arr = [...(data?.items || [])];
    arr.sort((a: any, b: any) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      const factor = sortDir === 'asc' ? 1 : -1;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * factor;
      return String(av).localeCompare(String(bv)) * factor;
    });
    return arr;
  }, [data?.items, sortKey, sortDir]);

  const handleExportExcel = async () => {
    setExporting(true);
    onExportError(null);
    try {
      await resourceReportService.downloadExport('artist-efficiency', 'xlsx', filters, filterOptions);
    } catch (err: any) {
      onExportError(err?.message || 'Failed to export Artist Efficiency Excel.');
    } finally {
      setExporting(false);
    }
  };

  const hasActiveFilters =
    (!isDepartmentLocked && filters.departmentId !== 'all') ||
    filters.leadId !== 'all' ||
    filters.dateRange !== 'all' ||
    filters.search.trim() !== '';

  const g = data?.grandTotal;

  const fmtEff = (val: number | null | undefined) => {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return 'N/A';
    return `${Number(val).toFixed(2)}%`;
  };

  const fmtLeaves = (val: number | null | undefined) => {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return 'N/A';
    const n = Math.round(Number(val) * 100) / 100;
    return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '');
  };

  const fmtDaily = (val: number | null | undefined) => {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
    const n = Math.round(Number(val) * 100) / 100;
    return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '');
  };

  return (
    <div className="space-y-4">
      {/* Dedicated Filter Bar matching Excel Reference */}
      <Card className="bg-card/85 border-sidebar-border shadow-lg">
        <CardContent className="p-3.5">
          <div className="flex flex-wrap items-end gap-3 justify-between">
            <div className="flex flex-wrap items-end gap-3 flex-1 min-w-0">
              {/* Department Filter: All / CG / Comp / Paint / Roto */}
              <div className="space-y-1 w-44">
                <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                  <Layers className="w-3 h-3" /> Department {isDepartmentLocked && '(Locked)'}
                </label>
                <Select
                  value={isDepartmentLocked ? String(authorizedDepartmentId) : filters.departmentId}
                  disabled={isDepartmentLocked}
                  onValueChange={(val) => onUpdateFilters({ departmentId: val, stageId: 'all' })}
                >
                  <SelectTrigger className="h-9 text-xs bg-sidebar border-sidebar-border text-white" data-testid="ae-dept-filter">
                    <SelectValue placeholder="All" />
                  </SelectTrigger>
                  <SelectContent className="bg-card border-sidebar-border text-white text-xs">
                    {!isDepartmentLocked && <SelectItem value="all">All</SelectItem>}
                    {departmentOptions.map((d) => (
                      <SelectItem key={d.id} value={String(d.id)}>
                        {d.departmentName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Lead Filter: All / individual authorized Team Leads */}
              <div className="space-y-1 w-48">
                <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                  <UserCheck className="w-3 h-3" /> Lead
                </label>
                <Select
                  value={filters.leadId}
                  disabled={isArtistLocked}
                  onValueChange={(val) => onUpdateFilters({ leadId: val })}
                >
                  <SelectTrigger className="h-9 text-xs bg-sidebar border-sidebar-border text-white" data-testid="ae-lead-filter">
                    <SelectValue placeholder="All" />
                  </SelectTrigger>
                  <SelectContent className="bg-card border-sidebar-border text-white text-xs max-h-64">
                    <SelectItem value="all">All</SelectItem>
                    {(filterOptions?.leads || []).map((l) => (
                      <SelectItem key={l.id} value={String(l.id)}>
                        {l.fullName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Date Filter: All Dates / Specific Date / Custom Range */}
              <div className="space-y-1">
                <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                  <Calendar className="w-3 h-3" /> Date Filter
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <Select value={dateMode} onValueChange={(v) => handleDateModeChange(v as 'all' | 'single' | 'range')}>
                    <SelectTrigger className="h-9 w-36 text-xs bg-sidebar border-sidebar-border text-white" data-testid="ae-date-mode">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-card border-sidebar-border text-white text-xs">
                      <SelectItem value="all">All Dates</SelectItem>
                      <SelectItem value="single">Specific Date</SelectItem>
                      <SelectItem value="range">Custom Range</SelectItem>
                    </SelectContent>
                  </Select>

                  {dateMode === 'single' && (
                    <Input
                      type="date"
                      aria-label="Specific Date"
                      data-testid="ae-single-date"
                      value={filters.startDate}
                      onChange={(e) => {
                        const d = e.target.value;
                        if (d) onUpdateFilters({ dateRange: 'custom', startDate: d, endDate: d, month: 'all', year: 'all' });
                      }}
                      className="h-9 w-38 text-xs bg-sidebar border-sidebar-border text-white"
                    />
                  )}

                  {dateMode === 'range' && (
                    <div className="flex items-center gap-1.5">
                      <Input
                        type="date"
                        aria-label="From Date"
                        data-testid="ae-start-date"
                        value={filters.startDate}
                        onChange={(e) => {
                          const s = e.target.value;
                          const end = filters.endDate && filters.endDate >= s ? filters.endDate : s;
                          if (s) onUpdateFilters({ dateRange: 'custom', startDate: s, endDate: end, month: 'all', year: 'all' });
                        }}
                        className="h-9 w-36 text-xs bg-sidebar border-sidebar-border text-white"
                      />
                      <span className="text-xs text-muted-foreground">to</span>
                      <Input
                        type="date"
                        aria-label="To Date"
                        data-testid="ae-end-date"
                        value={filters.endDate}
                        onChange={(e) => {
                          const end = e.target.value;
                          const s = filters.startDate && filters.startDate <= end ? filters.startDate : end;
                          if (end) onUpdateFilters({ dateRange: 'custom', startDate: s, endDate: end, month: 'all', year: 'all' });
                        }}
                        className="h-9 w-36 text-xs bg-sidebar border-sidebar-border text-white"
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Search Artist by Name */}
              <div className="space-y-1 flex-1 min-w-[180px] max-w-xs">
                <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Search Artist
                </label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
                  <Input
                    value={filters.search}
                    onChange={(e) => onUpdateFilters({ search: e.target.value })}
                    placeholder="Search artist by name..."
                    data-testid="ae-artist-search"
                    className="h-9 pl-8 text-xs bg-sidebar border-sidebar-border text-white"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {hasActiveFilters && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onClearFilters}
                  disabled={loading}
                  className="h-9 text-xs border-sidebar-border bg-sidebar hover:bg-sidebar-accent gap-1.5"
                  data-testid="ae-clear-filters"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Clear
                </Button>
              )}

              <Button
                type="button"
                size="sm"
                onClick={handleExportExcel}
                disabled={loading || exporting || sortedItems.length === 0}
                className="h-9 text-xs bg-emerald-700 hover:bg-emerald-600 text-white font-semibold gap-1.5"
                data-testid="ae-export-excel"
              >
                {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
                Export to Excel
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Report Body */}
      {loading ? (
        <LoadingReportState label="Loading Artist Efficiency report..." />
      ) : error ? (
        <ReportErrorAlert message={error} onRetry={onRetry} />
      ) : !data || sortedItems.length === 0 ? (
        <EmptyReportState description="Adjust Department, Lead, Date Range, or Artist search filters." />
      ) : (
        <Card className="bg-card/90 border-sidebar-border shadow-xl">
          <CardContent className="p-4 space-y-3">
            <div
              className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground bg-sidebar/60 border border-sidebar-border/70 rounded px-3 py-1.5"
              data-testid="ae-reporting-window"
            >
              <span>
                <strong className="text-zinc-200">Reporting Window:</strong>{' '}
                {data.window.availStart} to {data.window.availEnd}{' '}
                {data.window.isExplicitRange ? '(Selected Range)' : '(All Dates — studio data span)'} ·{' '}
                <strong className="text-zinc-200">
                  {data.window.studioWorkingDays ?? g?.workingDays ?? '—'} Mon–Sat Working Days
                </strong>{' '}
                (Sundays excluded)
              </span>
              <span className="font-mono text-[10px] text-zinc-400">
                Sum of Daily = Working Days − Approved Leaves
              </span>
            </div>
            <div className="max-h-[64vh] overflow-auto rounded-md border border-sidebar-border/70">
              <table className="w-full text-xs border-collapse" data-testid="artist-efficiency-table">
                <thead className="sticky top-0 z-20 bg-[#1b1e25] border-b border-sidebar-border shadow-[0_1px_0_0_#262932]">
                  <tr>
                    <SortableTh
                      label="Artist Name"
                      sortKey="artistName"
                      activeSortKey={sortKey}
                      sortDir={sortDir}
                      onSort={handleSort}
                    />
                    <SortableTh
                      label="Sum of Daily"
                      sortKey="sumOfDaily"
                      activeSortKey={sortKey}
                      sortDir={sortDir}
                      onSort={handleSort}
                      align="right"
                    />
                    <SortableTh
                      label="Sum of Assigned Bid"
                      sortKey="assignedBid"
                      activeSortKey={sortKey}
                      sortDir={sortDir}
                      onSort={handleSort}
                      align="right"
                    />
                    <SortableTh
                      label="Sum of Utilized Bid"
                      sortKey="utilizedBid"
                      activeSortKey={sortKey}
                      sortDir={sortDir}
                      onSort={handleSort}
                      align="right"
                    />
                    <SortableTh
                      label="Sum of Remain Bid"
                      sortKey="remainingBid"
                      activeSortKey={sortKey}
                      sortDir={sortDir}
                      onSort={handleSort}
                      align="right"
                    />
                    <SortableTh
                      label="Leaves"
                      sortKey="approvedLeaveDays"
                      activeSortKey={sortKey}
                      sortDir={sortDir}
                      onSort={handleSort}
                      align="right"
                      className="text-red-400 hover:text-red-300"
                    />
                    <SortableTh
                      label="Efficiency"
                      sortKey="efficiencyPct"
                      activeSortKey={sortKey}
                      sortDir={sortDir}
                      onSort={handleSort}
                      align="right"
                      className="text-red-400 hover:text-red-300"
                    />
                  </tr>
                </thead>
                <tbody className="divide-y divide-sidebar-border/40">
                  {sortedItems.map((row) => {
                    const remain = Number(row.remainingBid ?? 0);
                    return (
                      <tr key={row.artistId} className="hover:bg-sidebar/35 transition-colors">
                        <td className="px-3 py-2 font-medium text-white whitespace-nowrap">
                          {row.artistName}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-200">
                          {fmtDaily(row.sumOfDaily ?? row.totalDailyAvailabilityBid)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-200">
                          {fmtNum(row.assignedBid)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-100">
                          {fmtNum(row.utilizedBid)}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-mono tabular-nums font-semibold ${
                            remain < 0 ? 'text-red-400' : 'text-zinc-200'
                          }`}
                        >
                          {fmtNum(remain)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-200">
                          {fmtLeaves(row.approvedLeaveDays)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-zinc-100">
                          {fmtEff(row.efficiencyPct)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                {g && (
                  <tfoot className="bg-sidebar border-t-2 border-crimson/60 font-bold text-white">
                    <tr>
                      <td className="px-3 py-2.5 whitespace-nowrap">Grand Total</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {fmtDaily(g.sumOfDaily ?? g.totalDailyAvailabilityBid)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {fmtNum(g.assignedBid)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {fmtNum(g.utilizedBid)}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-mono tabular-nums ${
                          Number(g.remainingBid ?? 0) < 0 ? 'text-red-400' : 'text-white'
                        }`}
                      >
                        {fmtNum(g.remainingBid)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {fmtLeaves(g.approvedLeaveDays)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {fmtEff(g.efficiencyPct)}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
