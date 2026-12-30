"use client";

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { usePersistentPageState, useScrollRestoration } from '@/hooks/usePersistentPageState';
import {
  Film,
  AlertCircle,
  ExternalLink,
  Target,
  RefreshCw,
  Play,
  Pause,
  Send,
  Lock,
  CheckCircle2,
  Clock,
  Search,
  TrendingUp,
  Coffee,
  PauseCircle,
  PlayCircle,
  Calendar,
  X
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useLuminaStore } from '@/lib/store';
import { useAuth } from '@/context/AuthContext';
import { cn } from '@/lib/utils';
import { formatComplexity, getComplexityBadgeClass } from '@/lib/complexity';
import { useToast } from '@/hooks/use-toast';
import Link from 'next/link';
import { taskService, TaskItem, TaskTimeSummary, DailyWorkLimitSummary, ActiveTaskSession } from '@/services/taskService';
import { workStatusService, WorkStatusState } from '@/services/workStatusService';

function formatElapsedHms(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatCompactDuration(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m`;
}

function formatHmPadded(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  return `${hrs}h ${String(mins).padStart(2, '0')}m`;
}

function formatTotalOrRemaining(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  return mins === 0 ? `${hrs}h` : `${hrs}h ${String(mins).padStart(2, '0')}m`;
}

export default function ArtistTasksPage() {
  const { currentUser } = useLuminaStore();
  const { role: authRole, user: authUser, loading: authLoading } = useAuth();
  const { toast } = useToast();
  const router = useRouter();

  const userRole = currentUser?.roleName || currentUser?.role || authRole;
  const canViewEstimatedBid = !['Artist', 'QC Artist'].includes(userRole || '');

  const [artistTasks, setArtistTasks] = useState<TaskItem[]>([]);
  const [summaries, setSummaries] = useState<Record<number, TaskTimeSummary>>({});
  const [loading, setLoading] = useState<boolean>(true);
  const [actionLoading, setActionLoading] = useState<number | null>(null);
  const [dailyLimit, setDailyLimit] = useState<DailyWorkLimitSummary | null>(null);
  const [tasksSyncedAtMs, setTasksSyncedAtMs] = useState<number>(Date.now());
  const [taskTimerTick, setTaskTimerTick] = useState<number>(0);
  const enforcingLimitRef = React.useRef<boolean>(false);
  const [workStatus, setWorkStatus] = useState<WorkStatusState | null>(null);
  const [statusSyncedAtMs, setStatusSyncedAtMs] = useState<number>(Date.now());
  const [statusElapsedTick, setStatusElapsedTick] = useState<number>(0);
  const [statusActionLoading, setStatusActionLoading] = useState<boolean>(false);
  const [todayLeaveNotice, setTodayLeaveNotice] = useState<any | null>(null);
  const [todayHolidayNotice, setTodayHolidayNotice] = useState<any | null>(null);

  // Filter & Search states (persisted per tab & synced to URL)
  const {
    state: filterState,
    updateFields: updateFilterState,
    resetState: resetFilterState,
    hydrated,
  } = usePersistentPageState({
    pageKey: '/tasks',
    urlKeys: ['selectedProjectId', 'dateFilterMode', 'singleDate', 'startDate', 'endDate'],
    defaults: {
      selectedProjectId: 'all',
      searchQuery: '',
      dateFilterMode: 'all' as 'all' | 'single' | 'range',
      singleDate: '',
      startDate: '',
      endDate: '',
    },
  });

  const selectedProjectId = filterState.selectedProjectId;
  const searchQuery = filterState.searchQuery;
  const dateFilterMode = filterState.dateFilterMode;
  const singleDate = filterState.singleDate;
  const startDate = filterState.startDate;
  const endDate = filterState.endDate;

  const setSelectedProjectId = (val: string) => updateFilterState({ selectedProjectId: val });
  const setSearchQuery = (val: string) => updateFilterState({ searchQuery: val });
  const setDateFilterMode = (val: 'all' | 'single' | 'range') => updateFilterState({ dateFilterMode: val });
  const setSingleDate = (val: string) => updateFilterState({ singleDate: val });
  const setStartDate = (val: string) => updateFilterState({ startDate: val });
  const setEndDate = (val: string) => updateFilterState({ endDate: val });

  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const [liveActiveSession, setLiveActiveSession] = useState<ActiveTaskSession | null>(null);

  // Submit for Review Modal state
  const [submitModalOpen, setSubmitModalOpen] = useState(false);
  const [selectedTask, setSelectedTask] = useState<TaskItem | null>(null);
  const [submissionRemarks, setSubmissionRemarks] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);

  const artistId = (authUser as any)?.userId || (authUser as any)?.id || currentUser?.userId || currentUser?.id;

  // Clear previous user's workbench state immediately if authenticated artistId changes
  useEffect(() => {
    setArtistTasks([]);
    setSummaries({});
    setDailyLimit(null);
    setLiveActiveSession(null);
    setWorkStatus(null);
    setTodayLeaveNotice(null);
    setTodayHolidayNotice(null);
    setTaskTimerTick(0);
    setStatusElapsedTick(0);
  }, [artistId]);

  const activeDateRange = React.useMemo(() => {
    if (dateFilterMode === 'single' && singleDate) {
      return { startDate: singleDate, endDate: singleDate };
    }
    if (dateFilterMode === 'range' && startDate && endDate && startDate <= endDate) {
      return { startDate, endDate };
    }
    if (dateFilterMode === 'range' && startDate && !endDate) {
      return { startDate, endDate: startDate };
    }
    if (dateFilterMode === 'range' && !startDate && endDate) {
      return { startDate: endDate, endDate };
    }
    return null;
  }, [dateFilterMode, singleDate, startDate, endDate]);

  const dateRangeInvalid = dateFilterMode === 'range' && Boolean(startDate && endDate && startDate > endDate);

  const loadArtistTasks = useCallback(async () => {
    if (!artistId) return;
    if (dateRangeInvalid) return;
    setLoading(true);
    try {
      const [workbenchData, wsState] = await Promise.all([
        taskService.getArtistWorkbenchData(artistId, activeDateRange || undefined),
        workStatusService.getMyStatus()
      ]);
      const items = workbenchData.items || [];
      setArtistTasks(items);
      setLiveActiveSession(workbenchData.activeTask || null);
      setTodayLeaveNotice(workbenchData.todayLeave || null);
      setTodayHolidayNotice(workbenchData.todayHoliday || null);
      if (workbenchData.dailyLimit) {
        setDailyLimit(workbenchData.dailyLimit);
        if (workbenchData.dailyLimit.autoPausedTask) {
          toast({
            title: 'Daily 9-Hour Limit Reached',
            description: `${workbenchData.dailyLimit.autoPausedTask.taskCode} was automatically paused after reaching your 9-hour daily working limit. Next working session resets ${workbenchData.dailyLimit.nextResetDisplay}.`,
            variant: 'destructive'
          });
        }
      }
      setTasksSyncedAtMs(Date.now());
      setTaskTimerTick(0);
      enforcingLimitRef.current = false;

      // Build task time summaries cleanly from server payload (single authoritative source)
      const summaryMap: Record<number, TaskTimeSummary> = {};
      items.forEach((t) => {
        const hasActive = Boolean(t.hasActiveSession);
        summaryMap[t.taskId] = {
          success: true,
          taskId: t.taskId,
          estimatedHours: t.estimatedHours ?? null,
          estimatedBid: t.estimatedBid ?? null,
          targetHours: t.targetHours || 0,
          targetBid: t.targetBid || 0,
          actualWorkedHours: t.actualHours || 0,
          actualWorkedMinutes: t.actualMinutes || 0,
          remainingHours: t.remainingHours || 0,
          sessionCount: t.sessionCount || 0,
          activeSession: hasActive ? {
            timeLogId: Number(t.activeTimeLogId || 0),
            userId: Number(artistId),
            startTime: String(t.activeSessionStartTime || ''),
            elapsedSeconds: Number(t.activeElapsedSeconds || 0)
          } : null
        };
      });
      setSummaries(summaryMap);

      if (wsState) {
        setWorkStatus(wsState);
        setStatusSyncedAtMs(Date.now());
        setStatusElapsedTick(0);
      }

    } catch (err) {
      console.error('[ArtistTasksPage] Error loading tasks:', err);
      toast({ title: 'Error', description: 'Failed to load assigned tasks', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, [artistId, activeDateRange, dateRangeInvalid, toast]);

  useEffect(() => {
    if (hydrated && !authLoading && artistId) {
      loadArtistTasks();
    }
  }, [hydrated, authLoading, artistId, loadArtistTasks]);

  useScrollRestoration({
    pageKey: '/tasks',
    isReady: hydrated && !loading,
    tableRef: tableContainerRef,
  });

  const activeTask = React.useMemo(() => {
    const fromList = artistTasks.find((t) => Boolean(t.hasActiveSession) && Number(t.statusId) !== 4 && Number(t.statusId) !== 3);
    if (fromList) return fromList;
    if (liveActiveSession) {
      return {
        taskId: liveActiveSession.taskId,
        taskCode: liveActiveSession.taskCode,
        taskName: liveActiveSession.taskName,
        shotCode: liveActiveSession.shotCode || '',
        activeElapsedSeconds: liveActiveSession.elapsedSeconds,
      } as TaskItem;
    }
    return null;
  }, [artistTasks, liveActiveSession]);

  useEffect(() => {
    if (!activeTask) {
      setTaskTimerTick(0);
      return;
    }
    const timer = setInterval(() => {
      setTaskTimerTick(Math.max(0, Math.floor((Date.now() - tasksSyncedAtMs) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [activeTask, tasksSyncedAtMs]);

  const dailyLimitSeconds = dailyLimit?.limitSeconds || 9 * 3600;
  const liveWorkingSeconds = React.useMemo(() => {
    const base = dailyLimit?.workingSeconds ?? dailyLimit?.usedSeconds ?? 0;
    return activeTask ? base + taskTimerTick : base;
  }, [dailyLimit?.workingSeconds, dailyLimit?.usedSeconds, activeTask, taskTimerTick]);

  const liveIdleSeconds = React.useMemo(() => {
    const base = dailyLimit?.idleSeconds ?? 0;
    const isIdleActive = !activeTask && workStatus?.currentStatus === 'IDLE' && Boolean(workStatus?.activeSession);
    return isIdleActive ? base + statusElapsedTick : base;
  }, [dailyLimit?.idleSeconds, activeTask, workStatus?.currentStatus, workStatus?.activeSession, statusElapsedTick]);

  const liveBreakSeconds = React.useMemo(() => {
    const base = dailyLimit?.breakSeconds ?? 0;
    const isBreakActive = !activeTask && workStatus?.currentStatus === 'BREAK' && Boolean(workStatus?.activeSession);
    return isBreakActive ? base + statusElapsedTick : base;
  }, [dailyLimit?.breakSeconds, activeTask, workStatus?.currentStatus, workStatus?.activeSession, statusElapsedTick]);

  const liveDailyUsedSeconds = liveWorkingSeconds + liveIdleSeconds + liveBreakSeconds;
  const liveDailyRemainingSeconds = Math.max(0, dailyLimitSeconds - liveDailyUsedSeconds);
  const liveDailyUtilizationPct = dailyLimitSeconds > 0
    ? Math.min(100, Math.round((liveDailyUsedSeconds / dailyLimitSeconds) * 1000) / 10)
    : 0;

  const { workingBarPct, idleBarPct, breakBarPct } = React.useMemo(() => {
    if (dailyLimitSeconds <= 0) {
      return { workingBarPct: 0, idleBarPct: 0, breakBarPct: 0 };
    }
    const rawW = (liveWorkingSeconds / dailyLimitSeconds) * 100;
    const rawI = (liveIdleSeconds / dailyLimitSeconds) * 100;
    const rawB = (liveBreakSeconds / dailyLimitSeconds) * 100;
    const rawSum = rawW + rawI + rawB;
    const scale = rawSum > 100 ? 100 / rawSum : 1;
    return {
      workingBarPct: rawW * scale,
      idleBarPct: rawI * scale,
      breakBarPct: rawB * scale,
    };
  }, [liveWorkingSeconds, liveIdleSeconds, liveBreakSeconds, dailyLimitSeconds]);

  const isDailyLimitReached = Boolean(
    dailyLimit?.roleEnforced &&
    (dailyLimit.limitReached || (liveDailyUsedSeconds >= dailyLimitSeconds))
  );

  // Automatic backend enforcement when the live timer reaches the 9-hour daily limit
  useEffect(() => {
    if (
      activeTask &&
      dailyLimit?.roleEnforced &&
      liveDailyUsedSeconds >= dailyLimitSeconds &&
      !enforcingLimitRef.current
    ) {
      enforcingLimitRef.current = true;
      taskService.enforceDailyLimit().then(async (res) => {
        toast({
          title: 'Daily 9-Hour Limit Reached',
          description: res?.autoPausedTask
            ? `${res.autoPausedTask.taskCode} has been automatically paused (${res.autoPausedTask.hoursWorked}h logged). Work resumes ${res.nextResetDisplay}.`
            : `You have reached the 9-hour daily working limit. Work resumes on the next working day.`,
          variant: 'destructive'
        });
        await loadArtistTasks();
        router.refresh();
      });
    }
  }, [activeTask, dailyLimit?.roleEnforced, liveDailyUsedSeconds, dailyLimitSeconds, loadArtistTasks, router, toast]);

  useEffect(() => {
    if (!workStatus?.activeSession) {
      setStatusElapsedTick(0);
      return;
    }
    const timer = setInterval(() => {
      setStatusElapsedTick(Math.max(0, Math.floor((Date.now() - statusSyncedAtMs) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [workStatus?.activeSession, statusSyncedAtMs]);

  const handleWorkStatusAction = async (action: 'BREAK' | 'IDLE' | 'RESUME') => {
    setStatusActionLoading(true);
    try {
      const res =
        action === 'BREAK'
          ? await workStatusService.startBreak()
          : action === 'IDLE'
          ? await workStatusService.startIdle()
          : await workStatusService.resumeWork();

      if (!res.success) {
        toast({
          title: 'Work Status Error',
          description: res.message || 'Could not update work status.',
          variant: 'destructive'
        });
        const fresh = await workStatusService.getMyStatus();
        if (fresh) {
          setWorkStatus(fresh);
          setStatusSyncedAtMs(Date.now());
          setStatusElapsedTick(0);
        }
        return;
      }

      setWorkStatus(res);
      setStatusSyncedAtMs(Date.now());
      setStatusElapsedTick(0);

      toast({
        title: action === 'RESUME' ? 'Work Resumed' : `${res.statusLabel} Started`,
        description: res.message || (action === 'RESUME' ? 'Back in Working status. Start a task timer when ready.' : undefined)
      });

      if (action === 'BREAK' || action === 'IDLE' || action === 'RESUME') {
        // Refresh daily working/idle/break totals and task timers after status transition
        loadArtistTasks();
      }
    } finally {
      setStatusActionLoading(false);
    }
  };

  const handleStartWork = async (taskId: number) => {
    setActionLoading(taskId);
    const res = await taskService.startWorkSession(taskId);
    setActionLoading(null);

    if (res.success) {
      toast({ title: 'Session Started', description: 'Timer is now active for this task.' });
      await loadArtistTasks();
      router.refresh();
    } else {
      toast({
        title: 'Cannot Start Task',
        description: res.message || 'Failed to start session',
        variant: 'destructive'
      });
      await loadArtistTasks();
    }
  };

  const handleStopWork = async (taskId: number) => {
    setActionLoading(taskId);
    const res = await taskService.stopWorkSession(taskId);
    setActionLoading(null);

    if (res.success) {
      const hrs = res.timeLog?.hoursWorked || 0;
      toast({ title: 'Task Paused', description: `Session paused. Recorded ${hrs} hrs of work time. You can now start another task.` });
      await loadArtistTasks();
      router.refresh();
    } else {
      toast({
        title: 'Work Session Error',
        description: res.message || 'Failed to pause session',
        variant: 'destructive'
      });
      await loadArtistTasks();
    }
  };

  const handleOpenSubmitModal = (task: TaskItem) => {
    setSelectedTask(task);
    setSubmissionRemarks('');
    setSubmitModalOpen(true);
  };

  const handleSubmitForReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTask) return;

    setSubmittingReview(true);
    const res = await taskService.submitTaskForReview(selectedTask.taskId, submissionRemarks);
    setSubmittingReview(false);

    if (res.success) {
      toast({
        title: 'Submitted for Review',
        description: `Task ${selectedTask.taskCode} has been sent to review queue.`
      });
      setSubmitModalOpen(false);
      setSelectedTask(null);
      setSubmissionRemarks('');
      await loadArtistTasks();
      router.refresh();
    } else {
      toast({
        title: 'Submission Error',
        description: res.message || 'Failed to submit task for review',
        variant: 'destructive'
      });
    }
  };

  // Extract unique projects from assigned tasks for the Project Filter
  const projectOptions = React.useMemo(() => {
    const map = new Map<number, string>();
    artistTasks.forEach((t) => {
      if (t.projectId) {
        const name = t.projectName || t.projectCode || `Project #${t.projectId}`;
        map.set(t.projectId, name);
      }
    });
    return Array.from(map.entries())
      .map(([id, name]) => ({ id: String(id), name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [artistTasks]);

  // Filter tasks by selected project (metrics update based on selected project)
  const projectFilteredTasks = React.useMemo(() => {
    if (selectedProjectId === 'all') return artistTasks;
    return artistTasks.filter((t) => String(t.projectId) === selectedProjectId);
  }, [artistTasks, selectedProjectId]);

  // Combine project filter and search query (Shot Name, Task Code, Task Name)
  const visibleTasks = React.useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return projectFilteredTasks;
    return projectFilteredTasks.filter((t) => {
      const shotMatch = (t.shotCode || '').toLowerCase().includes(query);
      const taskCodeMatch = (t.taskCode || '').toLowerCase().includes(query);
      const taskNameMatch = (t.taskName || '').toLowerCase().includes(query);
      return shotMatch || taskCodeMatch || taskNameMatch;
    });
  }, [projectFilteredTasks, searchQuery]);

  // Helper to calculate individual task bid and logged time metrics
  const getTaskMetrics = (t: TaskItem) => {
    const estBid = t.estimatedBid !== undefined && t.estimatedBid !== null
      ? t.estimatedBid
      : (t.estimatedHours ? t.estimatedHours / 8 : 0);

    let tgtBid = t.targetBid !== undefined && t.targetBid !== null
      ? t.targetBid
      : (t.targetHours ? t.targetHours / 8 : 0);

    if (t.assignmentsJson) {
      try {
        const assignments = typeof t.assignmentsJson === 'string'
          ? JSON.parse(t.assignmentsJson)
          : t.assignmentsJson;
        if (Array.isArray(assignments)) {
          const artistAssignment = assignments.find((a: any) => Number(a.userId) === Number(artistId));
          if (artistAssignment && artistAssignment.targetHours !== undefined) {
            tgtBid = artistAssignment.targetHours / 8;
          }
        }
      } catch (e) {}
    }

    const summary = summaries[t.taskId];
    const hasActive = Boolean(t.hasActiveSession ?? summary?.activeSession);
    const baseActualHrs = summary ? summary.actualWorkedHours : (t.actualHours || 0);
    const actualHrs = hasActive ? (baseActualHrs + (taskTimerTick / 3600)) : baseActualHrs;
    const actBid = actualHrs / 8;
    const tgtHrs = t.targetHours !== undefined ? t.targetHours : (tgtBid * 8);
    const remainingHrs = tgtHrs - actualHrs;
    const progressPct = tgtHrs > 0 ? Math.min(100, Math.round((actualHrs / tgtHrs) * 1000) / 10) : 0;

    return { estBid, tgtBid, tgtHrs, actualHrs, actBid, remainingHrs, progressPct, summary };
  };

  // Dynamically compute KPI card metrics from projectFilteredTasks
  const { totalAssignedBid, totalTargetBid, totalUtilizedBid, remainingBid, utilizationPercent } = React.useMemo(() => {
    let sumEst = 0;
    let sumTgt = 0;
    let sumAct = 0;

    projectFilteredTasks.forEach((t) => {
      const m = getTaskMetrics(t);
      sumEst += m.estBid;
      sumTgt += m.tgtBid;
      sumAct += m.actBid;
    });

    const rem = sumTgt - sumAct;
    // Safe calculation for utilization % handling zero assigned bid safely
    const utilPct = sumTgt > 0 ? (sumAct / sumTgt) * 100 : 0;

    return {
      totalAssignedBid: canViewEstimatedBid ? sumEst : 0,
      totalTargetBid: sumTgt,
      totalUtilizedBid: sumAct,
      remainingBid: rem,
      utilizationPercent: utilPct,
    };
  }, [projectFilteredTasks, summaries, canViewEstimatedBid, artistId]);

  return (
    <DashboardLayout>
      <div className="p-8 space-y-8">
        <div className="flex flex-col lg:flex-row lg:justify-between lg:items-end gap-4">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <Film className="text-crimson w-5 h-5" />
              <span className="text-xs font-bold text-muted-foreground uppercase tracking-widest">Artist Production Hub</span>
            </div>
            <h1 className="text-4xl font-headline text-white mb-2">My Workbench</h1>
            <p className="text-muted-foreground">Managing your real shot-based pipeline assignments and work time.</p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Compact Manual Work Status Control */}
            <div className="flex flex-wrap items-center gap-2.5 bg-sidebar-accent/40 border border-sidebar-border rounded-xl px-3.5 py-2 shadow-sm">
              {(() => {
                const status = workStatus?.currentStatus || 'WORKING';
                const activeSec = (workStatus?.activeSession?.elapsedSeconds ?? 0) + statusElapsedTick;
                const todayBrk = (workStatus?.todayBreakSeconds ?? 0) + (status === 'BREAK' ? statusElapsedTick : 0);
                const todayIdle = (workStatus?.todayIdleSeconds ?? 0) + (status === 'IDLE' ? statusElapsedTick : 0);
                const isBreak = status === 'BREAK';
                const isIdle = status === 'IDLE';
                return (
                  <>
                    <div className="flex items-center gap-2 pr-2 border-r border-sidebar-border/70">
                      <span
                        className={cn(
                          "w-2.5 h-2.5 rounded-full shrink-0",
                          isBreak ? "bg-amber-400 animate-pulse" :
                          isIdle ? "bg-orange-400 animate-pulse" :
                          "bg-emerald-400"
                        )}
                      />
                      <div className="leading-tight">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] uppercase font-bold text-muted-foreground">Status:</span>
                          <span
                            className={cn(
                              "text-xs font-bold uppercase tracking-wide",
                              isBreak ? "text-amber-400" : isIdle ? "text-orange-400" : "text-emerald-400"
                            )}
                          >
                            {isBreak ? 'On Break' : isIdle ? 'Idle' : 'Working'}
                          </span>
                        </div>
                        <p className="text-[10px] font-mono text-muted-foreground mt-0.5">
                          {(isBreak || isIdle)
                            ? `Elapsed ${formatElapsedHms(activeSec)}`
                            : `Today Brk ${formatCompactDuration(todayBrk)} • Idle ${formatCompactDuration(todayIdle)}`}
                        </p>
                      </div>
                    </div>

                    {status === 'WORKING' ? (
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={statusActionLoading}
                          onClick={() => handleWorkStatusAction('BREAK')}
                          className="h-8 px-2.5 text-xs border-amber-500/40 text-amber-300 hover:bg-amber-500/20 hover:text-amber-200 gap-1.5"
                        >
                          <Coffee className="w-3.5 h-3.5" /> Start Break
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={statusActionLoading}
                          onClick={() => handleWorkStatusAction('IDLE')}
                          className="h-8 px-2.5 text-xs border-orange-500/40 text-orange-300 hover:bg-orange-500/20 hover:text-orange-200 gap-1.5"
                        >
                          <PauseCircle className="w-3.5 h-3.5" /> Start Idle
                        </Button>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        disabled={statusActionLoading}
                        onClick={() => handleWorkStatusAction('RESUME')}
                        className="h-8 px-3 text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-semibold gap-1.5"
                      >
                        <PlayCircle className="w-3.5 h-3.5" /> Resume Work
                      </Button>
                    )}
                  </>
                );
              })()}
            </div>

            <Button variant="outline" size="sm" onClick={loadArtistTasks} disabled={loading} className="gap-2 border-sidebar-border">
              <RefreshCw className={cn("w-4 h-4", loading && "animate-spin")} /> Refresh Workbench
            </Button>
          </div>
        </div>

        {(todayHolidayNotice || todayLeaveNotice) && (
          <div className="space-y-2">
            {todayHolidayNotice && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 py-2.5 text-xs text-sky-200">
                <div className="flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>
                    <strong className="font-semibold text-sky-100">Studio Holiday Today:</strong>{' '}
                    {todayHolidayNotice.holidayName} ({todayHolidayNotice.dayPortionLabel || 'Full Day'})
                    {todayHolidayNotice.description ? ` — ${todayHolidayNotice.description}` : ''}
                  </span>
                </div>
                <Link href="/leaves" className="text-sky-300 underline hover:text-sky-200 font-medium">
                  View Holiday Calendar
                </Link>
              </div>
            )}
            {todayLeaveNotice && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    <strong className="font-semibold text-amber-100">Approved Leave Active Today:</strong>{' '}
                    {todayLeaveNotice.leaveType} ({todayLeaveNotice.dayPortionLabel}) • {todayLeaveNotice.fromDate} to {todayLeaveNotice.toDate}. Logging production time on an approved leave date will be flagged for HR attendance review.
                  </span>
                </div>
                <Link href="/leaves" className="text-amber-300 underline hover:text-amber-200 font-medium">
                  Manage Leave
                </Link>
              </div>
            )}
          </div>
        )}

        {/* KPI Cards: Preserving existing cards and adding Total Utilized Bid, Remaining Bid, Utilization % */}
        <div className={cn(
          "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6",
          canViewEstimatedBid ? "xl:grid-cols-7" : "xl:grid-cols-6"
        )}>
          {canViewEstimatedBid && (
            <Card className="bg-card border-none p-5 shadow-lg">
              <p className="text-xs font-bold text-muted-foreground uppercase">Original Bid</p>
              <h3 className="text-3xl font-headline text-white mt-1">{totalAssignedBid.toFixed(2)} Bid</h3>
            </Card>
          )}
          <Card className="bg-card border-none p-5 shadow-lg">
            <p className="text-xs font-bold text-muted-foreground uppercase">Total Assigned Bid</p>
            <h3 className="text-3xl font-headline text-blue-500 mt-1">{totalTargetBid.toFixed(2)} Bid</h3>
          </Card>
          <Card className="bg-card border-none p-5 shadow-lg">
            <p className="text-xs font-bold text-muted-foreground uppercase">Total Utilized Bid</p>
            <h3 className="text-3xl font-headline text-crimson mt-1">{totalUtilizedBid.toFixed(2)} Bid</h3>
          </Card>
          <Card className="bg-card border-none p-5 shadow-lg">
            <p className="text-xs font-bold text-muted-foreground uppercase">Remaining Bid</p>
            <h3 className={cn("text-3xl font-headline mt-1", remainingBid < 0 ? "text-red-400" : "text-emerald-400")}>
              {remainingBid.toFixed(2)} Bid
            </h3>
          </Card>
          <Card className="bg-card border-none p-5 shadow-lg">
            <p className="text-xs font-bold text-muted-foreground uppercase">Utilization %</p>
            <h3 className={cn("text-3xl font-headline mt-1", utilizationPercent > 100 ? "text-red-400" : "text-amber-400")}>
              {utilizationPercent.toFixed(1)}%
            </h3>
          </Card>
          <Card className="bg-card border-none p-5 shadow-lg">
            <p className="text-xs font-bold text-muted-foreground uppercase">Assigned Tasks</p>
            <h3 className="text-3xl font-headline text-yellow-500 mt-1">{projectFilteredTasks.length}</h3>
          </Card>
          <Card className="bg-card border-none p-5 shadow-lg">
            <div className="flex justify-between items-start">
              <div>
                <p className="text-xs font-bold text-muted-foreground uppercase">Active Roster</p>
                <h3 className="text-3xl font-headline text-green-500 mt-1">Ready</h3>
              </div>
              <Target className="text-green-500 w-5 h-5" />
            </div>
          </Card>
        </div>

        {/* Daily Working Capacity (9-Hour Limit: Working + Idle + Break) + Active Task Banner */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <Card className={cn(
            "lg:col-span-5 border p-4 shadow-md transition-colors",
            isDailyLimitReached
              ? "bg-red-500/10 border-red-500/40"
              : liveDailyUtilizationPct >= 85
                ? "bg-amber-500/10 border-amber-500/30"
                : "bg-card/80 border-sidebar-border"
          )}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] uppercase font-bold tracking-wider text-muted-foreground">
                  Daily Working Time (9h Workday Limit)
                </p>
                <div className="flex items-baseline gap-2 mt-1">
                  <span className={cn(
                    "text-xl font-headline font-mono",
                    isDailyLimitReached ? "text-red-400" : "text-white"
                  )}>
                    Total: {formatTotalOrRemaining(liveDailyUsedSeconds)} / {dailyLimit?.limitDisplay || '9h'}
                  </span>
                  <span className="text-xs font-mono text-muted-foreground">
                    ({liveDailyUtilizationPct.toFixed(1)}%)
                  </span>
                </div>
              </div>
              {isDailyLimitReached ? (
                <Badge className="bg-red-500/20 text-red-300 border border-red-500/40 uppercase text-[10px] font-bold">
                  Daily Limit Reached
                </Badge>
              ) : (
                <div className="text-right">
                  <p className="text-[10px] uppercase font-bold text-muted-foreground">Remaining</p>
                  <p className="text-sm font-mono font-bold text-emerald-400">
                    {formatTotalOrRemaining(liveDailyRemainingSeconds)}
                  </p>
                </div>
              )}
            </div>

            <div
              className="h-2.5 w-full rounded-full bg-sidebar-accent overflow-hidden mt-3 flex"
              role="progressbar"
              aria-valuenow={Math.round(liveDailyUtilizationPct)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Daily Working Time Progress"
            >
              {workingBarPct > 0 && (
                <div
                  data-testid="daily-bar-working"
                  title={`Working: ${formatHmPadded(liveWorkingSeconds)}`}
                  className="h-full bg-emerald-500 transition-all duration-300 shrink-0"
                  style={{ width: `${workingBarPct}%` }}
                />
              )}
              {idleBarPct > 0 && (
                <div
                  data-testid="daily-bar-idle"
                  title={`Idle: ${formatHmPadded(liveIdleSeconds)}`}
                  className="h-full bg-orange-500 transition-all duration-300 shrink-0"
                  style={{ width: `${idleBarPct}%` }}
                />
              )}
              {breakBarPct > 0 && (
                <div
                  data-testid="daily-bar-break"
                  title={`Break: ${formatHmPadded(liveBreakSeconds)}`}
                  className="h-full bg-blue-500 transition-all duration-300 shrink-0"
                  style={{ width: `${breakBarPct}%` }}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 mt-2.5 text-xs font-mono">
              <span className="inline-flex items-center gap-1.5 text-emerald-300">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 shrink-0" />
                Working: {formatHmPadded(liveWorkingSeconds)}
              </span>
              <span className="inline-flex items-center gap-1.5 text-orange-300">
                <span className="w-2.5 h-2.5 rounded-sm bg-orange-500 shrink-0" />
                Idle: {formatHmPadded(liveIdleSeconds)}
              </span>
              <span className="inline-flex items-center gap-1.5 text-blue-300">
                <span className="w-2.5 h-2.5 rounded-sm bg-blue-500 shrink-0" />
                Break: {formatHmPadded(liveBreakSeconds)}
              </span>
            </div>

            <p className="text-[11px] text-muted-foreground mt-2">
              {isDailyLimitReached
                ? `Active work is locked until next working session: ${dailyLimit?.nextResetDisplay || 'Next working day'}`
                : `Includes Working + Idle + Break time • Next reset: ${dailyLimit?.nextResetDisplay || 'Next working day'}`}
            </p>
          </Card>

          <Card className={cn(
            "lg:col-span-7 border p-4 shadow-md transition-colors flex flex-col justify-center",
            isDailyLimitReached
              ? "bg-red-500/5 border-red-500/30"
              : activeTask
                ? "bg-blue-500/10 border-blue-500/30"
                : "bg-card/60 border-sidebar-border"
          )}>
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              {isDailyLimitReached ? (
                <div className="flex items-start gap-3">
                  <Lock className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs uppercase font-bold tracking-wider text-red-300">
                      Daily 9-Hour Working Limit Reached
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Productive timers have been automatically paused for today. You can still view tasks, history, reports, and notifications. Allowance restores {dailyLimit?.nextResetDisplay || 'on the next working day'}.
                    </p>
                  </div>
                </div>
              ) : activeTask ? (
                <>
                  <div className="flex items-center gap-3">
                    <span className="w-3 h-3 rounded-full bg-blue-400 animate-ping shrink-0" />
                    <div>
                      <p className="text-[11px] uppercase font-bold tracking-wider text-blue-300">
                        Currently Active Task (Only 1 active task allowed at a time)
                      </p>
                      <div className="flex flex-wrap items-center gap-2 mt-0.5">
                        <span className="text-white font-mono font-bold text-base">{activeTask.taskCode}</span>
                        <span className="text-muted-foreground text-xs">• Shot {activeTask.shotCode}</span>
                        <Badge variant="outline" className="font-mono text-xs border-blue-500/40 text-blue-300 bg-blue-500/10">
                          {formatElapsedHms((activeTask.activeElapsedSeconds || 0) + taskTimerTick)}
                        </Badge>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleStopWork(activeTask.taskId)}
                      disabled={actionLoading === activeTask.taskId}
                      className="border-amber-500/40 text-amber-300 hover:bg-amber-500/20 gap-1.5 text-xs"
                    >
                      <Pause className="w-3.5 h-3.5" /> Pause Active Task
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => handleOpenSubmitModal(activeTask)}
                      disabled={actionLoading === activeTask.taskId}
                      className="bg-crimson hover:bg-crimson/80 text-white gap-1.5 text-xs"
                    >
                      <Send className="w-3.5 h-3.5" /> Submit for Review
                    </Button>
                  </div>
                </>
              ) : (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>
                    No task is currently active. Start or resume any Assigned, Paused, or Rework task below (Pending Review tasks do not block new work).
                  </span>
                </div>
              )}
            </div>
          </Card>
        </div>

        {/* Project Filter, Date Filter and Search Bar above the table */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
            <div className="flex flex-1 flex-wrap gap-3 items-stretch sm:items-center">
              {/* Project Filter Dropdown */}
              <div className="w-full sm:w-56">
                <select
                  aria-label="Filter by project"
                  value={selectedProjectId}
                  onChange={(e) => setSelectedProjectId(e.target.value)}
                  className="w-full h-10 px-3 rounded-md bg-card border border-sidebar-border text-white text-sm focus:outline-none focus:ring-2 focus:ring-crimson"
                >
                  <option value="all">All Projects</option>
                  {projectOptions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Date Filter Mode + Pickers */}
              <div className="flex flex-wrap items-center gap-2 bg-card/70 border border-sidebar-border rounded-md px-2.5 py-1">
                <Calendar className="w-4 h-4 text-crimson shrink-0" />
                <select
                  aria-label="Date filter mode"
                  data-testid="workbench-date-mode"
                  value={dateFilterMode}
                  onChange={(e) => {
                    const next = e.target.value as 'all' | 'single' | 'range';
                    if (next === 'all') {
                      updateFilterState({ dateFilterMode: 'all', singleDate: '', startDate: '', endDate: '' });
                    } else if (next === 'single' && !singleDate) {
                      const todayYmd = new Date().toISOString().slice(0, 10);
                      updateFilterState({ dateFilterMode: 'single', singleDate: todayYmd });
                    } else if (next === 'range' && !startDate && !endDate) {
                      const todayYmd = new Date().toISOString().slice(0, 10);
                      updateFilterState({ dateFilterMode: 'range', startDate: `${todayYmd.slice(0, 7)}-01`, endDate: todayYmd });
                    } else {
                      setDateFilterMode(next);
                    }
                  }}
                  className="h-8 px-2 rounded bg-sidebar border border-sidebar-border text-white text-xs focus:outline-none focus:ring-2 focus:ring-crimson"
                >
                  <option value="all">All Dates</option>
                  <option value="single">Specific Date</option>
                  <option value="range">Date Range</option>
                </select>

                {dateFilterMode === 'single' && (
                  <Input
                    type="date"
                    aria-label="Select specific date"
                    data-testid="workbench-single-date"
                    value={singleDate}
                    onChange={(e) => setSingleDate(e.target.value)}
                    className="h-8 w-40 px-2 text-xs bg-sidebar border-sidebar-border text-white"
                  />
                )}

                {dateFilterMode === 'range' && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Input
                      type="date"
                      aria-label="From date"
                      data-testid="workbench-start-date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      className="h-8 w-36 px-2 text-xs bg-sidebar border-sidebar-border text-white"
                    />
                    <span className="text-xs text-muted-foreground">to</span>
                    <Input
                      type="date"
                      aria-label="To date"
                      data-testid="workbench-end-date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      className="h-8 w-36 px-2 text-xs bg-sidebar border-sidebar-border text-white"
                    />
                  </div>
                )}
              </div>

              {/* Search Input */}
              <div className="relative flex-1 min-w-[200px] max-w-sm">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                  type="text"
                  placeholder="Search by Shot Name or Task Code..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-9 bg-card border-sidebar-border text-white placeholder:text-muted-foreground h-10"
                />
              </div>
            </div>

            {(selectedProjectId !== 'all' || searchQuery.trim() !== '' || Boolean(activeDateRange) || dateFilterMode !== 'all') && (
              <div className="flex flex-wrap items-center gap-2.5">
                {activeDateRange && (
                  <Badge
                    variant="outline"
                    data-testid="workbench-active-date-badge"
                    className="bg-crimson/15 border-crimson/40 text-white text-xs py-1 px-2.5 gap-1.5 font-mono"
                  >
                    <Calendar className="w-3 h-3 text-crimson" />
                    {activeDateRange.startDate === activeDateRange.endDate
                      ? `Date: ${activeDateRange.startDate.split('-').reverse().join('/')}`
                      : `Range: ${activeDateRange.startDate.split('-').reverse().join('/')} → ${activeDateRange.endDate.split('-').reverse().join('/')}`}
                  </Badge>
                )}
                <span className="text-xs text-muted-foreground">
                  Showing {visibleTasks.length} of {artistTasks.length} tasks
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  data-testid="workbench-clear-filters"
                  onClick={() => resetFilterState()}
                  className="h-8 text-xs border-sidebar-border text-muted-foreground hover:text-white gap-1"
                >
                  <X className="w-3.5 h-3.5" />
                  Clear Filter
                </Button>
              </div>
            )}
          </div>
          {dateRangeInvalid && (
            <p className="text-xs text-red-400">From date must be before or equal to To date.</p>
          )}
        </div>

        <Card className="bg-card border-none overflow-hidden shadow-2xl">
          {(artistTasks.length > 0 && visibleTasks.length > 0) ? (
              <Table
                containerRef={tableContainerRef}
                dataTableScrollId="my-tasks-table"
                containerClassName="max-h-[65vh]"
              >
                <TableHeader sticky className="bg-[#1b1e25] border-b border-sidebar-border">
                  <TableRow className="border-sidebar-border h-12 hover:bg-transparent">
                    <TableHead className="pl-6 sticky left-0 z-30 bg-[#1b1e25] border-r border-[#262932] shadow-[4px_0_8px_rgba(0,0,0,0.35)] whitespace-nowrap">Shot Name</TableHead>
                    <TableHead className="whitespace-nowrap">Task Code</TableHead>
                    <TableHead className="whitespace-nowrap">Stage</TableHead>
                    <TableHead className="whitespace-nowrap">Complexity</TableHead>
                    <TableHead className="whitespace-nowrap">Status</TableHead>
                    {canViewEstimatedBid && <TableHead className="whitespace-nowrap">Original Bid</TableHead>}
                    <TableHead className="whitespace-nowrap">Bid Hours</TableHead>
                    <TableHead className="whitespace-nowrap">Utilized / Remaining</TableHead>
                    <TableHead className="whitespace-nowrap">Progress</TableHead>
                    <TableHead className="pr-6 text-right sticky right-0 z-30 bg-[#1b1e25] border-l border-[#262932] shadow-[-4px_0_8px_rgba(0,0,0,0.35)] whitespace-nowrap">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleTasks.map((task) => {
                    const { estBid, tgtBid, tgtHrs, actualHrs, remainingHrs, progressPct, summary } = getTaskMetrics(task);
                    const hasActive = Boolean(task.hasActiveSession ?? summary?.activeSession);

                    const statusId = task.statusId !== null && task.statusId !== undefined ? Number(task.statusId) : null;
                    const statusName = task.status;
                    const isCompleted = statusId === 4 || statusName === 'Completed';
                    const isReview = !isCompleted && (statusId === 3 || statusName === 'Review');
                    const isRework = !isCompleted && !isReview && (statusId === 5 || statusName === 'Rework');
                    const isInProgress = !isCompleted && !isReview && !isRework && (statusId === 2 || statusName === 'In Progress');
                    const isPaused = isInProgress && !hasActive;
                    const isAssigned = !isCompleted && !isReview && !isRework && !isInProgress && (statusId === 1 || statusName === 'Assigned');
                    const blockedByOtherActiveTask = Boolean(activeTask && Number(activeTask.taskId) !== Number(task.taskId));
                    const liveElapsedSec = (task.activeElapsedSeconds || summary?.activeSession?.elapsedSeconds || 0) + (hasActive ? taskTimerTick : 0);

                    return (
                      <TableRow key={`task-${task.taskId}`} className={cn("group border-sidebar-border h-20 transition-all bg-[#12141a] hover:bg-[#1a1d25]", hasActive && "bg-blue-950/30")}>
                        <TableCell className="pl-5 font-bold text-white text-sm font-mono sticky left-0 z-10 bg-[#12141a] group-hover:bg-[#1a1d25] border-r border-[#262932] shadow-[4px_0_8px_rgba(0,0,0,0.35)] whitespace-nowrap">{task.shotCode}</TableCell>
                        <TableCell>
                          <div className="text-white font-mono text-sm">{task.taskCode}</div>
                          {isRework && task.reworkReason && (
                            <p className="text-[11px] text-purple-300 mt-0.5 max-w-[220px] truncate" title={`${task.reworkReason}${task.reworkRemarks ? ` — ${task.reworkRemarks}` : ''}`}>
                              Rework #{task.reworkRound || 1}: {task.reworkReason}
                            </p>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-crimson border-crimson/20 uppercase text-[10px]">{task.stage}</Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className={cn(
                            "uppercase text-[10px] font-bold",
                            getComplexityBadgeClass(task.complexity)
                          )}>
                            {formatComplexity(task.complexity)}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge className={cn(
                            "uppercase text-[10px] font-bold",
                            isCompleted ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30" :
                            isReview ? "bg-amber-500/20 text-amber-400 border border-amber-500/30" :
                            isRework ? "bg-purple-500/20 text-purple-400 border border-purple-500/30" :
                            hasActive ? "bg-blue-500/20 text-blue-300 animate-pulse border border-blue-500/40" :
                            isPaused ? "bg-sky-500/15 text-sky-300 border border-sky-500/30" :
                            isAssigned ? "bg-green-500/20 text-green-400 border border-green-500/30" : "bg-sidebar-accent text-muted-foreground"
                          )}>
                            {(!isCompleted && !isReview && hasActive)
                              ? `ACTIVE (${formatElapsedHms(liveElapsedSec)})`
                              : isCompleted
                                ? 'Completed'
                                : isReview
                                  ? 'Pending Review'
                                  : isRework
                                    ? 'Rework'
                                    : isPaused
                                      ? 'Paused'
                                      : statusName}
                          </Badge>
                        </TableCell>
                        {canViewEstimatedBid && (
                          <TableCell className="text-white font-mono text-xs">{estBid.toFixed(2)} Bid</TableCell>
                        )}
                        <TableCell className="font-mono text-xs">
                          <div className="text-yellow-500 font-bold">{tgtBid.toFixed(2)} Bid</div>
                          <div className="text-[10px] text-muted-foreground">{tgtHrs.toFixed(1)}h target</div>
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          <div className="text-crimson font-bold">{actualHrs.toFixed(2)}h <span className="text-muted-foreground text-[10px]">({(actualHrs / 8).toFixed(2)} Bid)</span></div>
                          <div className={cn("text-[10px]", remainingHrs < 0 ? "text-red-400" : "text-emerald-400")}>
                            Rem: {remainingHrs.toFixed(2)}h
                          </div>
                        </TableCell>
                        <TableCell className="min-w-[110px]">
                          <div className="flex items-center justify-between text-[10px] font-mono mb-1">
                            <span className="text-muted-foreground">Used</span>
                            <span className={cn("font-bold", progressPct > 100 ? "text-red-400" : "text-white")}>
                              {progressPct.toFixed(0)}%
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-sidebar-accent overflow-hidden">
                            <div
                              className={cn(
                                "h-full rounded-full transition-all",
                                isCompleted ? "bg-emerald-500" : progressPct > 100 ? "bg-red-500" : hasActive ? "bg-blue-400" : "bg-crimson"
                              )}
                              style={{ width: `${Math.min(100, Math.max(0, progressPct))}%` }}
                            />
                          </div>
                        </TableCell>
                        <TableCell className="pr-5 text-right">
                          <div className="flex flex-col items-end gap-1">
                            <div className="flex items-center justify-end gap-2">
                              {isCompleted ? (
                                <Badge variant="outline" className="text-emerald-400 border-emerald-500/30 gap-1 text-xs py-1.5 px-3">
                                  <Lock className="w-3 h-3" /> Locked (Completed)
                                </Badge>
                              ) : isReview ? (
                                <Badge variant="outline" className="text-amber-400 border-amber-500/30 gap-1 text-xs py-1.5 px-3">
                                  <Clock className="w-3 h-3" /> Pending Review
                                </Badge>
                              ) : (
                                <>
                                  {hasActive ? (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleStopWork(task.taskId)}
                                      disabled={actionLoading === task.taskId}
                                      className="border-amber-500/40 text-amber-400 hover:bg-amber-500/20 gap-1 text-xs"
                                    >
                                      <Pause className="w-3.5 h-3.5" /> PAUSE
                                    </Button>
                                  ) : isRework ? (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleStartWork(task.taskId)}
                                      disabled={actionLoading === task.taskId || blockedByOtherActiveTask || isDailyLimitReached}
                                      title={isDailyLimitReached ? 'Daily 9-hour working limit reached' : blockedByOtherActiveTask ? `Finish or pause ${activeTask?.taskCode} first` : 'Start working on rework'}
                                      className="border-purple-500/40 text-purple-400 hover:bg-purple-500/20 disabled:opacity-40 gap-1 text-xs"
                                    >
                                      <Play className="w-3.5 h-3.5" /> START REWORK
                                    </Button>
                                  ) : (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleStartWork(task.taskId)}
                                      disabled={actionLoading === task.taskId || blockedByOtherActiveTask || isDailyLimitReached}
                                      title={isDailyLimitReached ? 'Daily 9-hour working limit reached' : blockedByOtherActiveTask ? `Finish or pause ${activeTask?.taskCode} first` : 'Start or resume task timer'}
                                      className="border-green-500/40 text-green-400 hover:bg-green-500/20 disabled:opacity-40 gap-1 text-xs"
                                    >
                                      <Play className="w-3.5 h-3.5" /> {(isPaused || (summary?.sessionCount || 0) > 0) ? 'RESUME WORK' : 'START WORK'}
                                    </Button>
                                  )}

                                  {(isInProgress || isRework) && (
                                    <Button
                                      size="sm"
                                      className="bg-crimson hover:bg-crimson/80 text-white gap-1 text-xs"
                                      onClick={() => handleOpenSubmitModal(task)}
                                      disabled={actionLoading === task.taskId}
                                    >
                                      <Send className="w-3.5 h-3.5" /> SUBMIT FOR REVIEW
                                    </Button>
                                  )}
                                </>
                              )}

                              <Button size="sm" variant="outline" className="border-sidebar-border" asChild>
                                <Link href={`/tasks/${task.taskId}`}>
                                  <ExternalLink className="w-4 h-4" />
                                </Link>
                              </Button>
                            </div>
                            {isDailyLimitReached && !isCompleted && !isReview ? (
                              <span className="text-[10px] text-red-400">
                                Daily 9h limit reached — resets {dailyLimit?.nextResetDisplay}
                              </span>
                            ) : blockedByOtherActiveTask && !isCompleted && !isReview && !hasActive ? (
                              <span className="text-[10px] text-amber-400/90">
                                Pause or submit {activeTask?.taskCode} first
                              </span>
                            ) : null}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            ) : (artistTasks.length > 0 || Boolean(activeDateRange) || selectedProjectId !== 'all' || searchQuery.trim() !== '') ? (
              <div className="p-16 text-center text-muted-foreground">
                <Search className="w-12 h-12 mx-auto mb-4 opacity-20" />
                <p className="text-lg text-white font-medium">No tasks match your filter criteria.</p>
                <p className="text-sm mt-1">Try adjusting the date filter, selecting a different project, or clearing the search query.</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => resetFilterState()}
                  className="mt-4 border-sidebar-border text-white hover:bg-sidebar-accent"
                >
                  Clear Filter
                </Button>
              </div>
            ) : (
            <div className="p-24 text-center text-muted-foreground">
              <AlertCircle className="w-12 h-12 mx-auto mb-4 opacity-20" />
              <p className="text-lg">No shots currently assigned to you in database.</p>
              <p className="text-sm">Wait for supervisor or lead to allocate tasks from department queue.</p>
            </div>
          )}
        </Card>

        {/* Submit for Review Modal */}
        <Dialog open={submitModalOpen} onOpenChange={setSubmitModalOpen}>
          <DialogContent className="sm:max-w-[450px] bg-sidebar border-sidebar-border text-white">
            <DialogHeader>
              <DialogTitle className="text-xl font-bold flex items-center gap-2">
                <Send className="w-5 h-5 text-crimson" /> Submit Task for Review
              </DialogTitle>
              <DialogDescription className="text-muted-foreground">
                Submitting task <span className="text-white font-mono font-bold">{selectedTask?.taskCode}</span> ({selectedTask?.shotCode}) to reviewer queue.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleSubmitForReview} className="space-y-4 py-3">
              <div className="p-4 rounded-lg bg-card/60 border border-sidebar-border space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Task Name:</span>
                  <span className="font-semibold text-white">{selectedTask?.taskName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Actual Logged Time:</span>
                  <span className="font-mono text-crimson font-bold">
                    {(summaries[selectedTask?.taskId || 0]?.actualWorkedHours || selectedTask?.actualHours || 0).toFixed(1)} hrs
                    <span className="text-muted-foreground text-xs ml-1">
                      ({((summaries[selectedTask?.taskId || 0]?.actualWorkedHours || selectedTask?.actualHours || 0) / 8).toFixed(2)} Bid)
                    </span>
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="submissionRemarks" className="text-sm font-semibold">Submission Notes / Remarks</Label>
                <Textarea
                  id="submissionRemarks"
                  placeholder="Describe completed work, file paths, or notes for reviewer..."
                  value={submissionRemarks}
                  onChange={(e) => setSubmissionRemarks(e.target.value)}
                  className="bg-card border-sidebar-border text-white min-h-[100px]"
                />
              </div>

              <DialogFooter className="pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setSubmitModalOpen(false)}
                  className="border-sidebar-border text-white hover:bg-sidebar-accent"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={submittingReview}
                  className="bg-crimson hover:bg-crimson/80 text-white font-semibold gap-2"
                >
                  {submittingReview ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Submit for Review
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>
    </DashboardLayout>
  );
}
