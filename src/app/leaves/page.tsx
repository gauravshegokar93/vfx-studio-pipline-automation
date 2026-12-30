"use client";

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CalendarDays,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  Filter,
  Loader2,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Sun,
  Users,
  XCircle,
} from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAuth } from '@/context/AuthContext';
import { useLuminaStore } from '@/lib/store';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { leaveService, type LeaveFiltersMetadata, type LeaveQueryFilters } from '@/services/leaveService';
import type {
  AttendanceLeaveConflict,
  LeaveDashboardResponse,
  LeaveDayPortion,
  LeaveRecord,
  StudioHoliday,
  WeeklyOffPolicyRow,
} from '@/lib/types';
import { LeaveCalendarTab } from '@/components/leaves/LeaveCalendarTab';
import { StudioHolidayCalendarTab } from '@/components/leaves/StudioHolidayCalendarTab';
import { StudioHolidaysTab } from '@/components/leaves/StudioHolidaysTab';
import { AttendanceConflictsTab } from '@/components/leaves/AttendanceConflictsTab';
import { usePersistentPageState, useScrollRestoration } from '@/hooks/usePersistentPageState';

function computeClientLeaveEstimate(
  startDate: string,
  endDate: string,
  dayPortion: LeaveDayPortion,
  publishedHolidays: StudioHoliday[],
  weeklyOffDays: number[]
): { days: number; skippedWeeklyOffs: number; holidayDeduction: number } {
  if (!startDate) return { days: 0, skippedWeeklyOffs: 0, holidayDeduction: 0 };
  const effectiveEnd = dayPortion === 'FULL_DAY' ? endDate || startDate : startDate;
  if (effectiveEnd < startDate) return { days: 0, skippedWeeklyOffs: 0, holidayDeduction: 0 };

  const cur = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${effectiveEnd}T00:00:00Z`);
  if (Number.isNaN(cur.getTime()) || Number.isNaN(end.getTime())) {
    return { days: 0, skippedWeeklyOffs: 0, holidayDeduction: 0 };
  }

  const offSet = new Set(weeklyOffDays.length > 0 ? weeklyOffDays : [0]);
  let total = 0;
  let skippedWeeklyOffs = 0;
  let holidayDeduction = 0;

  while (cur.getTime() <= end.getTime()) {
    const ymd = cur.toISOString().slice(0, 10);
    const dow = cur.getUTCDay();
    if (offSet.has(dow)) {
      skippedWeeklyOffs += 1;
    } else {
      let firstCovered = false;
      let secondCovered = false;
      for (const h of publishedHolidays) {
        if (h.status !== 'Published') continue;
        if (h.startDate <= ymd && h.endDate >= ymd) {
          if (h.dayPortion === 'FULL_DAY') {
            firstCovered = true;
            secondCovered = true;
          } else if (h.dayPortion === 'FIRST_HALF') {
            firstCovered = true;
          } else if (h.dayPortion === 'SECOND_HALF') {
            secondCovered = true;
          }
        }
      }
      if (dayPortion === 'FIRST_HALF') {
        if (firstCovered) holidayDeduction += 0.5;
        else total += 0.5;
      } else if (dayPortion === 'SECOND_HALF') {
        if (secondCovered) holidayDeduction += 0.5;
        else total += 0.5;
      } else {
        if (firstCovered) holidayDeduction += 0.5;
        else total += 0.5;
        if (secondCovered) holidayDeduction += 0.5;
        else total += 0.5;
      }
    }
    cur.setUTCDate(cur.getUTCDate() + 1);
  }

  return {
    days: Number(total.toFixed(2)),
    skippedWeeklyOffs,
    holidayDeduction: Number(holidayDeduction.toFixed(2)),
  };
}

export default function LeaveManagementPage() {
  const { loading: authLoading } = useAuth();
  const { currentUser } = useLuminaStore();
  const { toast } = useToast();

  // Separate organized tabs:
  // mine = My Leave Calendar & History
  // studio_calendar = Studio Holiday Calendar (All active users read-only)
  // hr_holidays = HR Holiday Management (Authorized HR / Super Admin only)
  // team = Team Leave Approvals (Approvers only)
  // conflicts = Attendance Conflicts (Approvers/HR)
  const {
    state: leavePageState,
    updateFields: updateLeavePageState,
    hydrated,
  } = usePersistentPageState({
    pageKey: '/leaves',
    urlKeys: ['activeTab', 'statusFilter', 'departmentFilter', 'leaveTypeFilter', 'page'],
    defaults: {
      activeTab: 'mine' as 'mine' | 'studio_calendar' | 'hr_holidays' | 'team' | 'conflicts',
      statusFilter: 'ALL',
      departmentFilter: 'ALL',
      employeeFilter: 'ALL',
      leaveTypeFilter: 'ALL',
      fromDateFilter: '',
      toDateFilter: '',
      searchFilter: '',
      page: 1,
    },
  });

  const {
    activeTab,
    statusFilter,
    departmentFilter,
    employeeFilter,
    leaveTypeFilter,
    fromDateFilter,
    toDateFilter,
    searchFilter,
    page,
  } = leavePageState;

  const setActiveTab = (val: 'mine' | 'studio_calendar' | 'hr_holidays' | 'team' | 'conflicts') => updateLeavePageState({ activeTab: val, page: 1 });
  const setStatusFilter = (val: string) => updateLeavePageState({ statusFilter: val, page: 1 });
  const setDepartmentFilter = (val: string) => updateLeavePageState({ departmentFilter: val, page: 1 });
  const setEmployeeFilter = (val: string) => updateLeavePageState({ employeeFilter: val, page: 1 });
  const setLeaveTypeFilter = (val: string) => updateLeavePageState({ leaveTypeFilter: val, page: 1 });
  const setFromDateFilter = (val: string) => updateLeavePageState({ fromDateFilter: val, page: 1 });
  const setToDateFilter = (val: string) => updateLeavePageState({ toDateFilter: val, page: 1 });
  const setSearchFilter = (val: string) => updateLeavePageState({ searchFilter: val, page: 1 });
  const setPage = (updater: number | ((p: number) => number)) => {
    const next = typeof updater === 'function' ? updater(page) : updater;
    updateLeavePageState({ page: next });
  };

  const [meta, setMeta] = useState<LeaveFiltersMetadata | null>(null);
  const [dashboard, setDashboard] = useState<LeaveDashboardResponse | null>(null);
  const [leaves, setLeaves] = useState<LeaveRecord[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [summary, setSummary] = useState({
    totalRequests: 0,
    pendingCount: 0,
    approvedCount: 0,
    rejectedCount: 0,
    cancelledCount: 0,
    totalApprovedDays: 0,
  });

  // Calendar & Holiday state
  const nowIst = useMemo(() => new Date(Date.now() + 330 * 60000), []);
  const [calMonth, setCalMonth] = useState(nowIst.getUTCMonth() + 1);
  const [calYear, setCalYear] = useState(nowIst.getUTCFullYear());
  const [myCalendarLeaves, setMyCalendarLeaves] = useState<LeaveRecord[]>([]);
  const [studioCalMonth, setStudioCalMonth] = useState(nowIst.getUTCMonth() + 1);
  const [studioCalYear, setStudioCalYear] = useState(nowIst.getUTCFullYear());
  const [holidays, setHolidays] = useState<StudioHoliday[]>([]);
  const [publishedYearHolidays, setPublishedYearHolidays] = useState<StudioHoliday[]>([]);
  const [weeklyOffDays, setWeeklyOffDays] = useState<number[]>([0]);
  const [weeklyOffPolicy, setWeeklyOffPolicy] = useState<WeeklyOffPolicyRow[]>([]);
  const [holidayTypes, setHolidayTypes] = useState<string[]>([]);
  const [activeEmployeeCount, setActiveEmployeeCount] = useState(0);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [holidaysLoading, setHolidaysLoading] = useState(false);
  const [conflicts, setConflicts] = useState<AttendanceLeaveConflict[]>([]);
  const [conflictsLoading, setConflictsLoading] = useState(false);

  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState<'csv' | 'xlsx' | null>(null);

  // Apply Leave Dialog state
  const [applyOpen, setApplyOpen] = useState(false);
  const [leaveType, setLeaveType] = useState('Casual Leave');
  const [dayPortion, setDayPortion] = useState<LeaveDayPortion>('FULL_DAY');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [reason, setReason] = useState('');
  const [attachmentFile, setAttachmentFile] = useState<File | null>(null);
  const [submittingLeave, setSubmittingLeave] = useState(false);

  // Action Dialog (Approve / Reject / Cancel)
  const [actionTarget, setActionTarget] = useState<{
    leave: LeaveRecord;
    mode: 'Approved' | 'Rejected' | 'Cancelled';
  } | null>(null);
  const [actionRemarks, setActionRemarks] = useState('');
  const [processingAction, setProcessingAction] = useState(false);

  const scope = meta?.scope;
  const canApprove = Boolean(scope?.canApprove);
  const canViewAllDepts = Boolean(scope?.canViewAllDepartments);
  const canManageHolidays = Boolean(scope?.canManageHolidays);
  const canResolveConflicts = Boolean(scope?.canResolveConflicts);

  const buildActiveFilters = useCallback(
    (overrideScope?: 'mine' | 'team' | 'all'): LeaveQueryFilters => ({
      scope: overrideScope || (activeTab === 'team' ? (canViewAllDepts ? 'all' : 'team') : 'mine'),
      status: statusFilter,
      departmentId: activeTab === 'team' ? departmentFilter : 'ALL',
      userId: activeTab === 'team' ? employeeFilter : 'ALL',
      leaveType: leaveTypeFilter,
      fromDate: fromDateFilter || undefined,
      toDate: toDateFilter || undefined,
      search: searchFilter.trim() || undefined,
      page,
      pageSize: 15,
    }),
    [activeTab, canViewAllDepts, statusFilter, departmentFilter, employeeFilter, leaveTypeFilter, fromDateFilter, toDateFilter, searchFilter, page]
  );

  const loadMetadataAndDashboard = useCallback(async () => {
    const [m, dash, holAllRes] = await Promise.all([
      leaveService.getFilterOptions(),
      leaveService.getDashboard(),
      leaveService.getStudioHolidays(),
    ]);
    setMeta(m);
    setDashboard(dash);
    setHolidays(holAllRes.items || []);
    setActiveEmployeeCount(holAllRes.activeEmployeeCount || 0);
    setWeeklyOffDays(dash.weeklyOffDays || holAllRes.weeklyOffDays || [0]);
    setWeeklyOffPolicy(dash.weeklyOffPolicy || holAllRes.weeklyOffPolicy || []);
    setHolidayTypes(dash.holidayTypes || holAllRes.holidayTypes || []);
    return m;
  }, []);

  const loadLeaveList = useCallback(
    async (resolvedMeta?: LeaveFiltersMetadata | null) => {
      const m = resolvedMeta || meta;
      const effApprove = Boolean(m?.scope?.canApprove);
      const effAllDepts = Boolean(m?.scope?.canViewAllDepartments);
      const reqScope: 'mine' | 'team' | 'all' =
        activeTab === 'team' && effApprove ? (effAllDepts ? 'all' : 'team') : 'mine';

      const res = await leaveService.getLeaves({
        scope: reqScope,
        status: statusFilter,
        departmentId: reqScope === 'mine' ? 'ALL' : departmentFilter,
        userId: reqScope === 'mine' ? 'ALL' : employeeFilter,
        leaveType: leaveTypeFilter,
        fromDate: fromDateFilter || undefined,
        toDate: toDateFilter || undefined,
        search: searchFilter.trim() || undefined,
        page,
        pageSize: 15,
      });
      setLeaves(res.items || []);
      setTotalCount(res.totalCount || 0);
      setTotalPages(res.totalPages || 1);
      if (res.summary) {
        const s = res.summary as any;
        setSummary({
          totalRequests: Number(s.totalRequests ?? s.total ?? 0),
          pendingCount: Number(s.pendingCount ?? s.pending ?? 0),
          approvedCount: Number(s.approvedCount ?? s.approved ?? 0),
          rejectedCount: Number(s.rejectedCount ?? s.rejected ?? 0),
          cancelledCount: Number(s.cancelledCount ?? s.cancelled ?? 0),
          totalApprovedDays: Number(s.totalApprovedDays ?? 0),
        });
      }
    },
    [meta, activeTab, statusFilter, departmentFilter, employeeFilter, leaveTypeFilter, fromDateFilter, toDateFilter, searchFilter, page]
  );

  // My Leave Calendar always fetches strictly scope='mine' (never mixes team/other employee leaves with my personal calendar)
  const loadMyLeaveCalendar = useCallback(async () => {
    setCalendarLoading(true);
    try {
      const cal = await leaveService.getCalendar({
        month: calMonth,
        year: calYear,
        scope: 'mine',
        status: statusFilter,
        leaveType: leaveTypeFilter,
      });
      setMyCalendarLeaves(cal.leaves || []);
      if (cal.weeklyOffDays) setWeeklyOffDays(cal.weeklyOffDays);
    } finally {
      setCalendarLoading(false);
    }
  }, [calMonth, calYear, statusFilter, leaveTypeFilter]);

  const loadStudioYearHolidays = useCallback(async () => {
    setHolidaysLoading(true);
    try {
      const [allRes, yearPublishedRes] = await Promise.all([
        leaveService.getStudioHolidays(),
        leaveService.getStudioHolidays({ year: studioCalYear, includeAll: false }),
      ]);
      setHolidays(allRes.items || []);
      setPublishedYearHolidays(yearPublishedRes.items || []);
      setActiveEmployeeCount(allRes.activeEmployeeCount || 0);
      if (allRes.weeklyOffDays) setWeeklyOffDays(allRes.weeklyOffDays);
      if (allRes.weeklyOffPolicy) setWeeklyOffPolicy(allRes.weeklyOffPolicy);
    } finally {
      setHolidaysLoading(false);
    }
  }, [studioCalYear]);

  const loadConflicts = useCallback(async () => {
    if (!canApprove && !canResolveConflicts) return;
    setConflictsLoading(true);
    try {
      const res = await leaveService.getAttendanceConflicts();
      setConflicts(res.items || []);
    } finally {
      setConflictsLoading(false);
    }
  }, [canApprove, canResolveConflicts]);

  // Initial load
  useEffect(() => {
    if (authLoading) return;
    let active = true;
    (async () => {
      setLoading(true);
      try {
        await loadMetadataAndDashboard();
        if (!active) return;
      } catch (err: any) {
        if (active) {
          toast({
            title: 'Error Loading Leave System',
            description: err?.response?.data?.message || err?.message || 'Unable to load leave configuration',
            variant: 'destructive',
          });
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [authLoading, loadMetadataAndDashboard, toast]);

  useEffect(() => {
    if (!hydrated || !meta) return;
    if (activeTab === 'mine') {
      loadLeaveList(meta).catch((err) => console.error('[LeavePage] list error:', err));
      loadMyLeaveCalendar().catch((err) => console.error('[LeavePage] cal error:', err));
    } else if (activeTab === 'team') {
      loadLeaveList(meta).catch((err) => console.error('[LeavePage] team list error:', err));
    } else if (activeTab === 'studio_calendar' || activeTab === 'hr_holidays') {
      loadStudioYearHolidays().catch((err) => console.error('[LeavePage] holidays error:', err));
    } else if (activeTab === 'conflicts') {
      loadConflicts().catch((err) => console.error('[LeavePage] conflicts error:', err));
    }
  }, [hydrated, meta, activeTab, loadLeaveList, loadMyLeaveCalendar, loadStudioYearHolidays, loadConflicts]);

  useScrollRestoration({
    pageKey: '/leaves',
    isReady: hydrated && !loading,
  });

  const refreshAll = async () => {
    setLoading(true);
    try {
      const m = await loadMetadataAndDashboard();
      if (activeTab === 'mine' || activeTab === 'team') await loadLeaveList(m);
      if (activeTab === 'mine') await loadMyLeaveCalendar();
      if (activeTab === 'studio_calendar' || activeTab === 'hr_holidays') await loadStudioYearHolidays();
      if (activeTab === 'conflicts') await loadConflicts();
    } finally {
      setLoading(false);
    }
  };

  const handleClearFilters = () => {
    setStatusFilter('ALL');
    setDepartmentFilter('ALL');
    setEmployeeFilter('ALL');
    setLeaveTypeFilter('ALL');
    setFromDateFilter('');
    setToDateFilter('');
    setSearchFilter('');
    setPage(1);
  };

  const openApplyForDate = (ymd?: string) => {
    setDayPortion('FULL_DAY');
    setStartDate(ymd || '');
    setEndDate(ymd || '');
    setReason('');
    setAttachmentFile(null);
    setApplyOpen(true);
  };

  const clientEstimate = useMemo(
    () => computeClientLeaveEstimate(startDate, endDate, dayPortion, holidays, weeklyOffDays),
    [startDate, endDate, dayPortion, holidays, weeklyOffDays]
  );

  const handleSubmitLeave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!startDate || !reason.trim()) {
      toast({ title: 'Missing Details', description: 'Please select date(s) and provide a leave reason.', variant: 'destructive' });
      return;
    }
    const finalEnd = dayPortion === 'FULL_DAY' ? endDate || startDate : startDate;
    if (finalEnd < startDate) {
      toast({ title: 'Invalid Date Range', description: 'End date cannot precede start date.', variant: 'destructive' });
      return;
    }
    setSubmittingLeave(true);
    try {
      const res = await leaveService.submitLeave({
        type: leaveType,
        reason: reason.trim(),
        startDate,
        endDate: finalEnd,
        dayPortion,
        attachment: attachmentFile,
      });
      toast({
        title: 'Leave Request Submitted (Pending)',
        description: res?.message || 'Your request is pending authorized approval.',
      });
      setApplyOpen(false);
      setReason('');
      setAttachmentFile(null);
      await refreshAll();
    } catch (err: any) {
      toast({
        title: 'Leave Submission Blocked',
        description: err?.response?.data?.message || err?.message || 'Unable to submit leave request',
        variant: 'destructive',
      });
    } finally {
      setSubmittingLeave(false);
    }
  };

  const handleConfirmAction = async () => {
    if (!actionTarget) return;
    if (actionTarget.mode === 'Rejected' && !actionRemarks.trim()) {
      toast({ title: 'Remarks Required', description: 'Rejection remarks are mandatory.', variant: 'destructive' });
      return;
    }
    setProcessingAction(true);
    try {
      if (actionTarget.mode === 'Cancelled') {
        await leaveService.cancelLeave(actionTarget.leave.id, actionRemarks.trim() || 'Cancelled by requester');
      } else {
        await leaveService.updateStatus(actionTarget.leave.id, actionTarget.mode, actionRemarks.trim() || undefined);
      }
      toast({
        title: `Leave ${actionTarget.mode}`,
        description: `${actionTarget.leave.userName}'s request has been marked ${actionTarget.mode}.`,
      });
      setActionTarget(null);
      setActionRemarks('');
      await refreshAll();
    } catch (err: any) {
      toast({
        title: 'Action Failed',
        description: err?.response?.data?.message || err?.message || 'Unable to update leave status',
        variant: 'destructive',
      });
    } finally {
      setProcessingAction(false);
    }
  };

  const handleExport = async (format: 'csv' | 'xlsx') => {
    setExporting(format);
    try {
      await leaveService.downloadExport(format, buildActiveFilters());
      toast({ title: 'Export Ready', description: `Leave report exported as .${format}.` });
    } catch (err: any) {
      toast({
        title: 'Export Failed',
        description: err?.response?.data?.message || err?.message || 'Unable to export leaves',
        variant: 'destructive',
      });
    } finally {
      setExporting(null);
    }
  };

  const displayName = scope?.fullName || currentUser?.fullName || 'Employee';
  const displayDept = scope?.departmentName || (currentUser as any)?.departmentName || 'General';
  const displayRole = scope?.roleName || currentUser?.roleName || '';
  const publishedHolidayCount = holidays.filter((h) => h.status === 'Published').length;

  const renderLeaveTable = () => {
    if (loading && leaves.length === 0) {
      return (
        <div className="py-16 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading leave requests...
        </div>
      );
    }
    if (leaves.length === 0) {
      return (
        <div className="py-12 text-center text-sm text-muted-foreground border border-dashed border-sidebar-border rounded-lg">
          No leave requests match the selected scope and filters.
        </div>
      );
    }
    return (
      <div className="space-y-4">
        <Table containerClassName="max-h-[60vh]">
          <TableHeader sticky className="bg-[#1b1e25] border-b border-sidebar-border">
            <TableRow className="border-sidebar-border hover:bg-transparent">
              <TableHead className="text-xs">Employee</TableHead>
              <TableHead className="text-xs">Leave Type &amp; Reason</TableHead>
              <TableHead className="text-xs">Dates &amp; Duration</TableHead>
              <TableHead className="text-xs text-right">Days</TableHead>
              <TableHead className="text-xs">Status &amp; Review</TableHead>
              <TableHead className="text-xs text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
              {leaves.map((lv) => (
                <TableRow key={lv.id} className="border-sidebar-border/70">
                  <TableCell>
                    <div className="font-semibold text-sm text-white">{lv.userName}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {lv.departmentName} {lv.employeeCode ? `• ${lv.employeeCode}` : ''}
                      {lv.roleName ? ` • ${lv.roleName}` : ''}
                    </div>
                  </TableCell>
                  <TableCell className="max-w-[280px]">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Badge variant="outline" className="text-[10px] border-sidebar-border text-zinc-200">
                        {lv.type}
                      </Badge>
                      <Badge variant="outline" className="text-[10px] border-teal-500/40 text-teal-200 bg-teal-500/10">
                        {lv.dayPortionLabel}
                      </Badge>
                      {lv.hasAttachment && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => leaveService.downloadAttachment(lv.id, lv.attachmentName)}
                          className="h-5 px-1.5 text-[10px] text-sky-300 hover:text-sky-200 gap-1"
                        >
                          <Paperclip className="w-3 h-3" /> {lv.attachmentName || 'Attachment'}
                        </Button>
                      )}
                    </div>
                    <p className="text-xs text-zinc-300 mt-1 line-clamp-2">{lv.reason}</p>
                  </TableCell>
                  <TableCell className="font-mono text-xs text-zinc-200 whitespace-nowrap">
                    <div className="flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5 text-muted-foreground" />
                      {lv.startDate === lv.endDate ? lv.startDate : `${lv.startDate} → ${lv.endDate}`}
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-mono text-sm font-bold text-white">
                    {Number(lv.totalDays).toFixed(lv.totalDays % 1 === 0 ? 0 : 1)}d
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={cn(
                        'text-[10px] font-semibold',
                        lv.status === 'Pending' && 'bg-amber-500/15 text-amber-300 border-amber-500/40',
                        lv.status === 'Approved' && 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
                        lv.status === 'Rejected' && 'bg-red-500/15 text-red-300 border-red-500/40',
                        lv.status === 'Cancelled' && 'bg-zinc-700/40 text-zinc-400 border-zinc-600/40'
                      )}
                    >
                      {lv.status}
                    </Badge>
                    {(lv.approvedByName || lv.rejectedByName || lv.cancelledByName || lv.remarks) && (
                      <div className="text-[11px] text-muted-foreground mt-1 max-w-[200px]">
                        {lv.approvedByName && <div>Approved by {lv.approvedByName}</div>}
                        {lv.rejectedByName && <div>Rejected by {lv.rejectedByName}</div>}
                        {lv.cancelledByName && <div>Cancelled by {lv.cancelledByName}</div>}
                        {lv.remarks && <div className="text-zinc-300 italic truncate" title={lv.remarks}>{lv.remarks}</div>}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {lv.canApprove && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setActionTarget({ leave: lv, mode: 'Approved' });
                            setActionRemarks('');
                          }}
                          className="h-7 px-2 text-xs border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/15 gap-1"
                        >
                          <CheckCircle2 className="w-3 h-3" /> Approve
                        </Button>
                      )}
                      {lv.canReject && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setActionTarget({ leave: lv, mode: 'Rejected' });
                            setActionRemarks('');
                          }}
                          className="h-7 px-2 text-xs border-red-500/40 text-red-300 hover:bg-red-500/15 gap-1"
                        >
                          <XCircle className="w-3 h-3" /> Reject
                        </Button>
                      )}
                      {lv.canCancel && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setActionTarget({ leave: lv, mode: 'Cancelled' });
                            setActionRemarks('');
                          }}
                          className="h-7 px-2 text-xs text-muted-foreground hover:text-white"
                        >
                          Cancel
                        </Button>
                      )}
                      {!lv.canApprove && !lv.canReject && !lv.canCancel && (
                        <span className="text-[11px] text-muted-foreground inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" /> —
                        </span>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

        {totalPages > 1 && (
          <div className="flex items-center justify-between pt-2 border-t border-sidebar-border text-xs text-muted-foreground">
            <span>
              Showing page {page} of {totalPages} ({totalCount} requests)
            </span>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="h-7 border-sidebar-border">
                Previous
              </Button>
              <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} className="h-7 border-sidebar-border">
                Next
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <DashboardLayout>
      <div className="space-y-6 pb-10">
        {/* Page Header */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-sidebar-border pb-5">
          <div>
            <h1 className="text-2xl md:text-3xl font-headline tracking-tight text-white uppercase flex items-center gap-2.5">
              <CalendarDays className="w-7 h-7 text-crimson" />
              Leave Management &amp; Studio Holiday Calendar
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              Personal leave requests &amp; history, central HR-controlled studio holiday calendar, and team leave approvals.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={exporting !== null}
              onClick={() => handleExport('csv')}
              className="border-sidebar-border gap-1.5"
            >
              <Download className="w-4 h-4" />
              {exporting === 'csv' ? 'Exporting...' : 'CSV'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={exporting !== null}
              onClick={() => handleExport('xlsx')}
              className="border-sidebar-border gap-1.5"
            >
              <FileSpreadsheet className="w-4 h-4" />
              {exporting === 'xlsx' ? 'Exporting...' : 'Excel'}
            </Button>
            <Button variant="outline" size="sm" onClick={refreshAll} disabled={loading} className="border-sidebar-border gap-1.5">
              <RefreshCw className={cn('w-4 h-4', loading && 'animate-spin')} /> Refresh
            </Button>
            <Button
              size="sm"
              onClick={() => openApplyForDate()}
              className="bg-crimson hover:bg-crimson/90 text-white font-semibold gap-1.5"
            >
              <Plus className="w-4 h-4" /> Apply for Leave
            </Button>
          </div>
        </div>

        {/* Today Holiday & Conflict Alerts */}
        {(dashboard?.todayHoliday || (dashboard && dashboard.openConflictsCount > 0 && (canApprove || canResolveConflicts))) && (
          <div className="space-y-2">
            {dashboard?.todayHoliday && (
              <div className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-sky-100">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>
                    <strong>Official Studio Holiday Today:</strong> {dashboard.todayHoliday.name} ({dashboard.todayHoliday.holidayType || 'Studio Holiday'} • {dashboard.todayHoliday.dayPortionLabel})
                    {dashboard.todayHoliday.description ? ` — ${dashboard.todayHoliday.description}` : ''}
                  </span>
                </div>
                <Button size="sm" variant="link" onClick={() => setActiveTab('studio_calendar')} className="h-auto p-0 text-sky-300 text-xs">
                  Open Studio Holiday Calendar
                </Button>
              </div>
            )}

            {dashboard && dashboard.openConflictsCount > 0 && (canApprove || canResolveConflicts) && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-100">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    <strong>{dashboard.openConflictsCount} Open Attendance–Leave Conflict(s) Detected:</strong> Employees logged work activity during Approved Leave dates.
                  </span>
                </div>
                <Button size="sm" variant="link" onClick={() => setActiveTab('conflicts')} className="h-auto p-0 text-amber-300 text-xs">
                  Review Conflicts
                </Button>
              </div>
            )}
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <Card className="bg-card border border-sidebar-border p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Total Requests</p>
            <p className="text-2xl font-headline text-white mt-1">{summary.totalRequests}</p>
          </Card>
          <Card className="bg-card border border-sidebar-border p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-300">Pending Approval</p>
            <p className="text-2xl font-headline text-amber-400 mt-1">{summary.pendingCount}</p>
          </Card>
          <Card className="bg-card border border-sidebar-border p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">Approved</p>
            <p className="text-2xl font-headline text-emerald-400 mt-1">{summary.approvedCount}</p>
            <p className="text-[11px] text-muted-foreground mt-0.5">{Number(summary.totalApprovedDays || 0).toFixed(1)} total days</p>
          </Card>
          <Card className="bg-card border border-sidebar-border p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-red-300">Rejected / Cancelled</p>
            <p className="text-2xl font-headline text-red-400 mt-1">{summary.rejectedCount + summary.cancelledCount}</p>
          </Card>
          <Card className="bg-card border border-sidebar-border p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-sky-300">Upcoming Holidays</p>
            <p className="text-2xl font-headline text-sky-400 mt-1">{dashboard?.upcomingHolidays?.length ?? 0}</p>
          </Card>
          <Card className="bg-card border border-sidebar-border p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-cyan-300">On Leave Today</p>
            <p className="text-2xl font-headline text-cyan-400 mt-1">{dashboard?.onLeaveToday?.length ?? 0}</p>
          </Card>
        </div>

        {/* Upcoming Studio Holidays Section (Always visible to ALL roles, cleanly separated from personal leaves) */}
        <div className={cn('grid grid-cols-1 gap-4', (canApprove || (dashboard?.onLeaveToday?.length || 0) > 0) && 'lg:grid-cols-2')}>
          <Card className="bg-card/80 border border-sidebar-border p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-sky-300 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4" /> Upcoming Studio Holidays
              </h3>
              <Button size="sm" variant="link" onClick={() => setActiveTab('studio_calendar')} className="h-auto p-0 text-xs text-sky-300">
                View Full Studio Holiday Calendar
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              {dashboard?.nextWeeklyOff && (
                <Badge variant="outline" className="bg-violet-500/15 border-violet-500/40 text-violet-100 text-xs py-1 px-2.5 gap-1">
                  <Sun className="w-3 h-3 text-violet-300" />
                  {dashboard.nextWeeklyOff.date}: {dashboard.nextWeeklyOff.label}
                </Badge>
              )}
              {(dashboard?.upcomingHolidays || []).slice(0, 4).map((h) => (
                <Badge key={h.id} variant="outline" className="bg-sky-500/10 border-sky-500/30 text-sky-100 text-xs py-1 px-2.5">
                  {h.startDate}: {h.name} ({h.dayPortionLabel})
                </Badge>
              ))}
              {(dashboard?.upcomingHolidays?.length || 0) === 0 && (
                <span className="text-xs text-muted-foreground self-center">
                  No additional HR-published holidays scheduled yet.
                </span>
              )}
            </div>
          </Card>

          {(canApprove || (dashboard?.onLeaveToday?.length || 0) > 0) && (
            <Card className="bg-card/80 border border-sidebar-border p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
                  <Users className="w-4 h-4" /> Employees Currently on Approved Leave ({dashboard?.onLeaveToday?.length || 0})
                </h3>
                <span className="text-[11px] font-mono text-muted-foreground">{dashboard?.todayDate}</span>
              </div>
              {!dashboard?.onLeaveToday?.length ? (
                <p className="text-xs text-muted-foreground">Full team availability today — nobody is on approved leave.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {dashboard.onLeaveToday.map((emp) => (
                    <Badge key={emp.leaveId} variant="outline" className="bg-cyan-500/10 border-cyan-500/30 text-cyan-100 text-xs py-1 px-2.5">
                      {emp.fullName} ({emp.departmentName} • {emp.dayPortionLabel})
                    </Badge>
                  ))}
                </div>
              )}
            </Card>
          )}
        </div>

        {/* Separated Workspace Tabs */}
        <Tabs value={activeTab} onValueChange={(v) => { setActiveTab(v as any); setPage(1); }}>
          <TabsList className="bg-black/40 border border-sidebar-border flex-wrap h-auto p-1 gap-1">
            <TabsTrigger value="mine" className="data-[state=active]:bg-crimson data-[state=active]:text-white text-xs">
              My Leave Calendar &amp; History
            </TabsTrigger>
            <TabsTrigger value="studio_calendar" className="data-[state=active]:bg-sky-600 data-[state=active]:text-white text-xs">
              Studio Holiday Calendar ({publishedHolidayCount})
            </TabsTrigger>
            {canManageHolidays && (
              <TabsTrigger value="hr_holidays" className="data-[state=active]:bg-indigo-600 data-[state=active]:text-white text-xs">
                HR Holiday Management
              </TabsTrigger>
            )}
            {canApprove && (
              <TabsTrigger value="team" className="data-[state=active]:bg-crimson data-[state=active]:text-white text-xs">
                {canViewAllDepts ? 'Team Leave Requests (All)' : 'Team Leave Requests'}
              </TabsTrigger>
            )}
            {(canApprove || canResolveConflicts) && (
              <TabsTrigger value="conflicts" className="data-[state=active]:bg-crimson data-[state=active]:text-white text-xs">
                Attendance Conflicts
                {dashboard && dashboard.openConflictsCount > 0 ? (
                  <Badge className="ml-1.5 bg-amber-500 text-black text-[10px] px-1.5 py-0">
                    {dashboard.openConflictsCount}
                  </Badge>
                ) : null}
              </TabsTrigger>
            )}
          </TabsList>

          {/* Filter Bar for Leave Request Lists */}
          {(activeTab === 'mine' || activeTab === 'team') && (
            <Card className="bg-card/80 border border-sidebar-border p-4 space-y-3 mt-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <Filter className="w-3.5 h-3.5 text-crimson" /> Filters
                </span>
                <Button size="sm" variant="ghost" onClick={handleClearFilters} className="h-7 px-2 text-xs text-muted-foreground hover:text-white">
                  Clear Filters
                </Button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
                {activeTab === 'team' && canViewAllDepts && (
                  <Select value={departmentFilter} onValueChange={(v) => { setDepartmentFilter(v); setPage(1); }}>
                    <SelectTrigger className="bg-black/40 border-sidebar-border h-9 text-xs">
                      <SelectValue placeholder="All Departments" />
                    </SelectTrigger>
                    <SelectContent className="bg-card border-sidebar-border text-white">
                      <SelectItem value="ALL">All Departments</SelectItem>
                      {(meta?.departments || []).map((d) => (
                        <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}

                {activeTab === 'team' && canApprove && (
                  <Select value={employeeFilter} onValueChange={(v) => { setEmployeeFilter(v); setPage(1); }}>
                    <SelectTrigger className="bg-black/40 border-sidebar-border h-9 text-xs">
                      <SelectValue placeholder="All Employees" />
                    </SelectTrigger>
                    <SelectContent className="bg-card border-sidebar-border text-white">
                      <SelectItem value="ALL">All Employees</SelectItem>
                      {(meta?.employees || []).map((emp) => (
                        <SelectItem key={emp.id} value={emp.id}>
                          {emp.fullName} ({emp.departmentName})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}

                <Select value={statusFilter} onValueChange={(v) => { setStatusFilter(v); setPage(1); }}>
                  <SelectTrigger className="bg-black/40 border-sidebar-border h-9 text-xs">
                    <SelectValue placeholder="All Statuses" />
                  </SelectTrigger>
                  <SelectContent className="bg-card border-sidebar-border text-white">
                    <SelectItem value="ALL">All Statuses</SelectItem>
                    {(meta?.statuses || ['Pending', 'Approved', 'Rejected', 'Cancelled']).map((st) => (
                      <SelectItem key={st} value={st}>{st}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Select value={leaveTypeFilter} onValueChange={(v) => { setLeaveTypeFilter(v); setPage(1); }}>
                  <SelectTrigger className="bg-black/40 border-sidebar-border h-9 text-xs">
                    <SelectValue placeholder="All Leave Types" />
                  </SelectTrigger>
                  <SelectContent className="bg-card border-sidebar-border text-white">
                    <SelectItem value="ALL">All Leave Types</SelectItem>
                    {(meta?.leaveTypes || []).map((lt) => (
                      <SelectItem key={lt} value={lt}>{lt}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Input
                  type="date"
                  value={fromDateFilter}
                  onChange={(e) => { setFromDateFilter(e.target.value); setPage(1); }}
                  title="From Date"
                  className="bg-black/40 border-sidebar-border h-9 text-xs"
                />

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
                  <Input
                    value={searchFilter}
                    onChange={(e) => { setSearchFilter(e.target.value); setPage(1); }}
                    placeholder="Search name / reason..."
                    className="bg-black/40 border-sidebar-border h-9 text-xs pl-8"
                  />
                </div>
              </div>
            </Card>
          )}

          {/* A. My Leave Calendar + My Leave History (Isolated to current user) */}
          <TabsContent value="mine" className="mt-4 space-y-4">
            <LeaveCalendarTab
              month={calMonth}
              year={calYear}
              onChangeMonth={(m, y) => {
                setCalMonth(m);
                setCalYear(y);
              }}
              leaves={myCalendarLeaves}
              holidays={holidays.filter((h) => h.status === 'Published')}
              weeklyOffDays={weeklyOffDays}
              loading={calendarLoading}
              onApplyForDate={(ymd) => openApplyForDate(ymd)}
            />
            <Card className="bg-card border border-sidebar-border p-4 space-y-3">
              <h3 className="text-sm font-bold text-white">My Leave Request History</h3>
              {renderLeaveTable()}
            </Card>
          </TabsContent>

          {/* B. Central Studio Holiday Calendar (All active employees, read-only official view) */}
          <TabsContent value="studio_calendar" className="mt-4">
            <StudioHolidayCalendarTab
              year={studioCalYear}
              month={studioCalMonth}
              onChangeYear={(yr) => setStudioCalYear(yr)}
              onChangeMonth={(m, yr) => {
                setStudioCalMonth(m);
                setStudioCalYear(yr);
              }}
              publishedHolidays={publishedYearHolidays.length > 0 || studioCalYear !== nowIst.getUTCFullYear() ? publishedYearHolidays : holidays}
              weeklyOffDays={weeklyOffDays}
              nextWeeklyOff={dashboard?.nextWeeklyOff}
              loading={holidaysLoading}
            />
          </TabsContent>

          {/* C. HR Holiday Management (Authorized HR / Super Admin ONLY) */}
          {canManageHolidays && (
            <TabsContent value="hr_holidays" className="mt-4">
              <StudioHolidaysTab
                holidays={holidays}
                activeEmployeeCount={activeEmployeeCount}
                canManageHolidays={canManageHolidays}
                holidayTypes={holidayTypes}
                weeklyOffPolicy={weeklyOffPolicy}
                loading={holidaysLoading}
                onRefresh={refreshAll}
              />
            </TabsContent>
          )}

          {/* Team Leave Approvals (Lead / Admin / Super Admin) */}
          {canApprove && (
            <TabsContent value="team" className="mt-4">
              <Card className="bg-card border border-sidebar-border p-4 space-y-3">
                <h3 className="text-sm font-bold text-white">
                  {canViewAllDepts ? 'Studio Leave Requests (Approval Queue)' : 'Department Leave Requests'}
                </h3>
                {renderLeaveTable()}
              </Card>
            </TabsContent>
          )}

          {/* Attendance vs Leave Conflicts */}
          {(canApprove || canResolveConflicts) && (
            <TabsContent value="conflicts" className="mt-4">
              <AttendanceConflictsTab
                conflicts={conflicts}
                canResolveConflicts={canResolveConflicts}
                loading={conflictsLoading}
                onRefresh={refreshAll}
              />
            </TabsContent>
          )}
        </Tabs>

        {/* Apply for Leave Modal */}
        <Dialog open={applyOpen} onOpenChange={setApplyOpen}>
          <DialogContent className="bg-card border-sidebar-border text-white max-w-lg">
            <DialogHeader>
              <DialogTitle>Apply for Leave</DialogTitle>
              <DialogDescription>
                All leave applications start as Pending and require authorization from a non-self reviewer.
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleSubmitLeave} className="space-y-4">
              <div className="grid grid-cols-2 gap-3 rounded-lg bg-black/35 border border-sidebar-border p-3 text-xs">
                <div>
                  <span className="text-muted-foreground block">Employee</span>
                  <span className="font-semibold text-white">{displayName}</span>
                </div>
                <div>
                  <span className="text-muted-foreground block">Department / Role</span>
                  <span className="font-semibold text-white">{displayDept}{displayRole ? ` • ${displayRole}` : ''}</span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Leave Type *</Label>
                  <Select value={leaveType} onValueChange={setLeaveType}>
                    <SelectTrigger className="bg-black/40 border-sidebar-border">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-card border-sidebar-border text-white">
                      <SelectItem value="Casual Leave">Casual Leave</SelectItem>
                      <SelectItem value="Sick Leave">Sick Leave</SelectItem>
                      <SelectItem value="Earned Leave">Earned Leave</SelectItem>
                      <SelectItem value="Personal Leave">Personal Leave</SelectItem>
                      <SelectItem value="Emergency Leave">Emergency Leave</SelectItem>
                      <SelectItem value="Compensatory Off">Compensatory Off</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label>Duration Portion *</Label>
                  <Select
                    value={dayPortion}
                    onValueChange={(v) => {
                      const portion = v as LeaveDayPortion;
                      setDayPortion(portion);
                      if ((portion === 'FIRST_HALF' || portion === 'SECOND_HALF') && startDate) {
                        setEndDate(startDate);
                      }
                    }}
                  >
                    <SelectTrigger className="bg-black/40 border-sidebar-border">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-card border-sidebar-border text-white">
                      <SelectItem value="FULL_DAY">Full Day (1.0 / day)</SelectItem>
                      <SelectItem value="FIRST_HALF">1st Half (0.5 day)</SelectItem>
                      <SelectItem value="SECOND_HALF">2nd Half (0.5 day)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>{dayPortion === 'FULL_DAY' ? 'Start Date *' : 'Leave Date *'}</Label>
                  <Input
                    type="date"
                    value={startDate}
                    onChange={(e) => {
                      const v = e.target.value;
                      setStartDate(v);
                      if (dayPortion !== 'FULL_DAY' || !endDate || endDate < v) {
                        setEndDate(v);
                      }
                    }}
                    className="bg-black/40 border-sidebar-border"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>End Date *</Label>
                  <Input
                    type="date"
                    value={dayPortion === 'FULL_DAY' ? endDate : startDate}
                    min={startDate || undefined}
                    disabled={dayPortion !== 'FULL_DAY'}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="bg-black/40 border-sidebar-border disabled:opacity-60"
                    required
                  />
                </div>
              </div>

              {startDate && (
                <div className="rounded border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Estimated Billable Leave Duration: <strong className="font-mono text-sm">{clientEstimate.days} day(s)</strong>
                  </span>
                  <span className="text-[11px] text-emerald-300/80">
                    {clientEstimate.skippedWeeklyOffs > 0 ? `Excludes ${clientEstimate.skippedWeeklyOffs} Weekly Off • ` : ''}
                    {clientEstimate.holidayDeduction > 0 ? `Excludes ${clientEstimate.holidayDeduction}d Studio Holiday` : 'Working-day rule'}
                  </span>
                </div>
              )}

              <div className="space-y-1.5">
                <Label>Reason *</Label>
                <Textarea
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Provide reason for leave..."
                  className="bg-black/40 border-sidebar-border"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label>Optional Attachment (PDF / Image / Doc, max 5MB)</Label>
                <Input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.txt"
                  onChange={(e) => setAttachmentFile(e.target.files?.[0] || null)}
                  className="bg-black/40 border-sidebar-border text-xs file:text-white"
                />
              </div>

              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setApplyOpen(false)} className="border-sidebar-border">
                  Cancel
                </Button>
                <Button type="submit" disabled={submittingLeave} className="bg-crimson hover:bg-crimson/90 text-white">
                  {submittingLeave ? 'Submitting...' : 'Submit Leave Request'}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* Approve / Reject / Cancel Confirmation Dialog */}
        <Dialog open={Boolean(actionTarget)} onOpenChange={(o) => !o && setActionTarget(null)}>
          <DialogContent className="bg-card border-sidebar-border text-white max-w-md">
            <DialogHeader>
              <DialogTitle>
                {actionTarget?.mode === 'Approved' && 'Approve Leave Request'}
                {actionTarget?.mode === 'Rejected' && 'Reject Leave Request'}
                {actionTarget?.mode === 'Cancelled' && 'Cancel Leave Request'}
              </DialogTitle>
              <DialogDescription>
                {actionTarget?.leave.userName} • {actionTarget?.leave.type} ({actionTarget?.leave.dayPortionLabel}) • {actionTarget?.leave.startDate}
                {actionTarget?.leave.endDate !== actionTarget?.leave.startDate ? ` → ${actionTarget?.leave.endDate}` : ''}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-2">
              <Label>
                {actionTarget?.mode === 'Rejected' ? 'Mandatory Rejection Remarks *' : 'Remarks (Optional)'}
              </Label>
              <Textarea
                rows={3}
                value={actionRemarks}
                onChange={(e) => setActionRemarks(e.target.value)}
                placeholder={actionTarget?.mode === 'Rejected' ? 'Reason for rejection...' : 'Optional note...'}
                className="bg-black/40 border-sidebar-border"
              />
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => setActionTarget(null)} className="border-sidebar-border">
                Back
              </Button>
              <Button
                disabled={processingAction}
                onClick={handleConfirmAction}
                className={cn(
                  'text-white',
                  actionTarget?.mode === 'Approved' && 'bg-emerald-600 hover:bg-emerald-700',
                  actionTarget?.mode === 'Rejected' && 'bg-red-600 hover:bg-red-700',
                  actionTarget?.mode === 'Cancelled' && 'bg-zinc-700 hover:bg-zinc-600'
                )}
              >
                {processingAction ? 'Processing...' : `Confirm ${actionTarget?.mode}`}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </DashboardLayout>
  );
}
