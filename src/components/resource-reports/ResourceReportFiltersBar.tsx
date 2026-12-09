"use client";

import React, { useMemo, useState } from 'react';
import {
  Briefcase,
  Calendar,
  ChevronDown,
  ChevronUp,
  Filter,
  Layers,
  Package,
  RotateCcw,
  Search,
  SlidersHorizontal,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { getDefaultFilters } from '@/services/resourceReportService';
import type {
  AvailabilityMode,
  DatePeriodType,
  DateRangePreset,
  ReportScopeLevel,
  ResourceReportFilterOptions,
  ResourceReportFilterState,
  ResourceReportType,
} from '@/types/resourceReports';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

interface Props {
  activeReport: ResourceReportType;
  draftFilters: ResourceReportFilterState;
  appliedFilters: ResourceReportFilterState;
  options: ResourceReportFilterOptions | null;
  scope: ReportScopeLevel;
  authorizedDepartmentId: number | null;
  loading: boolean;
  onDraftChange: (updater: (prev: ResourceReportFilterState) => ResourceReportFilterState) => void;
  onApply: () => void;
  onClear: () => void;
  onQuickRemoveChip: (patch: Partial<ResourceReportFilterState>) => void;
}

export function ResourceReportFiltersBar({
  activeReport,
  draftFilters,
  appliedFilters,
  options,
  scope,
  authorizedDepartmentId,
  loading,
  onDraftChange,
  onApply,
  onClear,
  onQuickRemoveChip,
}: Props) {
  const [showMore, setShowMore] = useState(true);

  const years = useMemo(() => {
    const cur = new Date().getFullYear();
    return [String(cur + 1), String(cur), String(cur - 1), String(cur - 2)];
  }, []);

  const filteredSequences = useMemo(() => {
    if (!options?.sequences) return [];
    if (draftFilters.projectId === 'all') return options.sequences;
    return options.sequences.filter((s) => String(s.projectId) === draftFilters.projectId);
  }, [options?.sequences, draftFilters.projectId]);

  const filteredBatches = useMemo(() => {
    if (!options?.batches) return [];
    if (draftFilters.projectId === 'all') return options.batches;
    return options.batches.filter((b) => String(b.projectId) === draftFilters.projectId);
  }, [options?.batches, draftFilters.projectId]);

  const isDepartmentLocked = scope !== 'studio' && authorizedDepartmentId !== null;
  const isArtistLocked = scope === 'self';

  const activeChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; patch: Partial<ResourceReportFilterState> }> = [];
    if (appliedFilters.dateRange !== 'all') {
      if (appliedFilters.dateRange === 'custom' && appliedFilters.startDate && appliedFilters.endDate) {
        chips.push({
          key: 'date',
          label: `Dates: ${appliedFilters.startDate} → ${appliedFilters.endDate}`,
          patch: { dateRange: 'all', startDate: '', endDate: '', month: 'all', year: 'all' },
        });
      } else if (appliedFilters.month !== 'all' || appliedFilters.year !== 'all') {
        const mLabel =
          appliedFilters.month !== 'all' ? MONTH_NAMES[Number(appliedFilters.month) - 1] || appliedFilters.month : '';
        const yLabel = appliedFilters.year !== 'all' ? appliedFilters.year : '';
        chips.push({
          key: 'monthYear',
          label: `Period: ${mLabel} ${yLabel}`.trim(),
          patch: { dateRange: 'all', month: 'all', year: 'all' },
        });
      } else {
        chips.push({
          key: 'datePreset',
          label: `Range: ${appliedFilters.dateRange.replace('_', ' ').toUpperCase()}`,
          patch: { dateRange: 'all' },
        });
      }
    }
    if (appliedFilters.availabilityMode === 'full_month') {
      chips.push({
        key: 'availMode',
        label: 'Availability: FULL MONTH',
        patch: { availabilityMode: 'mtd' },
      });
    }
    if (appliedFilters.includeLeads) {
      chips.push({
        key: 'includeLeads',
        label: 'Population: Artists + Leads',
        patch: { includeLeads: false },
      });
    }
    if (appliedFilters.departmentId !== 'all') {
      const d = options?.departments.find((x) => String(x.id) === appliedFilters.departmentId);
      chips.push({
        key: 'dept',
        label: `Dept: ${d?.departmentName || appliedFilters.departmentId}`,
        patch: { departmentId: 'all', stageId: 'all' },
      });
    }
    if (appliedFilters.projectId !== 'all') {
      const p = options?.projects.find((x) => String(x.id) === appliedFilters.projectId);
      chips.push({
        key: 'proj',
        label: `Project: ${p?.projectCode || appliedFilters.projectId}`,
        patch: { projectId: 'all', sequenceId: 'all', importBatchId: 'all' },
      });
    }
    if (appliedFilters.sequenceId !== 'all') {
      const sq = options?.sequences.find((x) => String(x.id) === appliedFilters.sequenceId);
      chips.push({
        key: 'seq',
        label: `Sequence: ${sq?.sequenceCode || appliedFilters.sequenceId}`,
        patch: { sequenceId: 'all' },
      });
    }
    if (appliedFilters.artistId !== 'all') {
      const a = options?.artists.find((x) => String(x.id) === appliedFilters.artistId);
      chips.push({
        key: 'artist',
        label: `Artist: ${a?.fullName || appliedFilters.artistId}`,
        patch: { artistId: 'all' },
      });
    }
    if (appliedFilters.leadId !== 'all') {
      const l = options?.leads.find((x) => String(x.id) === appliedFilters.leadId);
      chips.push({
        key: 'lead',
        label: `Lead: ${l?.fullName || appliedFilters.leadId}`,
        patch: { leadId: 'all' },
      });
    }
    if (appliedFilters.importBatchId !== 'all') {
      const b = options?.batches.find((x) => String(x.importBatchId) === appliedFilters.importBatchId);
      chips.push({
        key: 'batch',
        label: `Batch: ${b?.batchNo || appliedFilters.importBatchId}`,
        patch: { importBatchId: 'all' },
      });
    }
    if (appliedFilters.statusId !== 'all') {
      const stName =
        appliedFilters.statusId === 'unassigned'
          ? 'Unassigned'
          : options?.statuses.find((s) => String(s.id) === appliedFilters.statusId)?.name || appliedFilters.statusId;
      chips.push({
        key: 'status',
        label: `Status: ${stName}`,
        patch: { statusId: 'all' },
      });
    }
    if (appliedFilters.shotCode.trim()) {
      chips.push({
        key: 'shot',
        label: `Shot: "${appliedFilters.shotCode.trim()}"`,
        patch: { shotCode: '' },
      });
    }
    if (appliedFilters.search.trim()) {
      chips.push({
        key: 'search',
        label: `Search: "${appliedFilters.search.trim()}"`,
        patch: { search: '' },
      });
    }
    return chips;
  }, [appliedFilters, options]);

  const hasDirtyChanges = useMemo(() => {
    const normDraft = {
      ...draftFilters,
      ...(isDepartmentLocked ? { departmentId: appliedFilters.departmentId } : {}),
      ...(isArtistLocked ? { artistId: appliedFilters.artistId } : {}),
    };
    return JSON.stringify(normDraft) !== JSON.stringify(appliedFilters);
  }, [draftFilters, appliedFilters, isDepartmentLocked, isArtistLocked]);
  const customDateIncomplete =
    draftFilters.dateRange === 'custom' && (!draftFilters.startDate || !draftFilters.endDate);
  const customDateInvalid =
    draftFilters.dateRange === 'custom' &&
    Boolean(draftFilters.startDate && draftFilters.endDate && draftFilters.startDate > draftFilters.endDate);

  return (
    <Card className="bg-card/85 backdrop-blur border-sidebar-border shadow-xl">
      <CardContent className="p-4 space-y-3">
        {/* Top Control Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-crimson" />
            <span className="text-xs font-bold uppercase tracking-wider text-white">Report Filters</span>
            {hasDirtyChanges && (
              <Badge variant="outline" className="border-amber-600/60 bg-amber-950/40 text-amber-300 text-[10px]">
                Pending Changes — Click Apply
              </Badge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowMore((v) => !v)}
              className="h-8 text-xs text-muted-foreground hover:text-white gap-1"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              {showMore ? 'Compact Filters' : 'All Filters'}
              {showMore ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClear}
              disabled={loading}
              className="h-8 text-xs border-sidebar-border bg-sidebar hover:bg-sidebar-accent gap-1.5"
              data-testid="clear-filters-btn"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Clear Filters
            </Button>

            <Button
              type="button"
              size="sm"
              onClick={onApply}
              disabled={loading || customDateIncomplete || customDateInvalid}
              className="h-8 text-xs bg-crimson hover:bg-crimson/90 text-white font-semibold px-4"
              data-testid="apply-filters-btn"
            >
              Apply Filters
            </Button>
          </div>
        </div>

        {/* Row 1: Timeframe + Availability + Core Entities */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6 gap-3">
          {/* Date Range */}
          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
              <Calendar className="w-3 h-3" /> Date Range
            </label>
            <Select
              value={draftFilters.dateRange}
              onValueChange={(val: DateRangePreset) =>
                onDraftChange((prev) => {
                  const now = new Date();
                  if (val === 'month') {
                    return {
                      ...prev,
                      dateRange: 'month',
                      month: prev.month === 'all' ? String(now.getMonth() + 1) : prev.month,
                      year: prev.year === 'all' ? String(now.getFullYear()) : prev.year,
                      startDate: '',
                      endDate: '',
                    };
                  }
                  if (val === 'custom') {
                    const ymd = now.toISOString().slice(0, 10);
                    return {
                      ...prev,
                      dateRange: 'custom',
                      month: 'all',
                      year: 'all',
                      startDate: prev.startDate || `${ymd.slice(0, 7)}-01`,
                      endDate: prev.endDate || ymd,
                    };
                  }
                  return {
                    ...prev,
                    dateRange: val,
                    month: 'all',
                    year: 'all',
                    startDate: '',
                    endDate: '',
                  };
                })
              }
            >
              <SelectTrigger className="h-9 text-xs bg-sidebar border-sidebar-border text-white">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-card border-sidebar-border text-white text-xs">
                <SelectItem value="all">All Dates</SelectItem>
                <SelectItem value="today">Today</SelectItem>
                <SelectItem value="this_week">This Week (Mon–Sat)</SelectItem>
                <SelectItem value="this_month">This Month</SelectItem>
                <SelectItem value="last_month">Last Month</SelectItem>
                <SelectItem value="month">Specific Month / Year</SelectItem>
                <SelectItem value="custom">Custom Date Range</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Month */}
          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Month</label>
            <Select
              value={draftFilters.month}
              onValueChange={(val) =>
                onDraftChange((prev) => ({
                  ...prev,
                  month: val,
                  year: val !== 'all' && prev.year === 'all' ? String(new Date().getFullYear()) : prev.year,
                  dateRange: val !== 'all' ? 'month' : prev.year !== 'all' ? 'all' : 'all',
                  startDate: '',
                  endDate: '',
                }))
              }
            >
              <SelectTrigger className="h-9 text-xs bg-sidebar border-sidebar-border text-white">
                <SelectValue placeholder="All Months" />
              </SelectTrigger>
              <SelectContent className="bg-card border-sidebar-border text-white text-xs">
                <SelectItem value="all">All Months</SelectItem>
                {MONTH_NAMES.map((name, idx) => (
                  <SelectItem key={name} value={String(idx + 1)}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Year */}
          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Year</label>
            <Select
              value={draftFilters.year}
              onValueChange={(val) =>
                onDraftChange((prev) => ({
                  ...prev,
                  year: val,
                  dateRange: val !== 'all' ? (prev.month !== 'all' ? 'month' : 'all') : 'all',
                  startDate: '',
                  endDate: '',
                }))
              }
            >
              <SelectTrigger className="h-9 text-xs bg-sidebar border-sidebar-border text-white">
                <SelectValue placeholder="All Years" />
              </SelectTrigger>
              <SelectContent className="bg-card border-sidebar-border text-white text-xs">
                <SelectItem value="all">All Years</SelectItem>
                {years.map((y) => (
                  <SelectItem key={y} value={y}>
                    {y}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Availability Mode */}
          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Availability Mode
            </label>
            <Select
              value={draftFilters.availabilityMode}
              onValueChange={(val: AvailabilityMode) =>
                onDraftChange((prev) => ({ ...prev, availabilityMode: val }))
              }
            >
              <SelectTrigger className="h-9 text-xs bg-sidebar border-sidebar-border text-white">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-card border-sidebar-border text-white text-xs">
                <SelectItem value="mtd">MTD (Through Today)</SelectItem>
                <SelectItem value="full_month">Full Month (Incl. Future)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Department */}
          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
              <Layers className="w-3 h-3" /> Department {isDepartmentLocked && '(Locked)'}
            </label>
            <Select
              value={isDepartmentLocked ? String(authorizedDepartmentId) : draftFilters.departmentId}
              disabled={isDepartmentLocked}
              onValueChange={(val) =>
                onDraftChange((prev) => ({ ...prev, departmentId: val, stageId: 'all' }))
              }
            >
              <SelectTrigger className="h-9 text-xs bg-sidebar border-sidebar-border text-white">
                <SelectValue placeholder="All Departments" />
              </SelectTrigger>
              <SelectContent className="bg-card border-sidebar-border text-white text-xs">
                {!isDepartmentLocked && <SelectItem value="all">All Departments</SelectItem>}
                {(options?.departments || []).map((d) => (
                  <SelectItem key={d.id} value={String(d.id)}>
                    {d.departmentName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Project / Show */}
          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
              <Briefcase className="w-3 h-3" /> Project / Show
            </label>
            <Select
              value={draftFilters.projectId}
              onValueChange={(val) =>
                onDraftChange((prev) => ({
                  ...prev,
                  projectId: val,
                  sequenceId: 'all',
                  importBatchId: 'all',
                }))
              }
            >
              <SelectTrigger className="h-9 text-xs bg-sidebar border-sidebar-border text-white">
                <SelectValue placeholder="All Projects" />
              </SelectTrigger>
              <SelectContent className="bg-card border-sidebar-border text-white text-xs max-h-72">
                <SelectItem value="all">All Projects</SelectItem>
                {(options?.projects || []).map((p) => (
                  <SelectItem key={p.id} value={String(p.id)}>
                    {p.projectCode} — {p.projectName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Custom Date Range Pickers */}
        {draftFilters.dateRange === 'custom' && (
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">Start:</span>
              <input
                type="date"
                value={draftFilters.startDate}
                onChange={(e) => onDraftChange((p) => ({ ...p, startDate: e.target.value }))}
                className="h-8 px-2.5 rounded-md bg-sidebar border border-sidebar-border text-xs text-white"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">End:</span>
              <input
                type="date"
                value={draftFilters.endDate}
                onChange={(e) => onDraftChange((p) => ({ ...p, endDate: e.target.value }))}
                className="h-8 px-2.5 rounded-md bg-sidebar border border-sidebar-border text-xs text-white"
              />
            </div>
            {customDateInvalid && (
              <span className="text-xs text-red-400">Start date must be before or equal to End date.</span>
            )}
          </div>
        )}

        {/* Row 2: Secondary Entity & Search Filters */}
        {showMore && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-3 pt-2 border-t border-sidebar-border/40">
            {/* Sequence */}
            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Sequence</label>
              <Select
                value={draftFilters.sequenceId}
                onValueChange={(val) => onDraftChange((prev) => ({ ...prev, sequenceId: val }))}
              >
                <SelectTrigger className="h-9 text-xs bg-sidebar border-sidebar-border text-white">
                  <SelectValue placeholder="All Sequences" />
                </SelectTrigger>
                <SelectContent className="bg-card border-sidebar-border text-white text-xs max-h-64">
                  <SelectItem value="all">All Sequences</SelectItem>
                  {filteredSequences.map((sq) => (
                    <SelectItem key={sq.id} value={String(sq.id)}>
                      {sq.sequenceCode}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Artist */}
            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                <Users className="w-3 h-3" /> Artist {isArtistLocked && '(Self)'}
              </label>
              <Select
                value={draftFilters.artistId}
                disabled={isArtistLocked}
                onValueChange={(val) => onDraftChange((prev) => ({ ...prev, artistId: val }))}
              >
                <SelectTrigger className="h-9 text-xs bg-sidebar border-sidebar-border text-white">
                  <SelectValue placeholder="All Artists" />
                </SelectTrigger>
                <SelectContent className="bg-card border-sidebar-border text-white text-xs max-h-64">
                  {!isArtistLocked && <SelectItem value="all">All Artists</SelectItem>}
                  {(options?.artists || []).map((a) => (
                    <SelectItem key={a.id} value={String(a.id)}>
                      {a.fullName} ({a.employeeCode})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Lead */}
            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                <UserCheck className="w-3 h-3" /> Lead
              </label>
              <Select
                value={draftFilters.leadId}
                disabled={isArtistLocked}
                onValueChange={(val) => onDraftChange((prev) => ({ ...prev, leadId: val }))}
              >
                <SelectTrigger className="h-9 text-xs bg-sidebar border-sidebar-border text-white">
                  <SelectValue placeholder="All Leads" />
                </SelectTrigger>
                <SelectContent className="bg-card border-sidebar-border text-white text-xs max-h-64">
                  <SelectItem value="all">All Leads</SelectItem>
                  {(options?.leads || []).map((l) => (
                    <SelectItem key={l.id} value={String(l.id)}>
                      {l.fullName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Batch */}
            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                <Package className="w-3 h-3" /> Batch
              </label>
              <Select
                value={draftFilters.importBatchId}
                onValueChange={(val) => onDraftChange((prev) => ({ ...prev, importBatchId: val }))}
              >
                <SelectTrigger className="h-9 text-xs bg-sidebar border-sidebar-border text-white">
                  <SelectValue placeholder="All Batches" />
                </SelectTrigger>
                <SelectContent className="bg-card border-sidebar-border text-white text-xs max-h-64">
                  <SelectItem value="all">All Batches</SelectItem>
                  {filteredBatches.map((b) => (
                    <SelectItem key={`${b.importBatchId}-${b.batchCode}`} value={String(b.importBatchId)}>
                      {b.batchNo} — {b.batchName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Task Status */}
            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                Task Status
              </label>
              <Select
                value={draftFilters.statusId}
                onValueChange={(val) => onDraftChange((prev) => ({ ...prev, statusId: val }))}
              >
                <SelectTrigger className="h-9 text-xs bg-sidebar border-sidebar-border text-white">
                  <SelectValue placeholder="All Statuses" />
                </SelectTrigger>
                <SelectContent className="bg-card border-sidebar-border text-white text-xs">
                  <SelectItem value="all">All Statuses</SelectItem>
                  <SelectItem value="unassigned">Unassigned</SelectItem>
                  {(options?.statuses || []).map((st) => (
                    <SelectItem key={st.id} value={String(st.id)}>
                      {st.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Shot Search */}
            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                Shot Filter
              </label>
              <Input
                value={draftFilters.shotCode}
                onChange={(e) => onDraftChange((p) => ({ ...p, shotCode: e.target.value }))}
                onKeyDown={(e) => e.key === 'Enter' && onApply()}
                placeholder="Shot code..."
                className="h-9 text-xs bg-sidebar border-sidebar-border text-white"
              />
            </div>

            {/* Keyword Search */}
            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                Keyword Search
              </label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
                <Input
                  value={draftFilters.search}
                  onChange={(e) => onDraftChange((p) => ({ ...p, search: e.target.value }))}
                  onKeyDown={(e) => e.key === 'Enter' && onApply()}
                  placeholder="Project, artist, task..."
                  className="h-9 pl-8 text-xs bg-sidebar border-sidebar-border text-white"
                />
              </div>
            </div>
          </div>
        )}

        {/* Row 3: Population & Granularity Options + Active Filter Summary */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-sidebar-border/40">
          <div className="flex flex-wrap items-center gap-4">
            {!isArtistLocked && (
              <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer select-none">
                <Switch
                  checked={draftFilters.includeLeads}
                  onCheckedChange={(checked) =>
                    onDraftChange((prev) => ({ ...prev, includeLeads: Boolean(checked) }))
                  }
                />
                <span>Include Team Leads in Availability</span>
              </label>
            )}

            {activeReport === 'date-utilization' && (
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold uppercase text-muted-foreground">Granularity:</span>
                <div className="inline-flex rounded-md bg-sidebar border border-sidebar-border p-0.5">
                  {(['daily', 'weekly', 'monthly'] as DatePeriodType[]).map((pt) => (
                    <button
                      key={pt}
                      type="button"
                      onClick={() => onDraftChange((p) => ({ ...p, periodType: pt }))}
                      className={`px-2.5 py-1 rounded text-xs font-semibold capitalize transition-colors ${
                        draftFilters.periodType === pt
                          ? 'bg-crimson text-white'
                          : 'text-muted-foreground hover:text-white'
                      }`}
                    >
                      {pt}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Selected Filters Summary */}
          <div className="flex flex-wrap items-center gap-1.5">
            {activeChips.length === 0 ? (
              <span className="text-[11px] text-muted-foreground">No restrictive filters applied (All studio dates)</span>
            ) : (
              activeChips.map((chip) => (
                <Badge
                  key={chip.key}
                  variant="outline"
                  className="bg-sidebar border-sidebar-border text-zinc-200 text-[11px] gap-1 pr-1.5"
                >
                  <span>{chip.label}</span>
                  <button
                    type="button"
                    onClick={() => onQuickRemoveChip(chip.patch)}
                    className="hover:text-crimson ml-0.5"
                    aria-label={`Remove ${chip.label}`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </Badge>
              ))
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export { getDefaultFilters };
