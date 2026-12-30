"use client";

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { usePersistentPageState, useScrollRestoration } from '@/hooks/usePersistentPageState';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { 
  Layers, 
  RefreshCw, 
  Clock, 
  Filter, 
  Briefcase,
  AlertCircle
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/context/AuthContext';
import { taskService, DepartmentProgressItem } from '@/services/taskService';

export default function DepartmentProgressPage() {
  const { user: authUser, loading: authLoading } = useAuth();
  const authUserId = (authUser as any)?.userId || (authUser as any)?.id || null;

  const [items, setItems] = useState<DepartmentProgressItem[]>([]);
  const [projects, setProjects] = useState<{ id: string; projectCode: string; projectName: string }[]>([]);
  const [scope, setScope] = useState<string | undefined>(undefined);
  const [authorizedDept, setAuthorizedDept] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const {
    state: filterState,
    updateFields: updateFilterState,
    resetState: resetFilterState,
    hydrated,
  } = usePersistentPageState({
    pageKey: '/department-progress',
    urlKeys: ['selectedProjectId', 'dateRange'],
    defaults: {
      selectedProjectId: 'all',
      dateRange: 'all',
    },
  });

  const { selectedProjectId, dateRange } = filterState;
  const setSelectedProjectId = (val: string) => updateFilterState({ selectedProjectId: val });
  const setDateRange = (val: string) => updateFilterState({ dateRange: val });
  const reqSeqRef = useRef(0);
  const matrixTableRef = useRef<HTMLDivElement | null>(null);

  const loadProgressData = useCallback(async () => {
    if (!hydrated || authLoading || !authUserId) return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await taskService.getDepartmentProgressWithMeta({
        projectId: selectedProjectId !== 'all' ? selectedProjectId : undefined,
        dateRange: dateRange !== 'all' ? dateRange : undefined
      });
      if (seq !== reqSeqRef.current) return;
      setItems(res.items || []);
      setProjects(res.projectsList || []);
      setScope(res.scope);
      setAuthorizedDept(res.authorizedDepartment);
    } catch (err: any) {
      if (seq !== reqSeqRef.current) return;
      console.error('[DepartmentProgressPage] Load error:', err);
      setItems([]);
      setScope(undefined);
      setAuthorizedDept(undefined);
      setErrorMsg(err?.response?.data?.message || err?.message || 'Failed to load department progress data.');
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [hydrated, authLoading, authUserId, selectedProjectId, dateRange]);

  useEffect(() => {
    setItems([]);
    setScope(undefined);
    setAuthorizedDept(undefined);
    if (hydrated && !authLoading && authUserId) {
      loadProgressData();
    }
  }, [hydrated, authLoading, authUserId, loadProgressData]);

  useScrollRestoration({
    pageKey: '/department-progress',
    isReady: hydrated && !loading && items.length >= 0,
    tableRef: matrixTableRef,
  });

  const formattedBid = (val?: number) => {
    if (val === undefined || val === null) return '0.00 Bid';
    return `${val.toFixed(2)} Bid`;
  };

  return (
    <DashboardLayout>
      <div className="p-8 space-y-6 pb-24">
        {/* Top Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <Layers className="text-crimson w-5 h-5" />
              <span className="text-xs font-bold text-muted-foreground uppercase tracking-widest">PRODUCTION OPERATIONS</span>
              {(scope === 'department' && authorizedDept) ? (
                <Badge variant="outline" className="border-crimson/40 text-crimson text-[10px] uppercase">
                  {authorizedDept} Department
                </Badge>
              ) : items.length === 1 ? (
                <Badge variant="outline" className="border-crimson/40 text-crimson text-[10px] uppercase">
                  {items[0].department} Department
                </Badge>
              ) : null}
            </div>
            <h1 className="text-4xl font-headline text-white mb-2">Department Production Progress</h1>
            <p className="text-muted-foreground">Departmental throughput, task status distribution, and Bid volume tracking.</p>
          </div>

          <div className="flex items-center gap-3">
            <Button variant="outline" size="sm" onClick={loadProgressData} disabled={loading} className="gap-2 border-sidebar-border">
              <RefreshCw className={cn("w-4 h-4", loading && "animate-spin")} /> Refresh Metrics
            </Button>
          </div>
        </div>

        {errorMsg && (
          <div className="p-4 rounded-xl border border-red-700/50 bg-red-950/30 text-red-200 flex items-center gap-3 text-xs">
            <AlertCircle className="w-4 h-4 text-crimson shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Filter Control Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 bg-card p-4 rounded-xl border border-sidebar-border shadow-md">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <Filter className="w-4 h-4 text-crimson shrink-0" />
              <span className="text-xs text-muted-foreground uppercase font-bold">Project:</span>
              <select
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                className="bg-sidebar border border-sidebar-border rounded-lg px-3 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-crimson"
              >
                <option value="all">All Projects</option>
                {projects.map(p => (
                  <option key={p.id} value={p.id}>{p.projectName} ({p.projectCode})</option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-crimson shrink-0" />
              <span className="text-xs text-muted-foreground uppercase font-bold">Timeframe:</span>
              <select
                value={dateRange}
                onChange={(e) => setDateRange(e.target.value)}
                className="bg-sidebar border border-sidebar-border rounded-lg px-3 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-crimson"
              >
                <option value="all">All Time</option>
                <option value="today">Today</option>
                <option value="this_week">This Week</option>
                <option value="this_month">This Month</option>
              </select>
            </div>
            {(selectedProjectId !== 'all' || dateRange !== 'all') && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => resetFilterState()}
                className="h-8 text-xs border-sidebar-border"
              >
                Clear Filters
              </Button>
            )}
          </div>

          <div className="text-xs font-mono text-muted-foreground">
            Authoritative SQL Server Calculations (1 Bid = 8 Hours)
          </div>
        </div>

        {/* Department Stage Cards Grid */}
        <div className={cn(
          "grid gap-6",
          items.length === 1
            ? "grid-cols-1 md:grid-cols-2 lg:grid-cols-2 max-w-2xl"
            : "grid-cols-1 md:grid-cols-2 lg:grid-cols-4"
        )}>
          {items.map((dept) => (
            <Card key={dept.stageId || dept.department} className="bg-card border-none shadow-xl p-6 space-y-4">
              <div className="flex justify-between items-start">
                <div className="p-3 bg-crimson/10 rounded-xl">
                  <Layers className="text-crimson w-6 h-6" />
                </div>
                <div className="text-right">
                  <p className="text-[10px] font-bold text-muted-foreground uppercase">Completion Rate</p>
                  <h3 className="text-3xl font-headline text-white">{dept.completionRate}%</h3>
                </div>
              </div>

              <div>
                <div className="flex justify-between items-center text-xs mb-1.5">
                  <span className="text-white font-bold text-base">{dept.department}</span>
                  <span className="text-muted-foreground font-mono">{dept.completed} / {dept.totalTasks} Done</span>
                </div>
                <Progress value={dept.completionRate} className="h-2 bg-sidebar-accent" />
              </div>

              <div className="space-y-2 pt-2 border-t border-sidebar-border text-xs">
                <div className="flex justify-between text-muted-foreground">
                  <span>Unassigned Tasks:</span>
                  <span className="font-mono text-amber-400 font-bold">{dept.unassigned}</span>
                </div>
                <div className="flex justify-between text-muted-foreground">
                  <span>In Progress Tasks:</span>
                  <span className="font-mono text-blue-400 font-bold">{dept.inProgress}</span>
                </div>
                <div className="flex justify-between text-muted-foreground">
                  <span>Pending Review:</span>
                  <span className="font-mono text-amber-300 font-bold">{dept.review}</span>
                </div>
                <div className="flex justify-between text-muted-foreground">
                  <span>Rework Tasks:</span>
                  <span className="font-mono text-purple-400 font-bold">{dept.rework}</span>
                </div>
              </div>

              <div className="pt-3 border-t border-sidebar-border grid grid-cols-2 gap-2 text-[11px] font-mono">
                <div>
                  <span className="text-muted-foreground block text-[9px] uppercase">Assigned Bid</span>
                  <span className="text-yellow-400 font-bold">{formattedBid(dept.targetBid)}</span>
                </div>
                <div className="text-right">
                  <span className="text-muted-foreground block text-[9px] uppercase">Utilized Bid</span>
                  <span className="text-emerald-400 font-bold">{formattedBid(dept.actualBid)}</span>
                </div>
              </div>
            </Card>
          ))}
        </div>

        {/* Detailed Department Production Matrix Table */}
        <Card className="bg-card border-none shadow-2xl overflow-hidden">
          <CardHeader className="bg-sidebar-accent/30 border-b border-sidebar-border py-4">
            <CardTitle className="text-white text-base font-bold uppercase tracking-wider font-headline flex items-center gap-2">
              <Briefcase className="w-5 h-5 text-crimson" /> Department Operations Matrix
            </CardTitle>
          </CardHeader>
          <Table
            containerRef={matrixTableRef}
            dataTableScrollId="department-progress-matrix"
            containerClassName="max-h-[60vh]"
          >
            <TableHeader sticky className="bg-[#1b1e25] text-[11px] uppercase font-bold text-muted-foreground">
              <TableRow className="border-sidebar-border h-12 hover:bg-transparent">
                <TableHead className="pl-6 sticky left-0 z-30 bg-[#1b1e25] border-r border-[#262932] shadow-[4px_0_8px_rgba(0,0,0,0.35)] whitespace-nowrap">Department Stage</TableHead>
                <TableHead className="text-center whitespace-nowrap">Total Tasks</TableHead>
                <TableHead className="text-center whitespace-nowrap">Unassigned</TableHead>
                <TableHead className="text-center whitespace-nowrap">Assigned</TableHead>
                <TableHead className="text-center whitespace-nowrap">In Progress</TableHead>
                <TableHead className="text-center whitespace-nowrap">Review</TableHead>
                <TableHead className="text-center whitespace-nowrap">Rework</TableHead>
                <TableHead className="text-center whitespace-nowrap">Completed</TableHead>
                <TableHead className="text-right whitespace-nowrap">Original Bid</TableHead>
                <TableHead className="text-right whitespace-nowrap">Assigned Bid</TableHead>
                <TableHead className="text-right whitespace-nowrap">Utilized Bid</TableHead>
                <TableHead className="pr-6 text-right whitespace-nowrap">Remaining Bid</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((r) => (
                <TableRow key={r.stageId || r.department} className="group border-sidebar-border h-16 bg-[#12141a] hover:bg-[#1a1d25] transition-colors text-xs font-mono">
                  <TableCell className="pl-6 font-bold text-white font-sans text-sm sticky left-0 z-10 bg-[#12141a] group-hover:bg-[#1a1d25] border-r border-[#262932] shadow-[4px_0_8px_rgba(0,0,0,0.35)] whitespace-nowrap">{r.department}</TableCell>
                    <TableCell className="text-center font-bold text-white">{r.totalTasks}</TableCell>
                    <TableCell className="text-center text-amber-400">{r.unassigned}</TableCell>
                    <TableCell className="text-center text-blue-400">{r.assigned}</TableCell>
                    <TableCell className="text-center text-blue-500">{r.inProgress}</TableCell>
                    <TableCell className="text-center text-amber-300">{r.review}</TableCell>
                    <TableCell className="text-center text-purple-400">{r.rework}</TableCell>
                    <TableCell className="text-center text-emerald-400 font-bold">{r.completed}</TableCell>
                    <TableCell className="text-right text-white">{formattedBid(r.estimatedBid)}</TableCell>
                    <TableCell className="text-right text-yellow-400 font-bold">{formattedBid(r.targetBid)}</TableCell>
                    <TableCell className="text-right text-emerald-400 font-bold">{formattedBid(r.actualBid)}</TableCell>
                    <TableCell className="pr-6 text-right text-crimson font-bold">{formattedBid(r.remainingBid)}</TableCell>
                  </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      </div>
    </DashboardLayout>
  );
}
