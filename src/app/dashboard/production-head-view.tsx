"use client";

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { usePersistentPageState, useScrollRestoration } from '@/hooks/usePersistentPageState';
import {
  BarChart3,
  Film,
  CheckCircle2,
  Award,
  Briefcase,
  Clock,
  FileCheck,
  Filter,
  Calendar as CalendarIcon,
  Layers,
  HelpCircle,
  AlertCircle,
  AlertTriangle,
  ShieldCheck,
  Globe,
  RotateCcw,
  RefreshCw
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { dashboardService, DashboardFilterParams, DashboardResponse } from '@/services/dashboardService';
import { DirectorPerformanceSection } from '@/components/dashboard/DirectorPerformanceSection';

export default function ProductionHeadDashboard() {
  const {
    state: filterState,
    updateFields: updateFilterState,
    resetState: resetFilterState,
    hydrated,
  } = usePersistentPageState({
    pageKey: '/dashboard',
    urlKeys: ['projectId', 'stageId', 'dateRange'],
    defaults: {
      projectId: 'all',
      stageId: 'all',
      dateRange: 'all',
      startDate: '',
      endDate: '',
    },
  });

  const { projectId, stageId, dateRange, startDate, endDate } = filterState;
  const setProjectId = (val: string) => updateFilterState({ projectId: val });
  const setStageId = (val: string) => updateFilterState({ stageId: val });
  const setDateRange = (val: string) => updateFilterState({ dateRange: val });
  const setStartDate = (val: string) => updateFilterState({ startDate: val });
  const setEndDate = (val: string) => updateFilterState({ endDate: val });

  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const activeFilters: DashboardFilterParams = {
    projectId,
    stageId,
    dateRange,
    startDate: dateRange === 'custom' ? startDate : undefined,
    endDate: dateRange === 'custom' ? endDate : undefined
  };

  const fetchDashboardData = useCallback(async () => {
    if (!hydrated) return;
    try {
      setLoading(true);
      setError(null);
      const res = await dashboardService.getExecutiveDashboard(activeFilters);
      setData(res);
    } catch (err: any) {
      console.error('[ProductionHeadDashboard] Error fetching dashboard data:', err);
      setError(err?.response?.data?.message || err?.message || 'Failed to load dashboard data');
    } finally {
      setLoading(false);
    }
  }, [hydrated, projectId, stageId, dateRange, startDate, endDate]);

  useEffect(() => {
    if (!hydrated) return;
    if (dateRange === 'custom' && (!startDate || !endDate)) {
      return;
    }
    fetchDashboardData();
  }, [hydrated, fetchDashboardData, dateRange, startDate, endDate]);

  useScrollRestoration({
    pageKey: '/dashboard',
    isReady: hydrated && !loading && data !== null,
  });

  const hasActiveFilters = projectId !== 'all' || stageId !== 'all' || dateRange !== 'all';

  const handleClearFilters = () => {
    resetFilterState();
  };

  const formattedBid = (val?: number | null) => {
    if (val === undefined || val === null) return '0.00 Bid';
    return `${val.toFixed(2)} Bid`;
  };

  const quality = data?.qualitySummary;
  const completedShotsCount = data?.kpi.completedShots ?? 0;
  const shotCompletionPct = data?.kpi.shotCompletionRate ?? 0;
  const completedBidVal = data?.kpi.totalCompletedBid ?? 0;
  const pendingReviewCount = data?.kpi.pendingReviews ?? data?.attentionRequired.pendingReviews ?? 0;

  return (
    <DashboardLayout>
      <div className="p-6 lg:p-8 space-y-6 pb-20 select-none">
        {/* Header & Unified Filter Bar */}
        <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <BarChart3 className="text-crimson w-4 h-4" />
              <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest">
                DIRECTOR STUDIO PRODUCTION OVERVIEW
              </span>
            </div>
            <h1 className="text-3xl font-headline text-white">Studio Production Overview</h1>
            <p className="text-xs text-muted-foreground mt-1">
              Pipeline throughput, department progress, internal/client quality, and artist performance across{' '}
              <span className="text-white font-semibold">{data?.filter?.appliedDateRangeText || 'All Dates'}</span>
              {data?.filter?.timezone ? ` (${data.filter.timezone})` : ''}.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 bg-sidebar-accent/40 p-2.5 rounded-xl border border-sidebar-border/60">
            <div className="flex items-center gap-1.5">
              <Filter className="w-3.5 h-3.5 text-crimson shrink-0" />
              <span className="text-[11px] font-semibold text-muted-foreground uppercase">Project:</span>
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                aria-label="Filter by Project"
                className="bg-sidebar border border-sidebar-border rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-crimson font-medium"
              >
                <option value="all">All Projects</option>
                {data?.projectsList.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.projectName} ({p.projectCode})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-crimson shrink-0" />
              <span className="text-[11px] font-semibold text-muted-foreground uppercase">Dept:</span>
              <select
                value={stageId}
                onChange={(e) => setStageId(e.target.value)}
                aria-label="Filter by Department"
                className="bg-sidebar border border-sidebar-border rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-crimson font-medium"
              >
                <option value="all">All Departments</option>
                {(data?.departmentsList || data?.departmentStatus || []).map((d) => (
                  <option key={d.stageId} value={String(d.stageId)}>
                    {'stageName' in d ? d.stageName : d.department}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <CalendarIcon className="w-3.5 h-3.5 text-crimson shrink-0" />
              <span className="text-[11px] font-semibold text-muted-foreground uppercase">Date:</span>
              <select
                value={dateRange}
                onChange={(e) => setDateRange(e.target.value)}
                aria-label="Filter by Date Range"
                className="bg-sidebar border border-sidebar-border rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-crimson font-medium"
              >
                <option value="all">All Dates</option>
                <option value="today">Today (IST)</option>
                <option value="this_week">This Week (IST)</option>
                <option value="this_month">This Month (IST)</option>
                <option value="custom">Custom Range</option>
              </select>
            </div>

            {dateRange === 'custom' && (
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="bg-sidebar border border-sidebar-border rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                />
                <span className="text-[11px] text-muted-foreground">to</span>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="bg-sidebar border border-sidebar-border rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                />
              </div>
            )}

            {hasActiveFilters && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleClearFilters}
                className="h-7 px-2 text-xs text-muted-foreground hover:text-white"
              >
                <RotateCcw className="w-3.5 h-3.5 mr-1" /> Clear
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={fetchDashboardData}
              disabled={loading}
              className="h-7 px-2.5 text-xs border-sidebar-border text-white hover:bg-sidebar-accent"
              title="Refresh studio metrics"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </div>

        {/* Loading State */}
        {loading && !data && (
          <div className="flex flex-col items-center justify-center py-24">
            <div className="w-8 h-8 border-2 border-crimson border-t-transparent rounded-full animate-spin mb-4" />
            <p className="text-sm text-muted-foreground">Loading live Studio Production Overview...</p>
          </div>
        )}

        {/* Error State */}
        {error && (
          <div className="p-5 bg-red-950/30 border border-red-800/50 rounded-2xl flex items-center gap-4 text-red-200">
            <AlertCircle className="w-5 h-5 shrink-0 text-crimson" />
            <div>
              <p className="font-bold text-sm">Failed to load dashboard overview</p>
              <p className="text-xs text-red-300/80">{error}</p>
            </div>
            <Button variant="outline" size="sm" onClick={fetchDashboardData} className="ml-auto text-xs border-red-800 text-white">
              Retry
            </Button>
          </div>
        )}

        {data && (
          <div className="space-y-6">
            {/* SECTION A: PRODUCTION OVERVIEW (6 Compact KPI Cards) */}
            <section aria-label="Section A Production Overview" className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-widest">
                  SECTION A — PRODUCTION OVERVIEW
                </h2>
                <span className="text-[11px] text-muted-foreground font-mono">
                  Rule: 1 Bid = 8 Hours · {data.kpi.activeTasks} Active Tasks
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
                <Card
                  className="bg-card border-none p-5 shadow-xl"
                  title="Distinct shots matching the selected project/department/date filters."
                >
                  <div className="flex justify-between items-start mb-2">
                    <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">TOTAL SHOTS</p>
                    <Film className="w-4 h-4 text-crimson shrink-0" />
                  </div>
                  <h3 className="text-3xl font-headline text-white">{data.kpi.totalShots}</h3>
                  <p className="text-[10px] text-muted-foreground mt-1.5 font-semibold">
                    {data.kpi.activeProjects} Active Projects
                  </p>
                </Card>

                <Card
                  className="bg-card border-none p-5 shadow-xl"
                  title="Shots where all active filtered tasks are Completed (StatusID = 4)."
                >
                  <div className="flex justify-between items-start mb-2">
                    <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">COMPLETED SHOTS</p>
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  </div>
                  <div className="flex items-baseline gap-2">
                    <h3 className="text-3xl font-headline text-emerald-400">{completedShotsCount}</h3>
                    <span className="text-xs font-mono text-white font-semibold">{shotCompletionPct}%</span>
                  </div>
                  <div className="mt-2">
                    <Progress value={shotCompletionPct} className="h-1.5 bg-sidebar-accent" />
                  </div>
                </Card>

                <Card
                  className="bg-card border-none p-5 shadow-xl"
                  title="Estimated Bid (EstimatedHours / 8) summed once per completed TaskMaster record."
                >
                  <div className="flex justify-between items-start mb-2">
                    <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">TOTAL COMPLETED BID</p>
                    <Award className="w-4 h-4 text-emerald-300 shrink-0" />
                  </div>
                  <h3 className="text-xl font-headline text-white whitespace-nowrap">{formattedBid(completedBidVal)}</h3>
                  <p className="text-[10px] text-muted-foreground mt-1.5 font-semibold">
                    {formattedBid(data.kpi.totalEstimatedBid)} Total Est.
                  </p>
                </Card>

                <Card
                  className="bg-card border-none p-5 shadow-xl"
                  title="Assigned Target Bid across active TaskAssignment records (TargetHours / 8)."
                >
                  <div className="flex justify-between items-start mb-2">
                    <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">ASSIGNED BID</p>
                    <Briefcase className="w-4 h-4 text-yellow-400 shrink-0" />
                  </div>
                  <h3 className="text-xl font-headline text-yellow-400 whitespace-nowrap">{formattedBid(data.kpi.totalTargetBid)}</h3>
                  <p className="text-[10px] text-muted-foreground mt-1.5 font-semibold">
                    Task Completion: {data.kpi.overallCompletion}%
                  </p>
                </Card>

                <Card
                  className="bg-card border-none p-5 shadow-xl"
                  title="Actual worked execution from TimeLog hours divided by 8."
                >
                  <div className="flex justify-between items-start mb-2">
                    <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">UTILIZED BID</p>
                    <Clock className="w-4 h-4 text-sky-400 shrink-0" />
                  </div>
                  <h3 className="text-xl font-headline text-sky-400 whitespace-nowrap">{formattedBid(data.kpi.totalActualBid)}</h3>
                  <p className="text-[10px] text-muted-foreground mt-1.5 font-semibold">
                    Logged Execution (TimeLog)
                  </p>
                </Card>

                <Link href="/reviews" className="block">
                  <Card
                    className="bg-card border-none p-5 shadow-xl hover:ring-1 hover:ring-amber-400/50 transition-all h-full"
                    title="Tasks currently awaiting supervisor review (Status = Review)."
                  >
                    <div className="flex justify-between items-start mb-2">
                      <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">PENDING REVIEW</p>
                      <FileCheck className="w-4 h-4 text-amber-400 shrink-0" />
                    </div>
                    <h3 className="text-3xl font-headline text-amber-400">{pendingReviewCount}</h3>
                    <p className="text-[10px] text-muted-foreground mt-1.5 font-semibold">
                      {data.attentionRequired.unassignedTasks} Unassigned · {data.attentionRequired.blockedTasks} Rework
                    </p>
                  </Card>
                </Link>
              </div>
            </section>

            {/* SECTION C: INTERNAL & CLIENT QUALITY SUMMARY */}
            <section aria-label="Section C Internal and Client Quality Summary" className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-widest">
                    SECTION C — INTERNAL &amp; CLIENT QUALITY SUMMARY
                  </h2>
                  <span
                    title={quality?.schemaSupport?.clientWorkflowNote || 'Internal approvals read from TaskReview; Kickbacks read from TaskRework.'}
                    className="text-muted-foreground hover:text-white cursor-help"
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                  </span>
                </div>
                {quality?.internalApprovalRate !== null && quality?.internalApprovalRate !== undefined && (
                  <Badge className="bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[11px] font-mono">
                    Internal Approval Rate: {quality.internalApprovalRate}%
                  </Badge>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {/* Internal Workflow Card Group */}
                <Card className="bg-card border border-sidebar-border/50 shadow-xl p-5">
                  <div className="flex items-center gap-2 mb-4 pb-2.5 border-b border-sidebar-border/60">
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                    <h3 className="text-xs font-bold text-white uppercase tracking-wider">Internal Workflow</h3>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div
                      className="p-3.5 rounded-xl bg-sidebar-accent/30 border border-sidebar-border/60"
                      title="Distinct shots with an Approved record in TaskReview."
                    >
                      <span className="text-[10px] font-semibold text-muted-foreground uppercase block">
                        Internal Approved Shots
                      </span>
                      <span className="text-2xl font-headline text-emerald-400 mt-1 block">
                        {quality ? quality.internalApprovedShots : 0}
                      </span>
                    </div>
                    <div
                      className="p-3.5 rounded-xl bg-sidebar-accent/30 border border-sidebar-border/60"
                      title="Internal kickback events recorded in TaskRework (excluding Client Revision entries)."
                    >
                      <span className="text-[10px] font-semibold text-muted-foreground uppercase block">
                        Internal KB
                      </span>
                      <span className="text-2xl font-headline text-amber-400 mt-1 block">
                        {quality ? quality.internalKbs : 0}
                      </span>
                    </div>
                  </div>
                </Card>

                {/* Client Workflow Card Group */}
                <Card className="bg-card border border-sidebar-border/50 shadow-xl p-5 lg:col-span-2">
                  <div className="flex items-center justify-between mb-4 pb-2.5 border-b border-sidebar-border/60">
                    <div className="flex items-center gap-2">
                      <Globe className="w-4 h-4 text-sky-400" />
                      <h3 className="text-xs font-bold text-white uppercase tracking-wider">Client Workflow</h3>
                    </div>
                    {quality?.schemaSupport?.clientSentShots ? (
                      <span className="text-[10px] text-emerald-400/90 font-medium">
                        Tracked via ShotClientSubmission
                      </span>
                    ) : (
                      <span className="text-[10px] text-muted-foreground flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3 text-amber-400/80" />
                        Client submission stages marked N/A until tracked in schema
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div
                      className="p-3.5 rounded-xl bg-sidebar-accent/25 border border-sidebar-border/50"
                      title="Unique shots with at least one valid non-deleted client submission."
                    >
                      <span className="text-[10px] font-semibold text-muted-foreground uppercase block">
                        Client Sent Shots
                      </span>
                      <span className={`text-2xl font-headline mt-1 block ${quality?.clientSentShots !== null && quality?.clientSentShots !== undefined ? 'text-sky-400' : 'text-muted-foreground'}`}>
                        {quality?.clientSentShots ?? 'N/A'}
                      </span>
                    </div>
                    <div
                      className="p-3.5 rounded-xl bg-sidebar-accent/25 border border-sidebar-border/50"
                      title="Unique shots whose latest active client submission status is SENT or REVIEW_PENDING."
                    >
                      <span className="text-[10px] font-semibold text-muted-foreground uppercase block">
                        Client Review Pending
                      </span>
                      <span className={`text-2xl font-headline mt-1 block ${quality?.clientReviewPending !== null && quality?.clientReviewPending !== undefined ? 'text-amber-300' : 'text-muted-foreground'}`}>
                        {quality?.clientReviewPending ?? 'N/A'}
                      </span>
                    </div>
                    <div
                      className="p-3.5 rounded-xl bg-sidebar-accent/25 border border-sidebar-border/50"
                      title="Unique shots whose latest active client submission status is APPROVED."
                    >
                      <span className="text-[10px] font-semibold text-muted-foreground uppercase block">
                        Client Approved Shots
                      </span>
                      <span className={`text-2xl font-headline mt-1 block ${quality?.clientApprovedShots !== null && quality?.clientApprovedShots !== undefined ? 'text-emerald-400' : 'text-muted-foreground'}`}>
                        {quality?.clientApprovedShots ?? 'N/A'}
                      </span>
                    </div>
                    <div
                      className="p-3.5 rounded-xl bg-sidebar-accent/30 border border-rose-500/25"
                      title="Client kickback / revision rounds counted from CLIENT_REVISION decisions."
                    >
                      <span className="text-[10px] font-semibold text-muted-foreground uppercase block">
                        Client KB
                      </span>
                      <span className="text-2xl font-headline text-rose-400 mt-1 block">
                        {quality ? quality.clientKbs : 0}
                      </span>
                    </div>
                  </div>
                </Card>
              </div>
            </section>

            {/* SECTION D: ARTIST & DEPARTMENT PERFORMANCE */}
            <section aria-label="Section D Artist and Department Performance">
              <DirectorPerformanceSection
                departments={data.performance?.departments || []}
                artists={data.performance?.artists || []}
                reconciliation={data.performance?.reconciliation}
                activeFilters={activeFilters}
                selectedStageId={stageId}
              />
            </section>
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
