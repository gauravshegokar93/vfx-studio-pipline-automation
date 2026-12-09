"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  Eye,
  Filter,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Send,
  UserCheck,
  XCircle,
  Ban,
  Building2,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
} from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { ProtectedRoute } from '@/components/auth/ProtectedRoute';
import { useAuth } from '@/context/AuthContext';
import { useLuminaStore } from '@/lib/store';
import { userService } from '@/services/userService';
import type { Leave, LeaveFilterOptionsResponse, LeaveSummary } from '@/lib/types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';

const EMPTY_SUMMARY: LeaveSummary = {
  total: 0,
  pending: 0,
  approved: 0,
  rejected: 0,
  cancelled: 0,
};

const DEFAULT_LEAVE_TYPES = [
  'Vacation',
  'Sick',
  'Casual',
  'Earned',
  'Holiday',
  'Emergency',
  'Unpaid',
];

function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getStatusBadgeClasses(status: string): string {
  switch (status) {
    case 'Approved':
      return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30';
    case 'Rejected':
      return 'bg-rose-500/15 text-rose-400 border-rose-500/30';
    case 'Cancelled':
      return 'bg-slate-500/20 text-slate-300 border-slate-500/30';
    case 'Pending':
    default:
      return 'bg-amber-500/15 text-amber-400 border-amber-500/30';
  }
}

