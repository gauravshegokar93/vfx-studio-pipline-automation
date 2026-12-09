"use client";

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  BarChart3,
  Briefcase,
  CalendarDays,
  Clapperboard,
  Gauge,
  Package,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useAuth } from '@/context/AuthContext';
import { useLuminaStore } from '@/lib/store';
import { getDefaultFilters, resourceReportService } from '@/services/resourceReportService';
import { ResourceReportExportControls } from './ResourceReportExportControls';
import { ResourceReportFiltersBar } from './ResourceReportFiltersBar';
import {
  EmptyReportState,
  LoadingReportState,
  ReportErrorAlert,
} from './ResourceReportUtils';
import { ResourceUtilizationView } from './views/ResourceUtilizationView';
import { ArtistEfficiencyView } from './views/ArtistEfficiencyView';
import { ShotUtilizationView } from './views/ShotUtilizationView';
import { DateUtilizationView } from './views/DateUtilizationView';
import { ShowUtilizationView } from './views/ShowUtilizationView';
import { BatchUtilizationView } from './views/BatchUtilizationView';
import type {
  AnyResourceReportResponse,
  ArtistEfficiencyResponse,
  BatchUtilizationResponse,
  DateUtilizationResponse,
  ReportScopeLevel,
  ResourceReportFilterOptions,
  ResourceReportFilterState,
  ResourceReportType,
  ResourceUtilizationResponse,
  ShotUtilizationResponse,
  ShowUtilizationResponse,
} from '@/types/resourceReports';

const ALLOWED_REPORT_ROLES = [
  'Super Admin',
  'Admin',
  'Production Head',
  'Project Manager',
  'Department Supervisor',
  'Team Lead',
  'Lead',
  'Artist',
  'QC Artist',
];

export const REPORT_TABS: Array<{
  id: ResourceReportType;
  label: string;
  shortLabel: string;
  description: string;
  icon: React.ElementType;
}> = [
  {
    id: 'resource-utilization',
    label: 'Overall Resource Utilization',
    shortLabel: 'Resource Utilization',
    description: 'Department and project bid capacity, utilization, and over-utilization tracking.',
    icon: Gauge,
  },
  {
    id: 'artist-efficiency',
    label: 'Artist Monthly Efficiency',
    shortLabel: 'Artist Efficiency',
    description: 'Individual working days, leave balance, earned efficiency %, and capacity utilization %.',
    icon: TrendingUp,
  },
  {
    id: 'shot-utilization',
    label: 'Shot-wise Utilization',
    shortLabel: 'Shot-wise',
    description: 'Shot-level Show Bids vs Assigned & Utilized Bid with expandable Task breakdown.',
    icon: Clapperboard,
  },
  {
    id: 'date-utilization',
    label: 'Date-wise Utilization',
    shortLabel: 'Date-wise',
    description: 'Daily, weekly, and monthly Department × Project pivot matrix & period timeline.',
    icon: CalendarDays,
  },
  {
    id: 'show-utilization',
    label: 'Show-wise Utilization',
    shortLabel: 'Show-wise',
    description: 'Full hierarchical Show → Department → Artist → Sequence → Shot → Task drill-down.',
    icon: Briefcase,
  },
  {
    id: 'batch-utilization',
    label: 'Batch-wise Utilization',
    shortLabel: 'Batch-wise',
    description: 'Production batch shot completion, assigned bid, utilized bid, and remaining bid.',
    icon: Package,
  },
];

interface Props {
  initialReportType?: ResourceReportType;
  usePathRouting?: boolean;
}

