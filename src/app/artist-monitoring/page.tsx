"use client";

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { usePersistentPageState, useDebouncedValue, useScrollRestoration } from '@/hooks/usePersistentPageState';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Activity,
  Users,
  UserCheck,
  UserX,
  RefreshCw,
  Search,
  Eye,
  Clock,
  CheckCircle2,
  AlertCircle,
  Sunrise,
  Sunset,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ShieldAlert,
  Coffee,
  PauseCircle
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/context/AuthContext';
import { useLuminaStore } from '@/lib/store';
import { formatTime12Hour, formatDateTimeLocal } from '@/lib/formatTime';
import {
  artistMonitoringService,
  MonitoringOverviewResponse,
  MonitoringReportResponse
} from '@/services/artistMonitoringService';
import { ArtistDetailDrawer, formatDurationSeconds } from './components/ArtistDetailDrawer';

const MONITORING_ALLOWED_ROLES = ['Super Admin', 'Admin', 'Production Head', 'Team Lead', 'Lead'];

export default function ArtistMonitoringPage() {
  const { role: authRole } = useAuth();
  const { currentUser } = useLuminaStore();
  const effectiveRole = (currentUser as any)?.roleName || authRole || '';
  const isAuthorizedRole = MONITORING_ALLOWED_ROLES.includes(effectiveRole);

  const DEFAULT_REPORT_DATE = (() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  })();

  const {
    state: pageState,
    updateFields: updatePageState,
    resetState: resetPageState,
    hydrated,
  } = usePersistentPageState({
    pageKey: '/artist-monitoring',
    urlKeys: ['viewMode', 'departmentId', 'projectId', 'sortBy', 'sortDir', 'page'],
    defaults: {
      viewMode: 'overview' as 'overview' | 'morning' | 'evening',
      departmentId: 'all',
      projectId: 'all',
      loginStatus: 'all',
      workStatus: 'all',
      taskStatus: 'all',
      includeInactive: 'true',
      startDate: '',
      endDate: '',
      searchQuery: '',
      sortBy: 'fullName',
      sortDir: 'asc' as 'asc' | 'desc',
      page: 1,
      reportDate: DEFAULT_REPORT_DATE,
      reportDeptId: 'all',
    },
  });

  const {
    viewMode,
    departmentId,
    projectId,
    loginStatus,
    workStatus,
    taskStatus,
    includeInactive,
    startDate,
    endDate,
    searchQuery,
    sortBy,
    sortDir,
    page,
    reportDate,
    reportDeptId,
  } = pageState;
  const pageSize = 20;
  const debouncedSearch = useDebouncedValue(searchQuery, 250);

  const setViewMode = (val: 'overview' | 'morning' | 'evening') => updatePageState({ viewMode: val });
  const setDepartmentId = (val: string) => updatePageState({ departmentId: val, page: 1 });
  const setProjectId = (val: string) => updatePageState({ projectId: val, page: 1 });
  const setLoginStatus = (val: string) => updatePageState({ loginStatus: val, page: 1 });
  const setWorkStatus = (val: string) => updatePageState({ workStatus: val, page: 1 });
  const setTaskStatus = (val: string) => updatePageState({ taskStatus: val, page: 1 });
  const setIncludeInactive = (val: string) => updatePageState({ includeInactive: val, page: 1 });
  const setStartDate = (val: string) => updatePageState({ startDate: val, page: 1 });
  const setEndDate = (val: string) => updatePageState({ endDate: val, page: 1 });
  const setSearchQuery = (val: string) => updatePageState({ searchQuery: val, page: 1 });
  const setPage = (updater: number | ((p: number) => number)) => {
    const next = typeof updater === 'function' ? updater(page) : updater;
    updatePageState({ page: next });
  };
  const setReportDate = (val: string) => updatePageState({ reportDate: val });
  const setReportDeptId = (val: string) => updatePageState({ reportDeptId: val });

  // Overview Data State
  const [overview, setOverview] = useState<MonitoringOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState<boolean>(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  // Reports State
  const [reportData, setReportData] = useState<MonitoringReportResponse | null>(null);
  const [loadingReport, setLoadingReport] = useState<boolean>(false);
  const [reportError, setReportError] = useState<string | null>(null);

  // Selected Artist Detail Drawer
  const [selectedArtistId, setSelectedArtistId] = useState<number | null>(null);
  const tableContainerRef = useRef<HTMLDivElement | null>(null);

  const loadOverview = useCallback(async () => {
    if (!hydrated || !isAuthorizedRole) return;
    setLoadingOverview(true);
    setOverviewError(null);
    try {
      const res = await artistMonitoringService.getOverview({
        departmentId,
        projectId,
        loginStatus,
        workStatus,
        taskStatus,
        includeInactive,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        search: debouncedSearch.trim() || undefined,
        sortBy,
        sortDir,
        page,
        pageSize
      });
      setOverview(res);
    } catch (err: any) {
      setOverviewError(err?.response?.data?.message || err?.message || 'Failed to load Artist Monitoring data.');
    } finally {
      setLoadingOverview(false);
    }
  }, [
    hydrated,
    isAuthorizedRole,
    departmentId,
    projectId,
    loginStatus,
    workStatus,
    taskStatus,
    includeInactive,
    startDate,
    endDate,
    debouncedSearch,
    sortBy,
    sortDir,
    page
  ]);

  const loadReport = useCallback(async () => {
    if (!hydrated || !isAuthorizedRole || viewMode === 'overview') return;
    setLoadingReport(true);
    setReportError(null);
    try {
      const res = await artistMonitoringService.getReports({
        type: viewMode,
        date: reportDate,
        departmentId: reportDeptId
      });
      setReportData(res);
    } catch (err: any) {
      setReportError(err?.response?.data?.message || err?.message || 'Failed to load daily report.');
    } finally {
      setLoadingReport(false);
    }
  }, [isAuthorizedRole, viewMode, reportDate, reportDeptId]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (viewMode === 'morning' || viewMode === 'evening') {
      loadReport();
    }
  }, [viewMode, loadReport]);

  useScrollRestoration({
    pageKey: '/artist-monitoring',
    isReady: hydrated && (viewMode === 'overview' ? (!loadingOverview && overview !== null) : (!loadingReport && reportData !== null)),
    tableRef: tableContainerRef,
  });

  const handleSort = (field: string) => {
    if (sortBy === field) {
      updatePageState({ sortDir: sortDir === 'asc' ? 'desc' : 'asc', page: 1 });
    } else {
      updatePageState({ sortBy: field, sortDir: 'desc', page: 1 });
    }
  };

  if (!isAuthorizedRole) {
    return (
      <DashboardLayout>
        <div className="p-16 text-center text-muted-foreground">
          <ShieldAlert className="w-12 h-12 mx-auto mb-4 text-crimson" />
          <h2 className="text-2xl font-headline text-white mb-2">Access Restricted</h2>
          <p>Artist Monitoring is restricted to Super Admin, Production Head, and Team Leads.</p>
        </div>
      </DashboardLayout>
    );
  }

  const isStudioWide = overview?.scope?.isStudioWide ?? ['Super Admin', 'Admin', 'Production Head'].includes(effectiveRole);
  const scopeDeptLabel = overview?.scope?.departmentName || 'Department';
  const kpis = overview?.kpis;

  return (
    <DashboardLayout>
      <div className="p-8 space-y-6 pb-20 text-white">
        {/* Header */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-sidebar-border/40 pb-6">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <Activity className="text-crimson w-5 h-5" />
              <span className="text-xs font-bold text-muted-foreground uppercase tracking-widest">
                Workforce Telemetry &amp; Productivity
              </span>
              {!isStudioWide && overview?.scope?.departmentName && (
                <Badge variant="outline" className="text-crimson border-crimson/30 uppercase text-[10px] font-bold">
                  {overview.scope.departmentName} Department
                </Badge>
              )}
            </div>
            <h1 className="text-4xl font-headline text-white mb-1">
              Artist Monitoring {!isStudioWide && scopeDeptLabel ? `— ${scopeDeptLabel}` : ''}
            </h1>
            <p className="text-sm text-muted-foreground">
              Real-time login attendance, task progress, Bid utilization, and morning/evening productivity summaries.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Mode Switcher */}
            <div className="flex items-center bg-sidebar border border-sidebar-border rounded-lg p-1">
              <button
                onClick={() => setViewMode('overview')}
                className={cn(
                  "px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors",
                  viewMode === 'overview' ? "bg-crimson text-white" : "text-muted-foreground hover:text-white"
                )}
              >
                <Users className="w-3.5 h-3.5" /> Live Monitoring
              </button>
              <button
                onClick={() => setViewMode('morning')}
                className={cn(
                  "px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors",
                  viewMode === 'morning' ? "bg-amber-600 text-white" : "text-muted-foreground hover:text-white"
                )}
              >
                <Sunrise className="w-3.5 h-3.5" /> Morning Report
              </button>
              <button
                onClick={() => setViewMode('evening')}
                className={cn(
                  "px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors",
                  viewMode === 'evening' ? "bg-indigo-600 text-white" : "text-muted-foreground hover:text-white"
                )}
              >
                <Sunset className="w-3.5 h-3.5" /> Evening Report
              </button>
            </div>

            <Button
              variant="outline"
              size="sm"
              onClick={() => (viewMode === 'overview' ? loadOverview() : loadReport())}
              disabled={loadingOverview || loadingReport}
              className="gap-2 border-sidebar-border"
            >
              <RefreshCw className={cn("w-4 h-4", (loadingOverview || loadingReport) && "animate-spin")} />
              Refresh
            </Button>
          </div>
        </div>

        {/* ================================================================ */}
        {/* TAB 1: LIVE OVERVIEW */}
        {/* ================================================================ */}
        {viewMode === 'overview' && (
          <>
            {/* KPI Cards: Online/Offline & Tasks */}
            <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-4">
              <Card className="bg-card border-none p-4 shadow-md">
                <p className="text-[10px] font-bold text-muted-foreground uppercase">Total Artists</p>
                <h3 className="text-2xl font-headline text-white mt-1">{kpis?.totalArtists ?? 0}</h3>
              </Card>
              <Card className="bg-card border-none p-4 shadow-md">
                <p className="text-[10px] font-bold text-emerald-400 uppercase flex items-center gap-1">
                  <UserCheck className="w-3 h-3" /> Online
                </p>
                <h3 className="text-2xl font-headline text-emerald-400 mt-1">{kpis?.onlineArtists ?? 0}</h3>
              </Card>
              <Card className="bg-card border-none p-4 shadow-md">
                <p className="text-[10px] font-bold text-zinc-400 uppercase flex items-center gap-1">
                  <UserX className="w-3 h-3" /> Offline
                </p>
                <h3 className="text-2xl font-headline text-zinc-300 mt-1">{kpis?.offlineArtists ?? 0}</h3>
              </Card>
              <Card className="bg-card border-none p-4 shadow-md">
                <p className="text-[10px] font-bold text-muted-foreground uppercase">Assigned Tasks</p>
                <h3 className="text-2xl font-headline text-white mt-1">{kpis?.totalTasksAssigned ?? 0}</h3>
                <p className="text-[10px] text-muted-foreground">{kpis?.totalUniqueTasks ?? 0} unique tasks</p>
              </Card>
              <Card className="bg-card border-none p-4 shadow-md">
                <p className="text-[10px] font-bold text-emerald-400 uppercase">Completed</p>
                <h3 className="text-2xl font-headline text-emerald-400 mt-1">{kpis?.completedTasks ?? 0}</h3>
              </Card>
              <Card className="bg-card border-none p-4 shadow-md">
                <p className="text-[10px] font-bold text-blue-400 uppercase">In Progress</p>
                <h3 className="text-2xl font-headline text-blue-400 mt-1">{kpis?.inProgressTasks ?? 0}</h3>
              </Card>
              <Card className="bg-card border-none p-4 shadow-md">
                <p className="text-[10px] font-bold text-amber-400 uppercase">In Review</p>
                <h3 className="text-2xl font-headline text-amber-400 mt-1">{kpis?.reviewTasks ?? 0}</h3>
              </Card>
              <Card className="bg-card border-none p-4 shadow-md">
                <p className="text-[10px] font-bold text-purple-400 uppercase">Rework</p>
                <h3 className="text-2xl font-headline text-purple-400 mt-1">{kpis?.reworkTasks ?? 0}</h3>
              </Card>
            </div>

            {/* KPI Cards: Bid & Working Hours */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <Card className="bg-card border-none p-4 shadow-md">
                <p className="text-[10px] font-bold text-blue-400 uppercase">Total Target Bid</p>
                <h3 className="text-2xl font-headline text-blue-400 mt-1">{(kpis?.totalTargetBid ?? 0).toFixed(2)} Bid</h3>
              </Card>
              <Card className="bg-card border-none p-4 shadow-md">
                <p className="text-[10px] font-bold text-crimson uppercase">Total Utilized Bid</p>
                <h3 className="text-2xl font-headline text-crimson mt-1">{(kpis?.totalUtilizedBid ?? 0).toFixed(2)} Bid</h3>
              </Card>
              <Card className="bg-card border-none p-4 shadow-md">
                <p className="text-[10px] font-bold text-emerald-400 uppercase">Remaining Bid</p>
                <h3
                  className={cn(
                    "text-2xl font-headline mt-1",
                    (kpis?.remainingBid ?? 0) < 0 ? "text-red-400" : "text-emerald-400"
                  )}
                >
                  {(kpis?.remainingBid ?? 0).toFixed(2)} Bid
                </h3>
              </Card>
              <Card className="bg-card border-none p-4 shadow-md">
                <p className="text-[10px] font-bold text-amber-400 uppercase">Actual Working Hours</p>
                <h3 className="text-2xl font-headline text-amber-400 mt-1">
                  {(kpis?.totalActualWorkingHours ?? 0).toFixed(1)} hrs
                </h3>
              </Card>
            </div>

            {/* KPI Cards: Live Work Status & Today Break/Idle */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
              <Card className="bg-card border-none p-3.5 shadow-md flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-bold text-emerald-400 uppercase">Working Now</p>
                  <h3 className="text-xl font-headline text-emerald-400 mt-0.5">{kpis?.workingArtists ?? 0}</h3>
                </div>
                <Activity className="w-5 h-5 text-emerald-400/70" />
              </Card>
              <Card className="bg-card border-none p-3.5 shadow-md flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-bold text-amber-400 uppercase">On Break</p>
                  <h3 className="text-xl font-headline text-amber-400 mt-0.5">{kpis?.onBreakArtists ?? 0}</h3>
                </div>
                <Coffee className="w-5 h-5 text-amber-400/70" />
              </Card>
              <Card className="bg-card border-none p-3.5 shadow-md flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-bold text-orange-400 uppercase">Idle</p>
                  <h3 className="text-xl font-headline text-orange-400 mt-0.5">{kpis?.idleArtists ?? 0}</h3>
                </div>
                <PauseCircle className="w-5 h-5 text-orange-400/70" />
              </Card>
              <Card className="bg-card border-none p-3.5 shadow-md">
                <p className="text-[10px] font-bold text-amber-300 uppercase">Today Total Break</p>
                <h3 className="text-xl font-headline text-amber-300 mt-0.5">
                  {formatDurationSeconds(kpis?.totalTodayBreakSeconds ?? 0)}
                </h3>
              </Card>
              <Card className="bg-card border-none p-3.5 shadow-md">
                <p className="text-[10px] font-bold text-orange-300 uppercase">Today Total Idle</p>
                <h3 className="text-xl font-headline text-orange-300 mt-0.5">
                  {formatDurationSeconds(kpis?.totalTodayIdleSeconds ?? 0)}
                </h3>
              </Card>
            </div>

            {/* Filter Bar */}
            <Card className="bg-card border-sidebar-border p-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3">
                {/* Search Artist */}
                <div className="relative lg:col-span-2">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <Input
                    type="text"
                    placeholder="Search artist name or employee ID..."
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setPage(1);
                    }}
                    className="pl-9 bg-sidebar border-sidebar-border text-white h-9 text-xs"
                  />
                </div>

                {/* Department Filter */}
                <select
                  aria-label="Filter by department"
                  value={isStudioWide ? departmentId : String(overview?.scope?.departmentId || 'all')}
                  disabled={!isStudioWide}
                  onChange={(e) => {
                    setDepartmentId(e.target.value);
                    setPage(1);
                  }}
                  className="h-9 px-3 rounded-md bg-sidebar border border-sidebar-border text-white text-xs disabled:opacity-70"
                >
                  {isStudioWide && <option value="all">All Departments</option>}
                  {(overview?.filters?.departments || []).map((d) => (
                    <option key={d.id} value={String(d.id)}>
                      {d.name}
                    </option>
                  ))}
                </select>

                {/* Project Filter */}
                <select
                  aria-label="Filter by project"
                  value={projectId}
                  onChange={(e) => {
                    setProjectId(e.target.value);
                    setPage(1);
                  }}
                  className="h-9 px-3 rounded-md bg-sidebar border border-sidebar-border text-white text-xs"
                >
                  <option value="all">All Projects</option>
                  {(overview?.filters?.projects || []).map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.projectName} ({p.projectCode})
                    </option>
                  ))}
                </select>

                {/* Login Status */}
                <select
                  aria-label="Filter by login status"
                  value={loginStatus}
                  onChange={(e) => {
                    setLoginStatus(e.target.value);
                    setPage(1);
                  }}
                  className="h-9 px-3 rounded-md bg-sidebar border border-sidebar-border text-white text-xs"
                >
                  <option value="all">Login Status: All</option>
                  <option value="online">Online Only</option>
                  <option value="offline">Offline Only</option>
                </select>

                {/* Work Status */}
                <select
                  aria-label="Filter by work status"
                  value={workStatus}
                  onChange={(e) => {
                    setWorkStatus(e.target.value);
                    setPage(1);
                  }}
                  className="h-9 px-3 rounded-md bg-sidebar border border-sidebar-border text-white text-xs"
                >
                  <option value="all">Work Status: All</option>
                  <option value="working">Working</option>
                  <option value="break">On Break</option>
                  <option value="idle">Idle</option>
                  <option value="offline">Offline</option>
                </select>

                {/* Task Status */}
                <select
                  aria-label="Filter by task status"
                  value={taskStatus}
                  onChange={(e) => {
                    setTaskStatus(e.target.value);
                    setPage(1);
                  }}
                  className="h-9 px-3 rounded-md bg-sidebar border border-sidebar-border text-white text-xs"
                >
                  <option value="all">Task Status: All</option>
                  <option value="in_progress">Has In Progress</option>
                  <option value="pending">Has Pending/Assigned</option>
                  <option value="review">Has In Review</option>
                  <option value="rework">Has Rework</option>
                  <option value="completed">Has Completed</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 mt-3 pt-3 border-t border-sidebar-border/40 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">From:</span>
                    <input
                      type="date"
                      value={startDate}
                      onChange={(e) => {
                        setStartDate(e.target.value);
                        setPage(1);
                      }}
                      className="h-8 px-2 rounded bg-sidebar border border-sidebar-border text-white text-xs"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">To:</span>
                    <input
                      type="date"
                      value={endDate}
                      onChange={(e) => {
                        setEndDate(e.target.value);
                        setPage(1);
                      }}
                      className="h-8 px-2 rounded bg-sidebar border border-sidebar-border text-white text-xs"
                    />
                  </div>
                  {isStudioWide && (
                    <label className="flex items-center gap-1.5 text-muted-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeInactive === 'true'}
                        onChange={(e) => {
                          setIncludeInactive(e.target.checked ? 'true' : 'false');
                          setPage(1);
                        }}
                        className="accent-crimson"
                      />
                      Include Inactive Artists
                    </label>
                  )}
                </div>

                {(departmentId !== 'all' || projectId !== 'all' || loginStatus !== 'all' || workStatus !== 'all' || taskStatus !== 'all' || startDate || endDate || searchQuery) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      resetPageState({ viewMode, includeInactive, reportDate, reportDeptId });
                    }}
                    className="h-7 text-xs border-sidebar-border"
                  >
                    Reset Filters
                  </Button>
                )}
              </div>
            </Card>

            {/* Artist Performance Table */}
            <Card className="bg-card border-none overflow-hidden shadow-2xl">
              {overviewError ? (
                <div className="p-16 text-center text-red-400">
                  <AlertCircle className="w-10 h-10 mx-auto mb-3" />
                  <p>{overviewError}</p>
                </div>
              ) : loadingOverview && !overview ? (
                <div className="p-16 text-center text-muted-foreground">Loading Artist Monitoring telemetry...</div>
              ) : overview && overview.items.length > 0 ? (
                <>
                  <div className="flex items-center justify-between px-4 py-2 border-b border-sidebar-border/60 bg-sidebar-accent/20 text-[11px] text-muted-foreground">
                    <span>Showing {overview.items.length} of {overview.pagination.total} artists</span>
                    <span className="hidden sm:inline">Artist, Department &amp; Action pinned &bull; Scroll horizontally for telemetry</span>
                  </div>
                  <Table
                    containerRef={tableContainerRef}
                    dataTableScrollId="artist-monitoring-overview"
                    containerClassName="max-h-[64vh] border-b border-sidebar-border/40"
                  >
                    <TableHeader sticky className="bg-[#1b1e25]">
                      <TableRow className="border-sidebar-border h-11 text-[11px] uppercase hover:bg-transparent">
                        <TableHead
                          className="pl-4 pr-4 cursor-pointer sticky left-0 z-30 bg-[#1b1e25] min-w-[190px] w-[190px] max-w-[190px] box-border border-r border-[#262932] whitespace-nowrap"
                          onClick={() => handleSort('fullName')}
                        >
                          <div className="w-[158px] flex items-center gap-1 overflow-hidden">
                            <span>Artist</span>
                            <ArrowUpDown className="w-3 h-3 shrink-0" />
                            {sortBy === 'fullName' && <span className="text-[9px] text-crimson">({sortDir})</span>}
                          </div>
                        </TableHead>
                        <TableHead
                          className="cursor-pointer sticky left-[190px] z-30 bg-[#1b1e25] min-w-[120px] w-[120px] border-r border-[#262932] shadow-[4px_0_8px_rgba(0,0,0,0.35)] whitespace-nowrap"
                          onClick={() => handleSort('departmentName')}
                        >
                          Department
                        </TableHead>
                        <TableHead className="cursor-pointer whitespace-nowrap" onClick={() => handleSort('workStatus')}>Work Status</TableHead>
                        <TableHead className="whitespace-nowrap">First Login</TableHead>
                        <TableHead className="whitespace-nowrap">Last Activity</TableHead>
                        <TableHead className="text-right cursor-pointer whitespace-nowrap" onClick={() => handleSort('totalLoginSeconds')}>Login Dur.</TableHead>
                        <TableHead className="text-right cursor-pointer whitespace-nowrap" onClick={() => handleSort('todayBreakSeconds')}>Today Break</TableHead>
                        <TableHead className="text-right cursor-pointer whitespace-nowrap" onClick={() => handleSort('todayIdleSeconds')}>Today Idle</TableHead>
                        <TableHead className="text-right cursor-pointer whitespace-nowrap" onClick={() => handleSort('totalAssignments')}>Assigned</TableHead>
                        <TableHead className="text-right cursor-pointer whitespace-nowrap" onClick={() => handleSort('completedTasks')}>Completed</TableHead>
                        <TableHead className="text-right cursor-pointer whitespace-nowrap" onClick={() => handleSort('inProgressTasks')}>In Prog.</TableHead>
                        <TableHead className="text-right cursor-pointer whitespace-nowrap" onClick={() => handleSort('reviewTasks')}>In Review</TableHead>
                        <TableHead className="text-right cursor-pointer whitespace-nowrap" onClick={() => handleSort('reworkTasks')}>Rework</TableHead>
                        <TableHead className="text-right cursor-pointer whitespace-nowrap" onClick={() => handleSort('targetBid')}>Target Bid</TableHead>
                        <TableHead className="text-right cursor-pointer whitespace-nowrap" onClick={() => handleSort('utilizedBid')}>Utilized Bid</TableHead>
                        <TableHead className="text-right cursor-pointer whitespace-nowrap" onClick={() => handleSort('remainingBid')}>Rem. Bid</TableHead>
                        <TableHead className="text-right cursor-pointer whitespace-nowrap" onClick={() => handleSort('actualWorkingHours')}>Work Hrs</TableHead>
                        <TableHead className="text-right cursor-pointer whitespace-nowrap" onClick={() => handleSort('completionPercent')}>Comp. %</TableHead>
                        <TableHead className="pr-4 pl-3 text-right sticky right-0 z-30 bg-[#1b1e25] min-w-[130px] border-l border-[#262932] shadow-[-4px_0_8px_rgba(0,0,0,0.35)] whitespace-nowrap">
                          Action
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {overview.items.map((row) => (
                        <TableRow key={row.userId} className="group border-sidebar-border bg-[#12141a] hover:bg-[#1a1d25] text-xs">
                          <TableCell className="pl-4 pr-4 sticky left-0 z-10 bg-[#12141a] group-hover:bg-[#1a1d25] min-w-[190px] w-[190px] max-w-[190px] box-border border-r border-[#262932]">
                            <div className="w-[158px] overflow-hidden">
                              <p className="font-bold text-white flex items-center gap-1.5" title={row.fullName}>
                                <span className="truncate">{row.fullName}</span>
                                {!row.isActive && (
                                  <Badge variant="outline" className="text-[9px] text-red-400 border-red-500/30 shrink-0">Inactive</Badge>
                                )}
                              </p>
                              <p className="text-[10px] font-mono text-muted-foreground truncate">{row.employeeCode}</p>
                            </div>
                          </TableCell>
                          <TableCell className="sticky left-[190px] z-10 bg-[#12141a] group-hover:bg-[#1a1d25] min-w-[120px] w-[120px] border-r border-[#262932] shadow-[4px_0_8px_rgba(0,0,0,0.35)]">
                            <Badge variant="outline" className="text-[10px] uppercase border-crimson/20 text-crimson">
                              {row.departmentName}
                            </Badge>
                          </TableCell>
                            <TableCell>
                              {(() => {
                                const code = row.workStatusCode || (row.isOnline ? 'WORKING' : 'OFFLINE');
                                const label = row.workStatus || (row.isOnline ? 'Working' : 'Offline');
                                const dotClass =
                                  code === 'BREAK' ? 'bg-amber-400 animate-pulse' :
                                  code === 'IDLE' ? 'bg-orange-400 animate-pulse' :
                                  code === 'WORKING' ? 'bg-emerald-400 animate-pulse' :
                                  'bg-zinc-500';
                                const textClass =
                                  code === 'BREAK' ? 'text-amber-400 font-semibold' :
                                  code === 'IDLE' ? 'text-orange-400 font-semibold' :
                                  code === 'WORKING' ? 'text-emerald-400 font-semibold' :
                                  'text-zinc-400';
                                return (
                                  <div className="space-y-0.5 whitespace-nowrap">
                                    <div className="flex items-center gap-1.5">
                                      <span className={cn("w-2 h-2 rounded-full", dotClass)} />
                                      <span className={textClass}>{label}</span>
                                    </div>
                                    {row.workStatusStartedAt && (
                                      <p className="text-[10px] font-mono text-muted-foreground">
                                        {formatTime12Hour(row.workStatusStartedAt)}
                                        {code !== 'OFFLINE' && row.workStatusDurationSeconds !== undefined
                                          ? ` • ${formatDurationSeconds(row.workStatusDurationSeconds)}`
                                          : ''}
                                      </p>
                                    )}
                                  </div>
                                );
                              })()}
                            </TableCell>
                            <TableCell className="font-mono text-[11px] whitespace-nowrap">
                              {row.firstLoginAt ? formatTime12Hour(row.firstLoginAt) : '—'}
                            </TableCell>
                            <TableCell className="font-mono text-[11px] whitespace-nowrap text-muted-foreground">
                              {row.lastActivityAt ? formatTime12Hour(row.lastActivityAt) : '—'}
                            </TableCell>
                            <TableCell className="text-right font-mono text-blue-400 whitespace-nowrap">
                              {formatDurationSeconds(row.totalLoginSeconds)}
                            </TableCell>
                            <TableCell className="text-right font-mono text-amber-300 whitespace-nowrap">
                              {formatDurationSeconds(row.todayBreakSeconds ?? 0)}
                            </TableCell>
                            <TableCell className="text-right font-mono text-orange-300 whitespace-nowrap">
                              {formatDurationSeconds(row.todayIdleSeconds ?? 0)}
                            </TableCell>
                            <TableCell className="text-right font-mono font-bold">
                              {row.totalAssignments}
                              {row.uniqueTasks !== row.totalAssignments && (
                                <span className="text-[10px] text-muted-foreground ml-1">({row.uniqueTasks}u)</span>
                              )}
                            </TableCell>
                            <TableCell className="text-right font-mono text-emerald-400">{row.completedTasks}</TableCell>
                            <TableCell className="text-right font-mono text-blue-400">{row.inProgressTasks}</TableCell>
                            <TableCell className="text-right font-mono text-amber-400">{row.reviewTasks}</TableCell>
                            <TableCell className="text-right font-mono text-purple-400">{row.reworkTasks}</TableCell>
                            <TableCell className="text-right font-mono text-blue-400">{row.targetBid.toFixed(2)}</TableCell>
                            <TableCell className="text-right font-mono text-crimson font-bold">{row.utilizedBid.toFixed(2)}</TableCell>
                            <TableCell className={cn("text-right font-mono font-bold", row.remainingBid < 0 ? "text-red-400" : "text-emerald-400")}>
                              {row.remainingBid.toFixed(2)}
                            </TableCell>
                            <TableCell className="text-right font-mono text-white">
                              {row.actualWorkingHours.toFixed(1)}h
                            </TableCell>
                            <TableCell className="text-right font-mono font-bold">
                              {row.completionPercent.toFixed(0)}%
                            </TableCell>
                            <TableCell className="pr-4 pl-3 text-right sticky right-0 z-10 bg-[#12141a] group-hover:bg-[#1a1d25] min-w-[130px] border-l border-[#262932] shadow-[-4px_0_8px_rgba(0,0,0,0.35)]">
                              <Button
                                size="sm"
                                variant="outline"
                                data-testid={`artist-view-details-${row.userId}`}
                                onClick={() => setSelectedArtistId(row.userId)}
                                className="h-7 px-2.5 text-[11px] border-sidebar-border hover:bg-crimson hover:text-white gap-1 whitespace-nowrap"
                              >
                                <Eye className="w-3 h-3" /> View Details
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>

                  {/* Pagination Footer */}
                  <div className="flex items-center justify-between px-4 py-3 border-t border-sidebar-border bg-sidebar-accent/20 text-xs text-muted-foreground">
                    <span>
                      Showing page {overview.pagination.page} of {overview.pagination.totalPages} ({overview.pagination.total} artists)
                    </span>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={overview.pagination.page <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="h-7 px-2 border-sidebar-border"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={overview.pagination.page >= overview.pagination.totalPages}
                        onClick={() => setPage((p) => p + 1)}
                        className="h-7 px-2 border-sidebar-border"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="p-16 text-center text-muted-foreground">
                  <Users className="w-10 h-10 mx-auto mb-3 opacity-30" />
                  <p className="text-white font-medium">No artists match the selected monitoring filters.</p>
                </div>
              )}
            </Card>
          </>
        )}

        {/* ================================================================ */}
        {/* TAB 2 & 3: MORNING & EVENING REPORTS */}
        {/* ================================================================ */}
        {(viewMode === 'morning' || viewMode === 'evening') && (
          <div className="space-y-6">
            {/* Report Controls */}
            <Card className="bg-card border-sidebar-border p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase text-muted-foreground">Report Date:</span>
                  <input
                    type="date"
                    value={reportDate}
                    onChange={(e) => setReportDate(e.target.value)}
                    className="h-9 px-3 rounded-md bg-sidebar border border-sidebar-border text-white text-xs"
                  />
                </div>
                {isStudioWide && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold uppercase text-muted-foreground">Department:</span>
                    <select
                      aria-label="Report department filter"
                      value={reportDeptId}
                      onChange={(e) => setReportDeptId(e.target.value)}
                      className="h-9 px-3 rounded-md bg-sidebar border border-sidebar-border text-white text-xs"
                    >
                      <option value="all">All Departments</option>
                      {(overview?.filters?.departments || []).map((d) => (
                        <option key={d.id} value={String(d.id)}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {reportData && !reportData.summary.hasAttendanceRecords && (
                <Badge variant="outline" className="text-amber-400 border-amber-500/30 text-xs">
                  No LoginHistory records captured for {reportData.date}
                </Badge>
              )}
            </Card>

            {reportError ? (
              <Card className="bg-card border-sidebar-border p-12 text-center text-red-400">{reportError}</Card>
            ) : loadingReport || !reportData ? (
              <Card className="bg-card border-sidebar-border p-12 text-center text-muted-foreground">
                Generating {viewMode} report...
              </Card>
            ) : (
              <>
                {/* Report Summary KPIs */}
                {viewMode === 'morning' ? (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
                    <Card className="bg-card border-none p-4">
                      <p className="text-[10px] font-bold uppercase text-emerald-400">Logged In</p>
                      <h3 className="text-2xl font-headline text-emerald-400 mt-1">{reportData.summary.loggedInCount}</h3>
                    </Card>
                    <Card className="bg-card border-none p-4">
                      <p className="text-[10px] font-bold uppercase text-red-400">Not Logged In</p>
                      <h3 className="text-2xl font-headline text-red-400 mt-1">{reportData.summary.notLoggedInCount}</h3>
                    </Card>
                    <Card className="bg-card border-none p-4">
                      <p className="text-[10px] font-bold uppercase text-blue-400">Currently Online</p>
                      <h3 className="text-2xl font-headline text-blue-400 mt-1">{reportData.summary.onlineCount}</h3>
                    </Card>
                    <Card className="bg-card border-none p-4">
                      <p className="text-[10px] font-bold uppercase text-amber-400">Pending Workload</p>
                      <h3 className="text-2xl font-headline text-amber-400 mt-1">{reportData.summary.pendingWorkloadTotal} Tasks</h3>
                    </Card>
                    <Card className="bg-card border-none p-4">
                      <p className="text-[10px] font-bold uppercase text-white">Active Tasks (In Prog.)</p>
                      <h3 className="text-2xl font-headline text-white mt-1">{reportData.summary.activeTasksTotal}</h3>
                    </Card>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-6 gap-4">
                    <Card className="bg-card border-none p-4">
                      <p className="text-[10px] font-bold uppercase text-zinc-400">Logged Out</p>
                      <h3 className="text-2xl font-headline text-white mt-1">{reportData.summary.loggedOutCount}</h3>
                    </Card>
                    <Card className="bg-card border-none p-4">
                      <p className="text-[10px] font-bold uppercase text-emerald-400">Still Online</p>
                      <h3 className="text-2xl font-headline text-emerald-400 mt-1">{reportData.summary.onlineCount}</h3>
                    </Card>
                    <Card className="bg-card border-none p-4">
                      <p className="text-[10px] font-bold uppercase text-emerald-400">Completed Today</p>
                      <h3 className="text-2xl font-headline text-emerald-400 mt-1">{reportData.summary.completedTodayTotal}</h3>
                    </Card>
                    <Card className="bg-card border-none p-4">
                      <p className="text-[10px] font-bold uppercase text-amber-400">Submitted Review</p>
                      <h3 className="text-2xl font-headline text-amber-400 mt-1">{reportData.summary.submittedReviewTodayTotal}</h3>
                    </Card>
                    <Card className="bg-card border-none p-4">
                      <p className="text-[10px] font-bold uppercase text-blue-400">Actual Work Hours</p>
                      <h3 className="text-2xl font-headline text-blue-400 mt-1">{reportData.summary.totalWorkedHoursToday.toFixed(1)} hrs</h3>
                    </Card>
                    <Card className="bg-card border-none p-4">
                      <p className="text-[10px] font-bold uppercase text-crimson">Utilized Bid Today</p>
                      <h3 className="text-2xl font-headline text-crimson mt-1">{reportData.summary.totalUtilizedBidToday.toFixed(2)} Bid</h3>
                    </Card>
                  </div>
                )}

                {/* Department Availability Breakdown */}
                <Card className="bg-card border-sidebar-border overflow-hidden">
                  <CardHeader className="py-3 border-b border-sidebar-border">
                    <CardTitle className="text-xs font-bold uppercase text-muted-foreground">Department-wise Availability &amp; Workload</CardTitle>
                  </CardHeader>
                  <Table>
                    <TableHeader className="bg-sidebar-accent/40">
                      <TableRow className="border-sidebar-border text-[11px] uppercase">
                        <TableHead>Department</TableHead>
                        <TableHead className="text-right">Total Artists</TableHead>
                        <TableHead className="text-right">Logged In</TableHead>
                        <TableHead className="text-right">Not Logged In</TableHead>
                        <TableHead className="text-right">Online Now</TableHead>
                        <TableHead className="text-right">Pending Workload</TableHead>
                        <TableHead className="text-right">Active Tasks</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {reportData.departmentAvailability.map((d) => (
                        <TableRow key={d.departmentName} className="border-sidebar-border text-xs">
                          <TableCell className="font-bold text-white">{d.departmentName}</TableCell>
                          <TableCell className="text-right font-mono">{d.totalArtists}</TableCell>
                          <TableCell className="text-right font-mono text-emerald-400">{d.loggedIn}</TableCell>
                          <TableCell className="text-right font-mono text-red-400">{d.notLoggedIn}</TableCell>
                          <TableCell className="text-right font-mono text-blue-400">{d.online}</TableCell>
                          <TableCell className="text-right font-mono text-amber-400">{d.pendingWorkload}</TableCell>
                          <TableCell className="text-right font-mono">{d.activeTasks}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Card>

                {/* Artist-wise Morning / Evening Table */}
                <Card className="bg-card border-sidebar-border overflow-hidden">
                  <CardHeader className="py-3 border-b border-sidebar-border">
                    <CardTitle className="text-xs font-bold uppercase text-muted-foreground">
                      {viewMode === 'morning' ? 'Morning Attendance & Workload Check' : 'Evening Productivity & Checkout Summary'}
                    </CardTitle>
                  </CardHeader>
                  <Table
                    containerRef={tableContainerRef}
                    dataTableScrollId="artist-monitoring-report"
                    containerClassName="max-h-[64vh]"
                  >
                    <TableHeader sticky className="bg-[#1b1e25]">
                      <TableRow className="border-sidebar-border text-[11px] uppercase hover:bg-transparent">
                        <TableHead className="sticky left-0 z-30 bg-[#1b1e25] border-r border-[#262932]">Artist</TableHead>
                        <TableHead>Department</TableHead>
                        <TableHead>Attendance Status</TableHead>
                        <TableHead>First Login</TableHead>
                        <TableHead>Last Activity / Logout</TableHead>
                        <TableHead className="text-right">Login Dur.</TableHead>
                        {viewMode === 'morning' ? (
                          <>
                            <TableHead className="text-right">Assigned</TableHead>
                            <TableHead className="text-right">Pending</TableHead>
                            <TableHead className="text-right">Active</TableHead>
                          </>
                        ) : (
                          <>
                            <TableHead className="text-right">Completed Today</TableHead>
                            <TableHead className="text-right">In Review</TableHead>
                            <TableHead className="text-right">Rework</TableHead>
                            <TableHead className="text-right">Pending</TableHead>
                            <TableHead className="text-right">Work Hrs</TableHead>
                            <TableHead className="text-right">Utilized / Target Bid</TableHead>
                          </>
                        )}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {reportData.artists.map((a) => (
                        <TableRow key={a.userId} className="group border-sidebar-border bg-[#12141a] hover:bg-[#1a1d25] text-xs">
                          <TableCell className="sticky left-0 z-10 bg-[#12141a] group-hover:bg-[#1a1d25] border-r border-[#262932]">
                            <button
                              onClick={() => setSelectedArtistId(a.userId)}
                              className="text-left hover:underline font-bold text-white"
                            >
                              {a.fullName}
                            </button>
                            <p className="text-[10px] text-muted-foreground font-mono">{a.employeeCode}</p>
                          </TableCell>
                          <TableCell><Badge variant="outline" className="text-[10px]">{a.departmentName}</Badge></TableCell>
                          <TableCell>
                            {a.isOnline ? (
                              <Badge className="bg-emerald-500/20 text-emerald-400 text-[10px]">Online</Badge>
                            ) : a.hasLoggedOut ? (
                              <Badge className="bg-blue-500/20 text-blue-400 text-[10px]">Logged Out</Badge>
                            ) : a.hasLoggedIn ? (
                              <Badge className="bg-amber-500/20 text-amber-400 text-[10px]">Session Ended</Badge>
                            ) : (
                              <Badge variant="outline" className="text-zinc-400 border-zinc-600 text-[10px]">Not Logged In</Badge>
                            )}
                          </TableCell>
                          <TableCell className="font-mono text-[11px]">{a.firstLoginAt ? formatTime12Hour(a.firstLoginAt) : '—'}</TableCell>
                          <TableCell className="font-mono text-[11px] text-muted-foreground">
                            {a.lastLogoutAt ? formatTime12Hour(a.lastLogoutAt) : a.lastActivityAt ? formatTime12Hour(a.lastActivityAt) : '—'}
                          </TableCell>
                          <TableCell className="text-right font-mono text-blue-400">{formatDurationSeconds(a.totalLoginSeconds)}</TableCell>
                          {viewMode === 'morning' ? (
                            <>
                              <TableCell className="text-right font-mono">{a.totalAssigned}</TableCell>
                              <TableCell className="text-right font-mono text-amber-400">{a.pendingWorkload}</TableCell>
                              <TableCell className="text-right font-mono text-blue-400">{a.activeTasks}</TableCell>
                            </>
                          ) : (
                            <>
                              <TableCell className="text-right font-mono text-emerald-400 font-bold">{a.completedToday}</TableCell>
                              <TableCell className="text-right font-mono text-amber-400">{a.submittedReviewToday}</TableCell>
                              <TableCell className="text-right font-mono text-purple-400">{a.reworkTasks}</TableCell>
                              <TableCell className="text-right font-mono text-zinc-300">{a.pendingWorkload}</TableCell>
                              <TableCell className="text-right font-mono text-white">{a.workedHoursToday.toFixed(2)}h</TableCell>
                              <TableCell className="text-right font-mono">
                                <span className="text-crimson font-bold">{a.utilizedBidToday.toFixed(2)}</span>
                                <span className="text-muted-foreground"> / {a.targetBid.toFixed(2)}</span>
                              </TableCell>
                            </>
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Card>
              </>
            )}
          </div>
        )}

        {/* Artist Details Drawer */}
        <ArtistDetailDrawer artistId={selectedArtistId} onClose={() => setSelectedArtistId(null)} />
      </div>
    </DashboardLayout>
  );
}