export default function LeavesPage() {
  const { isAuthenticated, loading: authLoading, role: authRole, user: authUser } = useAuth();
  const { currentUser } = useLuminaStore();

  const activeUser = (currentUser || authUser) as any;
  const effectiveRole = String(activeUser?.roleName || activeUser?.role || authRole || '').trim();

  const [filterMeta, setFilterMeta] = useState<LeaveFilterOptionsResponse | null>(null);
  const [leaves, setLeaves] = useState<Leave[]>([]);
  const [summary, setSummary] = useState<LeaveSummary>(EMPTY_SUMMARY);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const pageSize = 15;

  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const canApprove = Boolean(
    filterMeta?.scope?.canApprove ??
      ['Super Admin', 'Admin', 'Production Head', 'Project Manager', 'Department Supervisor', 'Team Lead', 'Lead'].includes(effectiveRole)
  );
  const canViewAllDepartments = Boolean(
    filterMeta?.scope?.canViewAllDepartments ??
      ['Super Admin', 'Admin', 'Production Head'].includes(effectiveRole)
  );

  // Management view tab: 'team' (dept/studio requests) vs 'mine' (personal leaves)
  const [activeTab, setActiveTab] = useState<'manage' | 'mine'>('manage');
  const initializedTabRef = useRef(false);

  useEffect(() => {
    if (!initializedTabRef.current && effectiveRole) {
      setActiveTab(canApprove ? 'manage' : 'mine');
      initializedTabRef.current = true;
    }
  }, [effectiveRole, canApprove]);

  // Filter draft & applied state
  const [draftSearch, setDraftSearch] = useState('');
  const [draftStatus, setDraftStatus] = useState('ALL');
  const [draftLeaveType, setDraftLeaveType] = useState('ALL');
  const [draftDepartmentId, setDraftDepartmentId] = useState('ALL');
  const [draftUserId, setDraftUserId] = useState('ALL');
  const [draftFromDate, setDraftFromDate] = useState('');
  const [draftToDate, setDraftToDate] = useState('');

  const [appliedFilters, setAppliedFilters] = useState({
    search: '',
    status: 'ALL',
    leaveType: 'ALL',
    departmentId: 'ALL',
    userId: 'ALL',
    fromDate: '',
    toDate: '',
  });

  // New leave request state
  const [requestDialogOpen, setRequestDialogOpen] = useState(false);
  const [leaveType, setLeaveType] = useState('Vacation');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Detail modal
  const [detailLeave, setDetailLeave] = useState<Leave | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Action modal (Approve / Reject / Cancel)
  const [actionModal, setActionModal] = useState<{
    mode: 'Approved' | 'Rejected' | 'Cancelled';
    leave: Leave;
  } | null>(null);
  const [actionRemarks, setActionRemarks] = useState('');
  const [actionSubmitting, setActionSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);

  const calculatedDays = useMemo(() => {
    if (!startDate || !endDate) return 0;
    const s = new Date(`${startDate}T00:00:00Z`);
    const e = new Date(`${endDate}T00:00:00Z`);
    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) return 0;
    return Math.round((e.getTime() - s.getTime()) / 86400000) + 1;
  }, [startDate, endDate]);

  const loadFilterOptions = useCallback(async () => {
    try {
      const meta = await userService.getLeaveFilterOptions();
      setFilterMeta(meta);
    } catch (err: any) {
      console.error('[LeavesPage] Failed to load filter options:', err);
    }
  }, []);

  const loadLeaves = useCallback(
    async (targetPage = page) => {
      if (!isAuthenticated) return;
      const reqId = ++requestSeqRef.current;
      setLoading(true);
      setListError(null);
      try {
        const effectiveScope = !canApprove || activeTab === 'mine'
          ? 'mine'
          : canViewAllDepartments
            ? 'all'
            : 'team';

        const res = await userService.getLeavesPaged({
          scope: effectiveScope,
          status: appliedFilters.status,
          leaveType: appliedFilters.leaveType,
          departmentId: canViewAllDepartments && effectiveScope !== 'mine' ? appliedFilters.departmentId : undefined,
          userId: canApprove && effectiveScope !== 'mine' ? appliedFilters.userId : undefined,
          search: appliedFilters.search,
          fromDate: appliedFilters.fromDate || undefined,
          toDate: appliedFilters.toDate || undefined,
          page: targetPage,
          pageSize,
        });

        if (reqId !== requestSeqRef.current) return;
        setLeaves(res.items || []);
        setSummary(res.summary || EMPTY_SUMMARY);
        setTotalCount(res.totalCount || 0);
        setTotalPages(res.totalPages || 1);
        setPage(res.page || 1);
      } catch (err: any) {
        if (reqId !== requestSeqRef.current) return;
        const msg = err?.message || 'Failed to load leave requests';
        setListError(msg);
        setLeaves([]);
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [isAuthenticated, canApprove, canViewAllDepartments, activeTab, appliedFilters, page]
  );

  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      loadFilterOptions();
    }
  }, [authLoading, isAuthenticated, loadFilterOptions]);

  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      loadLeaves(page);
    }
  }, [authLoading, isAuthenticated, activeTab, appliedFilters, page, loadLeaves]);

  const filteredEmployeeOptions = useMemo(() => {
    const list = filterMeta?.employees || [];
    if (draftDepartmentId === 'ALL') return list;
    return list.filter((e) => e.departmentId === draftDepartmentId);
  }, [filterMeta?.employees, draftDepartmentId]);

  const leaveTypeOptions = filterMeta?.leaveTypes?.length
    ? filterMeta.leaveTypes
    : DEFAULT_LEAVE_TYPES;

  const handleApplyFilters = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (draftFromDate && draftToDate && draftToDate < draftFromDate) {
      toast({
        variant: 'destructive',
        title: 'Invalid Date Filter',
        description: 'To Date cannot be earlier than From Date.',
      });
      return;
    }
    setPage(1);
    setAppliedFilters({
      search: draftSearch.trim(),
      status: draftStatus,
      leaveType: draftLeaveType,
      departmentId: draftDepartmentId,
      userId: draftUserId,
      fromDate: draftFromDate,
      toDate: draftToDate,
    });
  };

  const handleClearFilters = () => {
    setDraftSearch('');
    setDraftStatus('ALL');
    setDraftLeaveType('ALL');
    setDraftDepartmentId('ALL');
    setDraftUserId('ALL');
    setDraftFromDate('');
    setDraftToDate('');
    setPage(1);
    setAppliedFilters({
      search: '',
      status: 'ALL',
      leaveType: 'ALL',
      departmentId: 'ALL',
      userId: 'ALL',
      fromDate: '',
      toDate: '',
    });
  };

  const handleQuickStatusFilter = (statusValue: string) => {
    setDraftStatus(statusValue);
    setPage(1);
    setAppliedFilters((prev) => ({ ...prev, status: statusValue }));
  };

  const handleTabChange = (nextTab: string) => {
    const val = nextTab === 'mine' ? 'mine' : 'manage';
    setActiveTab(val);
    setPage(1);
    if (val === 'mine') {
      setDraftDepartmentId('ALL');
      setDraftUserId('ALL');
      setAppliedFilters((prev) => ({
        ...prev,
        departmentId: 'ALL',
        userId: 'ALL',
      }));
    }
  };

  const handleSubmitLeave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (!startDate || !endDate) {
      setSubmitError('Please select both Start Date and End Date.');
      return;
    }
    if (endDate < startDate) {
      setSubmitError('End date cannot be earlier than start date.');
      return;
    }
    if (!reason.trim()) {
      setSubmitError('Please enter a reason for your leave request.');
      return;
    }

    setSubmitting(true);
    try {
      await userService.submitLeaveRequest({
        leaveType,
        fromDate: startDate,
        toDate: endDate,
        reason: reason.trim(),
      });
      toast({
        title: 'Leave Request Submitted',
        description: `Your ${leaveType} request (${startDate} to ${endDate}) is now pending approval.`,
      });
      setReason('');
      setStartDate('');
      setEndDate('');
      setRequestDialogOpen(false);
      await loadLeaves(1);
    } catch (err: any) {
      const msg = err?.message || 'Failed to submit leave request';
      setSubmitError(msg);
      toast({
        variant: 'destructive',
        title: 'Submission Failed',
        description: msg,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenDetail = async (item: Leave) => {
    setDetailLeave(item);
    setDetailLoading(true);
    try {
      const fresh = await userService.getLeaveById(item.id);
      if (fresh) setDetailLeave(fresh);
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Detail Error',
        description: err?.message || 'Could not load leave request details',
      });
    } finally {
      setDetailLoading(false);
    }
  };

  const handleOpenActionModal = (mode: 'Approved' | 'Rejected' | 'Cancelled', leave: Leave) => {
    setActionError(null);
    setActionRemarks('');
    setActionModal({ mode, leave });
  };

  const handleConfirmAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionModal) return;

    const trimmedRemarks = actionRemarks.trim();
    if (actionModal.mode === 'Rejected' && !trimmedRemarks) {
      setActionError('Rejection reason is mandatory.');
      return;
    }

    setActionSubmitting(true);
    setActionError(null);
    try {
      if (actionModal.mode === 'Cancelled') {
        await userService.cancelLeaveRequest(actionModal.leave.id, trimmedRemarks || undefined);
      } else {
        await userService.updateLeaveStatusWithResult(
          actionModal.leave.id,
          actionModal.mode,
          trimmedRemarks || undefined
        );
      }

      toast({
        title: `Request ${actionModal.mode}`,
        description: `Leave request #${actionModal.leave.id} has been ${actionModal.mode.toLowerCase()}.`,
      });
      setActionModal(null);
      setActionRemarks('');
      await loadLeaves(page);
    } catch (err: any) {
      const msg = err?.message || `Failed to mark leave as ${actionModal.mode}`;
      setActionError(msg);
      toast({
        variant: 'destructive',
        title: 'Action Failed',
        description: msg,
      });
    } finally {
      setActionSubmitting(false);
    }
  };

  const showingTeamOrAll = canApprove && activeTab === 'manage';

  const renderRequestFormFields = (idPrefix: string) => (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-type`} className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Leave Type
        </Label>
        <Select value={leaveType} onValueChange={setLeaveType}>
          <SelectTrigger id={`${idPrefix}-type`} className="bg-secondary/40 border-border/50 text-white">
            <SelectValue placeholder="Select Leave Type" />
          </SelectTrigger>
          <SelectContent className="bg-card border-border/50 text-white">
            {leaveTypeOptions.map((t) => (
              <SelectItem key={t} value={t}>
                {t}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-from`} className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            From Date
          </Label>
          <Input
            id={`${idPrefix}-from`}
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="bg-secondary/40 border-border/50 text-white"
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-to`} className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            To Date
          </Label>
          <Input
            id={`${idPrefix}-to`}
            type="date"
            value={endDate}
            min={startDate || undefined}
            onChange={(e) => setEndDate(e.target.value)}
            className="bg-secondary/40 border-border/50 text-white"
            required
          />
        </div>
      </div>

      {startDate && endDate && (
        <div className="rounded-md border border-border/40 bg-secondary/20 px-3 py-2 text-xs flex items-center justify-between">
          <span className="text-muted-foreground">Calculated Duration</span>
          <span className={cn('font-semibold', calculatedDays > 0 ? 'text-white' : 'text-rose-400')}>
            {calculatedDays > 0 ? `${calculatedDays} day${calculatedDays > 1 ? 's' : ''}` : 'Invalid date range'}
          </span>
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-reason`} className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Reason / Remarks
        </Label>
        <Textarea
          id={`${idPrefix}-reason`}
          placeholder="Describe your leave reason..."
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={1000}
          className="min-h-[96px] bg-secondary/40 border-border/50 text-white"
          required
        />
      </div>

      {submitError && (
        <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{submitError}</span>
        </div>
      )}
    </div>
  );

  return (
    <ProtectedRoute>
      <DashboardLayout>
        <div className="p-6 md:p-8 max-w-7xl mx-auto space-y-6">
          {/* Header */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border/40 pb-5">
            <div>
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-2xl md:text-3xl font-headline tracking-tight text-white">
                  {canApprove ? 'Leave Management' : 'Leave Requests'}
                </h1>
                {filterMeta?.scope?.roleName && (
                  <Badge variant="outline" className="border-border/50 bg-secondary/40 text-xs text-slate-200">
                    {filterMeta.scope.roleName}
                  </Badge>
                )}
                {!canViewAllDepartments && filterMeta?.scope?.departmentName && (
                  <Badge variant="outline" className="border-crimson/40 bg-crimson/10 text-xs text-crimson">
                    <Building2 className="w-3 h-3 mr-1" />
                    {filterMeta.scope.departmentName} Department
                  </Badge>
                )}
              </div>
              <p className="text-sm text-muted-foreground mt-1">
                {canViewAllDepartments
                  ? 'Review, filter, approve, and reject employee leave requests across all departments.'
                  : canApprove
                    ? 'Manage and review leave requests for employees within your authorized department.'
                    : 'Submit leave requests, track approval status, and view reviewer remarks.'}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => loadLeaves(page)}
                disabled={loading}
                className="border-border/50 bg-secondary/40 hover:bg-secondary/70 text-white"
              >
                <RefreshCw className={cn('w-4 h-4 mr-2', loading && 'animate-spin')} />
                Refresh
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  setSubmitError(null);
                  setRequestDialogOpen(true);
                }}
                className="bg-crimson hover:bg-crimson/90 text-white font-semibold"
              >
                <Plus className="w-4 h-4 mr-1.5" />
                Request Leave
              </Button>
            </div>
          </div>

          {/* Role View Tabs for Lead / Admin */}
          {canApprove && (
            <Tabs value={activeTab} onValueChange={handleTabChange}>
              <TabsList className="bg-card/70 border border-border/40">
                <TabsTrigger value="manage" className="data-[state=active]:bg-crimson data-[state=active]:text-white">
                  {canViewAllDepartments ? 'All Studio Requests' : 'Department Requests'}
                </TabsTrigger>
                <TabsTrigger value="mine" className="data-[state=active]:bg-crimson data-[state=active]:text-white">
                  My Leave Requests
                </TabsTrigger>
              </TabsList>
            </Tabs>
          )}

          {/* Summary KPI Cards */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Card
              onClick={() => handleQuickStatusFilter('ALL')}
              className={cn(
                'bg-card/60 border-border/40 cursor-pointer transition-colors hover:border-border',
                appliedFilters.status === 'ALL' && 'ring-1 ring-crimson/60 border-crimson/50'
              )}
            >
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground font-semibold">Total</p>
                  <p className="text-2xl font-bold text-white mt-0.5">{summary.total}</p>
                </div>
                <Calendar className="w-5 h-5 text-slate-400" />
              </CardContent>
            </Card>

            <Card
              onClick={() => handleQuickStatusFilter('Pending')}
              className={cn(
                'bg-card/60 border-border/40 cursor-pointer transition-colors hover:border-amber-500/40',
                appliedFilters.status === 'Pending' && 'ring-1 ring-amber-400/60 border-amber-500/50'
              )}
            >
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-amber-400/90 font-semibold">Pending</p>
                  <p className="text-2xl font-bold text-amber-400 mt-0.5">{summary.pending}</p>
                </div>
                <Clock className="w-5 h-5 text-amber-400" />
              </CardContent>
            </Card>

            <Card
              onClick={() => handleQuickStatusFilter('Approved')}
              className={cn(
                'bg-card/60 border-border/40 cursor-pointer transition-colors hover:border-emerald-500/40',
                appliedFilters.status === 'Approved' && 'ring-1 ring-emerald-400/60 border-emerald-500/50'
              )}
            >
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-emerald-400/90 font-semibold">Approved</p>
                  <p className="text-2xl font-bold text-emerald-400 mt-0.5">{summary.approved}</p>
                </div>
                <CheckCircle2 className="w-5 h-5 text-emerald-400" />
              </CardContent>
            </Card>

            <Card
              onClick={() => handleQuickStatusFilter('Rejected')}
              className={cn(
                'bg-card/60 border-border/40 cursor-pointer transition-colors hover:border-rose-500/40',
                appliedFilters.status === 'Rejected' && 'ring-1 ring-rose-400/60 border-rose-500/50'
              )}
            >
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-rose-400/90 font-semibold">Rejected</p>
                  <p className="text-2xl font-bold text-rose-400 mt-0.5">{summary.rejected}</p>
                </div>
                <XCircle className="w-5 h-5 text-rose-400" />
              </CardContent>
            </Card>

            <Card
              onClick={() => handleQuickStatusFilter('Cancelled')}
              className={cn(
                'bg-card/60 border-border/40 cursor-pointer transition-colors hover:border-slate-500/40',
                appliedFilters.status === 'Cancelled' && 'ring-1 ring-slate-400/60 border-slate-500/50'
              )}
            >
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">Cancelled</p>
                  <p className="text-2xl font-bold text-slate-300 mt-0.5">{summary.cancelled}</p>
                </div>
                <Ban className="w-5 h-5 text-slate-400" />
              </CardContent>
            </Card>
          </div>

          <div className={cn('grid grid-cols-1 gap-6', !canApprove && 'lg:grid-cols-12')}>
            {/* Inline submission form for Artists so they can apply directly */}
            {!canApprove && (
              <Card className="lg:col-span-4 bg-card/60 border-border/40 h-fit">
                <CardHeader>
                  <CardTitle className="text-lg font-headline flex items-center gap-2 text-white">
                    <Send className="w-4 h-4 text-crimson" />
                    Submit Leave Request
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Select leave dates and reason for supervisor or admin review.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handleSubmitLeave} className="space-y-4">
                    {renderRequestFormFields('inline')}
                    <Button
                      type="submit"
                      disabled={submitting}
                      className="w-full bg-crimson hover:bg-crimson/90 text-white font-semibold"
                    >
                      {submitting ? (
                        <>
                          <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                          Submitting...
                        </>
                      ) : (
                        <>
                          <Send className="w-4 h-4 mr-2" />
                          Submit Leave Request
                        </>
                      )}
                    </Button>
                  </form>
                </CardContent>
              </Card>
            )}

            {/* Main List + Filter Card */}
            <div className={cn(!canApprove ? 'lg:col-span-8 space-y-4' : 'space-y-4')}>
              {/* Filter Bar */}
              <Card className="bg-card/60 border-border/40">
                <CardContent className="p-4">
                  <form onSubmit={handleApplyFilters} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="relative">
                      <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-2.5" />
                      <Input
                        aria-label="Search leave requests"
                        placeholder={showingTeamOrAll ? 'Search name, ID, reason...' : 'Search type or reason...'}
                        value={draftSearch}
                        onChange={(e) => setDraftSearch(e.target.value)}
                        className="pl-9 bg-secondary/40 border-border/50 text-white"
                      />
                    </div>

                    {showingTeamOrAll && canViewAllDepartments && (
                      <Select
                        value={draftDepartmentId}
                        onValueChange={(val) => {
                          setDraftDepartmentId(val);
                          setDraftUserId('ALL');
                        }}
                      >
                        <SelectTrigger aria-label="Filter by Department" className="bg-secondary/40 border-border/50 text-white">
                          <SelectValue placeholder="All Departments" />
                        </SelectTrigger>
                        <SelectContent className="bg-card border-border/50 text-white">
                          <SelectItem value="ALL">All Departments</SelectItem>
                          {(filterMeta?.departments || []).map((dept) => (
                            <SelectItem key={dept.id} value={dept.id}>
                              {dept.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}

                    {showingTeamOrAll && (
                      <Select value={draftUserId} onValueChange={setDraftUserId}>
                        <SelectTrigger aria-label="Filter by Employee" className="bg-secondary/40 border-border/50 text-white">
                          <SelectValue placeholder="All Employees" />
                        </SelectTrigger>
                        <SelectContent className="bg-card border-border/50 text-white max-h-72">
                          <SelectItem value="ALL">All Employees</SelectItem>
                          {filteredEmployeeOptions.map((emp) => (
                            <SelectItem key={emp.id} value={emp.id}>
                              {emp.fullName} ({emp.employeeCode})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}

                    <Select value={draftStatus} onValueChange={setDraftStatus}>
                      <SelectTrigger aria-label="Filter by Status" className="bg-secondary/40 border-border/50 text-white">
                        <SelectValue placeholder="All Statuses" />
                      </SelectTrigger>
                      <SelectContent className="bg-card border-border/50 text-white">
                        <SelectItem value="ALL">All Statuses</SelectItem>
                        <SelectItem value="Pending">Pending</SelectItem>
                        <SelectItem value="Approved">Approved</SelectItem>
                        <SelectItem value="Rejected">Rejected</SelectItem>
                        <SelectItem value="Cancelled">Cancelled</SelectItem>
                      </SelectContent>
                    </Select>

                    <Select value={draftLeaveType} onValueChange={setDraftLeaveType}>
                      <SelectTrigger aria-label="Filter by Leave Type" className="bg-secondary/40 border-border/50 text-white">
                        <SelectValue placeholder="All Leave Types" />
                      </SelectTrigger>
                      <SelectContent className="bg-card border-border/50 text-white">
                        <SelectItem value="ALL">All Leave Types</SelectItem>
                        {leaveTypeOptions.map((t) => (
                          <SelectItem key={t} value={t}>
                            {t}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <Input
                      type="date"
                      aria-label="Filter From Date"
                      value={draftFromDate}
                      onChange={(e) => setDraftFromDate(e.target.value)}
                      className="bg-secondary/40 border-border/50 text-white"
                      title="Leave overlaps from date"
                    />

                    <Input
                      type="date"
                      aria-label="Filter To Date"
                      value={draftToDate}
                      onChange={(e) => setDraftToDate(e.target.value)}
                      className="bg-secondary/40 border-border/50 text-white"
                      title="Leave overlaps to date"
                    />

                    <div className="flex items-center gap-2">
                      <Button type="submit" size="sm" className="bg-crimson hover:bg-crimson/90 text-white flex-1">
                        <Filter className="w-3.5 h-3.5 mr-1.5" />
                        Apply
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleClearFilters}
                        className="border-border/50 bg-secondary/40 hover:bg-secondary/70 text-slate-200"
                      >
                        Clear
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>

              {/* Error Alert */}
              {listError && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-300 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{listError}</span>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => loadLeaves(page)} className="border-rose-500/40 text-rose-200">
                    Retry
                  </Button>
                </div>
              )}

              {/* Table Card */}
              <Card className="bg-card/60 border-border/40 overflow-hidden">
                <CardHeader className="pb-3 flex flex-row items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-lg font-headline text-white flex items-center gap-2">
                      <UserCheck className="w-5 h-5 text-crimson" />
                      {showingTeamOrAll
                        ? canViewAllDepartments
                          ? 'Employee Leave Requests'
                          : 'Department Leave Requests'
                        : 'My Leave History'}
                    </CardTitle>
                    <CardDescription className="text-xs mt-0.5">
                      Showing {leaves.length} of {totalCount} matching request{totalCount === 1 ? '' : 's'}
                    </CardDescription>
                  </div>
                </CardHeader>

                <CardContent className="p-0">
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader className="bg-secondary/30">
                        <TableRow className="border-border/40 hover:bg-transparent">
                          {showingTeamOrAll && <TableHead className="text-xs font-semibold text-muted-foreground">Employee</TableHead>}
                          {showingTeamOrAll && <TableHead className="text-xs font-semibold text-muted-foreground">Department</TableHead>}
                          <TableHead className="text-xs font-semibold text-muted-foreground">Type</TableHead>
                          <TableHead className="text-xs font-semibold text-muted-foreground">Leave Dates</TableHead>
                          <TableHead className="text-xs font-semibold text-muted-foreground">Reason</TableHead>
                          <TableHead className="text-xs font-semibold text-muted-foreground">Status</TableHead>
                          <TableHead className="text-xs font-semibold text-muted-foreground">Decision / Remarks</TableHead>
                          <TableHead className="text-right text-xs font-semibold text-muted-foreground">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {loading ? (
                          <TableRow>
                            <TableCell colSpan={showingTeamOrAll ? 8 : 6} className="h-32 text-center text-muted-foreground">
                              <div className="flex items-center justify-center gap-2">
                                <Loader2 className="w-4 h-4 animate-spin text-crimson" />
                                Loading leave requests...
                              </div>
                            </TableCell>
                          </TableRow>
                        ) : leaves.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={showingTeamOrAll ? 8 : 6} className="h-32 text-center text-muted-foreground">
                              No leave requests found matching the selected filters.
                            </TableCell>
                          </TableRow>
                        ) : (
                          leaves.map((item) => {
                            const reviewerName =
                              item.status === 'Approved'
                                ? item.approvedByName
                                : item.status === 'Rejected'
                                  ? item.rejectedByName
                                  : item.status === 'Cancelled'
                                    ? item.cancelledByName
                                    : null;
                            return (
                              <TableRow key={item.id} className="border-border/30 hover:bg-secondary/20">
                                {showingTeamOrAll && (
                                  <TableCell>
                                    <div className="font-medium text-white text-sm">{item.userName || 'Employee'}</div>
                                    <div className="text-xs text-muted-foreground">{item.employeeCode || `ID ${item.userId}`}</div>
                                  </TableCell>
                                )}
                                {showingTeamOrAll && (
                                  <TableCell>
                                    <Badge variant="outline" className="border-border/50 bg-secondary/40 text-xs text-slate-200">
                                      {item.departmentName || 'General'}
                                    </Badge>
                                  </TableCell>
                                )}
                                <TableCell className="text-sm font-medium text-white">{item.type}</TableCell>
                                <TableCell>
                                  <div className="text-xs text-white font-mono">
                                    {item.startDate} → {item.endDate}
                                  </div>
                                  <div className="text-[11px] text-muted-foreground">
                                    {item.totalDays ?? 1} day{(item.totalDays ?? 1) > 1 ? 's' : ''}
                                  </div>
                                </TableCell>
                                <TableCell className="max-w-[220px]">
                                  <p className="text-xs text-slate-300 truncate" title={item.reason || ''}>
                                    {item.reason || '—'}
                                  </p>
                                </TableCell>
                                <TableCell>
                                  <Badge variant="outline" className={cn('text-xs font-medium', getStatusBadgeClasses(item.status))}>
                                    {item.status}
                                  </Badge>
                                </TableCell>
                                <TableCell className="max-w-[200px]">
                                  {reviewerName ? (
                                    <div className="text-xs text-slate-300 truncate" title={item.remarks || ''}>
                                      <span className="text-muted-foreground">By </span>
                                      {reviewerName}
                                      {item.remarks ? ` — "${item.remarks}"` : ''}
                                    </div>
                                  ) : (
                                    <span className="text-xs text-muted-foreground">
                                      {item.remarks || 'Awaiting review'}
                                    </span>
                                  )}
                                </TableCell>
                                <TableCell className="text-right">
                                  <div className="flex items-center justify-end gap-1.5">
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      onClick={() => handleOpenDetail(item)}
                                      className="h-7 px-2 border-border/50 bg-secondary/40 hover:bg-secondary/70 text-slate-200"
                                      title="View details"
                                    >
                                      <Eye className="w-3.5 h-3.5" />
                                    </Button>

                                    {item.canApprove && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        onClick={() => handleOpenActionModal('Approved', item)}
                                        className="h-7 px-2.5 bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 border border-emerald-500/40 text-xs"
                                      >
                                        Approve
                                      </Button>
                                    )}

                                    {item.canReject && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        onClick={() => handleOpenActionModal('Rejected', item)}
                                        className="h-7 px-2.5 bg-rose-600/20 hover:bg-rose-600/35 text-rose-300 border border-rose-500/40 text-xs"
                                      >
                                        Reject
                                      </Button>
                                    )}

                                    {item.canCancel && (
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        onClick={() => handleOpenActionModal('Cancelled', item)}
                                        className="h-7 px-2.5 border-slate-500/40 bg-slate-500/15 hover:bg-slate-500/30 text-slate-200 text-xs"
                                      >
                                        Cancel
                                      </Button>
                                    )}
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          })
                        )}
                      </TableBody>
                    </Table>
                  </div>

                  {/* Pagination Footer */}
                  {totalCount > 0 && (
                    <div className="flex items-center justify-between px-4 py-3 border-t border-border/40 text-xs text-muted-foreground">
                      <span>
                        Page {page} of {totalPages} ({totalCount} total)
                      </span>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={page <= 1 || loading}
                          onClick={() => setPage((p) => Math.max(1, p - 1))}
                          className="h-7 px-2.5 border-border/50 bg-secondary/40 text-slate-200"
                        >
                          <ChevronLeft className="w-3.5 h-3.5 mr-1" />
                          Prev
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={page >= totalPages || loading}
                          onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                          className="h-7 px-2.5 border-border/50 bg-secondary/40 text-slate-200"
                        >
                          Next
                          <ChevronRight className="w-3.5 h-3.5 ml-1" />
                        </Button>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        </div>

        {/* Submit Leave Request Dialog */}
        <Dialog open={requestDialogOpen} onOpenChange={setRequestDialogOpen}>
          <DialogContent className="bg-card border-border/50 text-white sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="font-headline flex items-center gap-2">
                <Calendar className="w-5 h-5 text-crimson" />
                Request Leave
              </DialogTitle>
              <DialogDescription>
                Submit a new leave request for approval. Overlapping pending or approved dates are automatically prevented.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleSubmitLeave} className="space-y-4">
              {renderRequestFormFields('modal')}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setRequestDialogOpen(false)}
                  className="border-border/50 bg-secondary/40 text-slate-200"
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={submitting} className="bg-crimson hover:bg-crimson/90 text-white">
                  {submitting ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}
                  Submit Request
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* Leave Detail Dialog */}
        <Dialog open={Boolean(detailLeave)} onOpenChange={(open) => !open && setDetailLeave(null)}>
          <DialogContent className="bg-card border-border/50 text-white sm:max-w-lg">
            <DialogHeader>
              <DialogTitle className="font-headline flex items-center justify-between gap-2 pr-6">
                <span>Leave Request #{detailLeave?.id}</span>
                {detailLeave && (
                  <Badge variant="outline" className={cn('text-xs', getStatusBadgeClasses(detailLeave.status))}>
                    {detailLeave.status}
                  </Badge>
                )}
              </DialogTitle>
              <DialogDescription>
                Complete leave summary, employee details, and approval audit trail.
              </DialogDescription>
            </DialogHeader>

            {detailLeave && (
              <div className="space-y-4 text-sm">
                {detailLoading && (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Refreshing latest record...
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3 rounded-lg border border-border/40 bg-secondary/20 p-3">
                  <div>
                    <p className="text-[11px] uppercase text-muted-foreground">Employee</p>
                    <p className="font-medium text-white">{detailLeave.userName}</p>
                    <p className="text-xs text-muted-foreground">{detailLeave.employeeCode}</p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase text-muted-foreground">Department / Role</p>
                    <p className="font-medium text-white">{detailLeave.departmentName || 'General'}</p>
                    <p className="text-xs text-muted-foreground">{detailLeave.roleName || 'Staff'}</p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase text-muted-foreground">Leave Type</p>
                    <p className="font-medium text-white">{detailLeave.type}</p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase text-muted-foreground">Duration</p>
                    <p className="font-medium text-white font-mono">
                      {detailLeave.startDate} → {detailLeave.endDate} ({detailLeave.totalDays ?? 1}d)
                    </p>
                  </div>
                </div>

                <div>
                  <p className="text-[11px] uppercase text-muted-foreground mb-1">Reason</p>
                  <div className="rounded-md border border-border/40 bg-secondary/20 p-3 text-slate-200 whitespace-pre-wrap">
                    {detailLeave.reason || '—'}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-border/40 bg-secondary/20 p-3 text-xs">
                  <div>
                    <p className="text-muted-foreground uppercase text-[10px]">Submitted On</p>
                    <p className="text-slate-200 mt-0.5">{formatDateTime(detailLeave.createdDate)}</p>
                  </div>

                  {detailLeave.approvedByName && (
                    <div>
                      <p className="text-emerald-400 uppercase text-[10px]">Approved By</p>
                      <p className="text-slate-200 mt-0.5">
                        {detailLeave.approvedByName} ({formatDateTime(detailLeave.approvedDate)})
                      </p>
                    </div>
                  )}

                  {detailLeave.rejectedByName && (
                    <div>
                      <p className="text-rose-400 uppercase text-[10px]">Rejected By</p>
                      <p className="text-slate-200 mt-0.5">
                        {detailLeave.rejectedByName} ({formatDateTime(detailLeave.rejectedDate)})
                      </p>
                    </div>
                  )}

                  {detailLeave.cancelledByName && (
                    <div>
                      <p className="text-slate-400 uppercase text-[10px]">Cancelled By</p>
                      <p className="text-slate-200 mt-0.5">
                        {detailLeave.cancelledByName} ({formatDateTime(detailLeave.cancelledDate)})
                      </p>
                    </div>
                  )}
                </div>

                {detailLeave.remarks && (
                  <div>
                    <p className="text-[11px] uppercase text-muted-foreground mb-1">Approver / Decision Remarks</p>
                    <div className="rounded-md border border-border/40 bg-secondary/20 p-3 text-slate-200 whitespace-pre-wrap">
                      {detailLeave.remarks}
                    </div>
                  </div>
                )}
              </div>
            )}

            <DialogFooter className="gap-2">
              {detailLeave?.canApprove && (
                <Button
                  type="button"
                  onClick={() => {
                    const target = detailLeave;
                    setDetailLeave(null);
                    handleOpenActionModal('Approved', target);
                  }}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  Approve
                </Button>
              )}
              {detailLeave?.canReject && (
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => {
                    const target = detailLeave;
                    setDetailLeave(null);
                    handleOpenActionModal('Rejected', target);
                  }}
                >
                  Reject
                </Button>
              )}
              {detailLeave?.canCancel && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    const target = detailLeave;
                    setDetailLeave(null);
                    handleOpenActionModal('Cancelled', target);
                  }}
                  className="border-slate-500/40 text-slate-200"
                >
                  Cancel Request
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={() => setDetailLeave(null)}
                className="border-border/50 bg-secondary/40 text-slate-200"
              >
                Close
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Approve / Reject / Cancel Confirmation Dialog */}
        <Dialog open={Boolean(actionModal)} onOpenChange={(open) => !open && setActionModal(null)}>
          <DialogContent className="bg-card border-border/50 text-white sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="font-headline">
                {actionModal?.mode === 'Approved'
                  ? 'Approve Leave Request'
                  : actionModal?.mode === 'Rejected'
                    ? 'Reject Leave Request'
                    : 'Cancel Leave Request'}
              </DialogTitle>
              <DialogDescription>
                {actionModal?.leave.userName} • {actionModal?.leave.type} ({actionModal?.leave.startDate} to {actionModal?.leave.endDate})
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleConfirmAction} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="action-remarks" className="text-xs uppercase tracking-wider text-muted-foreground">
                  {actionModal?.mode === 'Rejected' ? 'Rejection Reason (Required)' : 'Remarks (Optional)'}
                </Label>
                <Textarea
                  id="action-remarks"
                  placeholder={
                    actionModal?.mode === 'Rejected'
                      ? 'Provide the reason for rejecting this leave request...'
                      : 'Optional notes for audit record...'
                  }
                  value={actionRemarks}
                  onChange={(e) => setActionRemarks(e.target.value)}
                  maxLength={1000}
                  required={actionModal?.mode === 'Rejected'}
                  className="min-h-[90px] bg-secondary/40 border-border/50 text-white"
                />
              </div>

              {actionError && (
                <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{actionError}</span>
                </div>
              )}

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setActionModal(null)}
                  className="border-border/50 bg-secondary/40 text-slate-200"
                >
                  Back
                </Button>
                <Button
                  type="submit"
                  disabled={actionSubmitting}
                  className={cn(
                    'text-white',
                    actionModal?.mode === 'Approved'
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : actionModal?.mode === 'Rejected'
                        ? 'bg-rose-600 hover:bg-rose-700'
                        : 'bg-slate-600 hover:bg-slate-700'
                  )}
                >
                  {actionSubmitting && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                  Confirm {actionModal?.mode}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </DashboardLayout>
    </ProtectedRoute>
  );
}