export function ResourceReportsWorkspace({
  initialReportType = 'resource-utilization',
  usePathRouting = false,
}: Props) {
  const router = useRouter();
  const { role: authRole, user: authUser } = useAuth();
  const { currentUser } = useLuminaStore();

  const effectiveRole = (currentUser as any)?.roleName || (authUser as any)?.roleName || authRole || '';
  const userPermissions: string[] =
    (currentUser as any)?.permissions || (authUser as any)?.permissions || [];
  const isAuthorized =
    ALLOWED_REPORT_ROLES.includes(effectiveRole) || userPermissions.includes('reports.view');

  const [activeReport, setActiveReport] = useState<ResourceReportType>(initialReportType);
  const [draftFilters, setDraftFilters] = useState<ResourceReportFilterState>(() =>
    getDefaultFilters(initialReportType)
  );
  const [appliedFilters, setAppliedFilters] = useState<ResourceReportFilterState>(() =>
    getDefaultFilters(initialReportType)
  );
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(50);

  const [filterOptions, setFilterOptions] = useState<ResourceReportFilterOptions | null>(null);
  const [scope, setScope] = useState<ReportScopeLevel>('studio');
  const [authorizedDeptId, setAuthorizedDeptId] = useState<number | null>(null);

  const [reportData, setReportData] = useState<AnyResourceReportResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const requestSeqRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const filterOptionsRef = useRef<ResourceReportFilterOptions | null>(null);
  const hasUserDateChoiceRef = useRef<boolean>(false);

  // Sync if prop changes from route navigation
  useEffect(() => {
    setActiveReport(initialReportType);
  }, [initialReportType]);

  // Load RBAC-scoped filter dropdown options once user is authorized
  useEffect(() => {
    if (!isAuthorized) return;
    const ctrl = new AbortController();
    resourceReportService
      .getFilterOptions(ctrl.signal)
      .then((res) => {
        if (!res?.success) return;
        filterOptionsRef.current = res.options;
        setFilterOptions(res.options);
        setScope(res.scope);
        setAuthorizedDeptId(res.authorizedDepartmentId);

        // Lock visual filter dropdowns for scoped users without triggering duplicate fetch
        if (res.scope !== 'studio' && res.authorizedDepartmentId) {
          const lockedDept = String(res.authorizedDepartmentId);
          setDraftFilters((p) => (p.departmentId === 'all' ? { ...p, departmentId: lockedDept } : p));
        }
        if (res.scope === 'self' && res.options?.artists?.length === 1) {
          const selfId = String(res.options.artists[0].id);
          setDraftFilters((p) => (p.artistId === 'all' ? { ...p, artistId: selfId } : p));
        }
      })
      .catch((err) => {
        if (err?.name !== 'CanceledError' && err?.code !== 'ERR_CANCELED') {
          console.error('[ResourceReports] Filter options error:', err);
        }
      });

    return () => ctrl.abort();
  }, [isAuthorized]);

  const loadReport = useCallback(
    async (
      targetReport: ResourceReportType,
      targetFilters: ResourceReportFilterState,
      targetPage: number,
      targetPageSize: number
    ) => {
      if (!isAuthorized) return;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const ctrl = new AbortController();
      abortControllerRef.current = ctrl;
      const mySeq = ++requestSeqRef.current;

      setLoading(true);
      setError(null);
      setExportError(null);

      try {
        const res = await resourceReportService.fetchReport(targetReport, targetFilters, {
          page: targetPage,
          pageSize: targetPageSize,
          filterOptions: filterOptionsRef.current,
          signal: ctrl.signal,
        });
        if (mySeq !== requestSeqRef.current) return;
        setReportData(res);
        setScope(res.scope);
      } catch (err: any) {
        if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') return;
        if (mySeq !== requestSeqRef.current) return;
        setError(err?.message || 'Failed to load resource report.');
        setReportData(null);
      } finally {
        if (mySeq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isAuthorized]
  );

  // Trigger report load on activeReport / appliedFilters / page / pageSize
  useEffect(() => {
    loadReport(activeReport, appliedFilters, page, pageSize);
  }, [activeReport, appliedFilters, page, pageSize, loadReport]);

  // Abort pending request on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const handleDraftChange = useCallback(
    (updater: (prev: ResourceReportFilterState) => ResourceReportFilterState) => {
      setDraftFilters((prev) => {
        const next = updater(prev);
        if (
          next.dateRange !== prev.dateRange ||
          next.month !== prev.month ||
          next.year !== prev.year ||
          next.startDate !== prev.startDate ||
          next.endDate !== prev.endDate
        ) {
          hasUserDateChoiceRef.current = true;
        }
        return next;
      });
    },
    []
  );

  const handleSelectTab = (nextReport: ResourceReportType) => {
    if (nextReport === activeReport) return;
    setPage(1);
    setActiveReport(nextReport);

    // Preserve explicit user date selection; otherwise adopt each report's appropriate default without silently hiding historical shots/shows/batches
    if (!hasUserDateChoiceRef.current) {
      const defaultsForNext = getDefaultFilters(nextReport);
      const patch: Partial<ResourceReportFilterState> = {
        dateRange: defaultsForNext.dateRange,
        month: defaultsForNext.month,
        year: defaultsForNext.year,
        startDate: '',
        endDate: '',
      };
      setDraftFilters((p) => ({ ...p, ...patch }));
      setAppliedFilters((p) => ({ ...p, ...patch }));
    }

    if (usePathRouting) {
      router.replace(`/resource-reports/${nextReport}`, { scroll: false });
    } else if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', nextReport);
      window.history.replaceState({}, '', url.toString());
    }
  };

  const handleApplyFilters = () => {
    setPage(1);
    setAppliedFilters({ ...draftFilters });
  };

  const handleClearFilters = () => {
    const clean = getDefaultFilters(activeReport);
    if (scope !== 'studio' && authorizedDeptId) {
      clean.departmentId = String(authorizedDeptId);
    }
    if (scope === 'self' && filterOptions?.artists?.length === 1) {
      clean.artistId = String(filterOptions.artists[0].id);
    }
    hasUserDateChoiceRef.current = false;
    setPage(1);
    setDraftFilters(clean);
    setAppliedFilters(clean);
  };

  const handleQuickRemoveChip = (patch: Partial<ResourceReportFilterState>) => {
    setPage(1);
    setDraftFilters((p) => ({ ...p, ...patch }));
    setAppliedFilters((p) => ({ ...p, ...patch }));
  };

  const handlePageChange = (nextPage: number) => {
    setPage(nextPage);
  };

  const handlePageSizeChange = (nextSize: number) => {
    setPage(1);
    setPageSize(nextSize);
  };

  const activeTabMeta = REPORT_TABS.find((t) => t.id === activeReport) || REPORT_TABS[0];

  const isDataEmpty = (() => {
    if (!reportData) return true;
    if (reportData.reportType === 'resource-utilization') {
      return reportData.items.length === 0 && reportData.departmentSubtotals.length === 0;
    }
    if (reportData.reportType === 'date-utilization') {
      return reportData.departmentPivot.length === 0 && reportData.items.length === 0;
    }
    return reportData.items.length === 0;
  })();

  if (!isAuthorized) {
    return (
      <DashboardLayout>
        <div className="p-8 text-white">
          <div className="max-w-xl mx-auto mt-16 rounded-xl border border-red-700/50 bg-red-950/30 p-8 text-center space-y-3">
            <ShieldAlert className="w-10 h-10 text-red-400 mx-auto" />
            <h1 className="text-xl font-bold">Access Restricted</h1>
            <p className="text-sm text-muted-foreground">
              Your account role ({effectiveRole || 'Unknown'}) does not have permission to view Resource Reports.
            </p>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="p-6 lg:p-8 space-y-6 pb-24 text-white">
        {/* Header + Export Controls */}
        <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-4 border-b border-sidebar-border/40 pb-5">
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <BarChart3 className="w-5 h-5 text-crimson" />
              <span className="text-xs font-bold uppercase tracking-widest text-muted-foreground">
                Resource Governance &amp; Bid Intelligence
              </span>
              {scope === 'department' && (
                <Badge variant="outline" className="border-crimson/40 text-crimson text-[10px] uppercase">
                  Department Scoped
                </Badge>
              )}
              {scope === 'self' && (
                <Badge variant="outline" className="border-blue-500/40 text-blue-300 text-[10px] uppercase">
                  Personal View Only
                </Badge>
              )}
            </div>
            <h1 className="text-3xl font-headline font-bold text-white tracking-tight">
              {activeTabMeta.label}
            </h1>
            <p className="text-sm text-muted-foreground mt-1">{activeTabMeta.description}</p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <ResourceReportExportControls
              reportType={activeReport}
              appliedFilters={appliedFilters}
              filterOptions={filterOptions}
              disabled={loading}
              onExportError={setExportError}
            />

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => loadReport(activeReport, appliedFilters, page, pageSize)}
              className="bg-sidebar border-sidebar-border text-xs font-semibold hover:bg-sidebar-accent gap-1.5"
            >
              <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
              Refresh
            </Button>
          </div>
        </div>

        {/* 6-Report Switcher Tabs */}
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2">
          {REPORT_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeReport === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectTab(tab.id)}
                data-testid={`report-tab-${tab.id}`}
                className={cn(
                  'flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg border text-left transition-all text-xs font-semibold',
                  active
                    ? 'bg-crimson text-white border-crimson shadow-md'
                    : 'bg-card/70 border-sidebar-border text-zinc-300 hover:bg-sidebar-accent hover:text-white'
                )}
              >
                <Icon className={cn('w-4 h-4 shrink-0', active ? 'text-white' : 'text-crimson')} />
                <span className="truncate">{tab.shortLabel}</span>
              </button>
            );
          })}
        </div>

        {/* Shared Filter Panel */}
        <ResourceReportFiltersBar
          activeReport={activeReport}
          draftFilters={draftFilters}
          appliedFilters={appliedFilters}
          options={filterOptions}
          scope={scope}
          authorizedDepartmentId={authorizedDeptId}
          loading={loading}
          onDraftChange={handleDraftChange}
          onApply={handleApplyFilters}
          onClear={handleClearFilters}
          onQuickRemoveChip={handleQuickRemoveChip}
        />

        {/* Export Error Banner */}
        {exportError && <ReportErrorAlert message={exportError} />}

        {/* Report Body */}
        {loading ? (
          <LoadingReportState label={`Generating ${activeTabMeta.label}...`} />
        ) : error ? (
          <ReportErrorAlert
            message={error}
            onRetry={() => loadReport(activeReport, appliedFilters, page, pageSize)}
          />
        ) : isDataEmpty ? (
          <EmptyReportState />
        ) : reportData?.reportType === 'resource-utilization' ? (
          <ResourceUtilizationView
            data={reportData as ResourceUtilizationResponse}
            onPageChange={handlePageChange}
            onPageSizeChange={handlePageSizeChange}
          />
        ) : reportData?.reportType === 'artist-efficiency' ? (
          <ArtistEfficiencyView
            data={reportData as ArtistEfficiencyResponse}
            onPageChange={handlePageChange}
            onPageSizeChange={handlePageSizeChange}
          />
        ) : reportData?.reportType === 'shot-utilization' ? (
          <ShotUtilizationView
            data={reportData as ShotUtilizationResponse}
            onPageChange={handlePageChange}
            onPageSizeChange={handlePageSizeChange}
          />
        ) : reportData?.reportType === 'date-utilization' ? (
          <DateUtilizationView
            data={reportData as DateUtilizationResponse}
            onPageChange={handlePageChange}
            onPageSizeChange={handlePageSizeChange}
          />
        ) : reportData?.reportType === 'show-utilization' ? (
          <ShowUtilizationView
            data={reportData as ShowUtilizationResponse}
            onPageChange={handlePageChange}
            onPageSizeChange={handlePageSizeChange}
          />
        ) : reportData?.reportType === 'batch-utilization' ? (
          <BatchUtilizationView
            data={reportData as BatchUtilizationResponse}
            onPageChange={handlePageChange}
            onPageSizeChange={handlePageSizeChange}
          />
        ) : null}
      </div>
    </DashboardLayout>
  );
}
