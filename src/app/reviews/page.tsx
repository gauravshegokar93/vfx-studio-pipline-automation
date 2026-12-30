"use client";

import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import Link from 'next/link';
import { AppSidebar } from '@/components/layout/sidebar';
import { usePersistentPageState, useDebouncedValue, useScrollRestoration } from '@/hooks/usePersistentPageState';
import { taskDetailHref } from '@/lib/task-navigation';
import {
  taskService,
  UnifiedReviewQueueItem,
  UnifiedReviewQueueResponse,
  InlineClientItem,
} from '@/services/taskService';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import {
  CheckCircle2,
  Star,
  AlertCircle,
  Loader2,
  Search,
  RefreshCw,
  Building2,
  Plus,
  MoreHorizontal,
  ExternalLink,
  History,
  FileText,
  ChevronDown,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatDateTimeLocal } from '@/lib/formatTime';
import { useAuth } from '@/context/AuthContext';
import {
  getWorkflowStateMeta,
  WORKFLOW_STAGE_FILTER_OPTIONS,
} from '@/lib/workflow-status';
import { TaskKbHistoryDialog } from '@/components/tasks/TaskKbHistoryDialog';
import { ReviewTaskDetailDrawer } from '@/components/reviews/ReviewTaskDetailDrawer';

type PrimaryTab = 'ALL' | 'MY_DEPT' | 'NEEDS_REVIEW' | 'REVISIONS' | 'COMPLETED';

const PRIMARY_TABS: Array<{ id: PrimaryTab; label: string }> = [
  { id: 'ALL', label: 'All Tasks' },
  { id: 'MY_DEPT', label: 'My Department' },
  { id: 'NEEDS_REVIEW', label: 'Needs Review' },
  { id: 'REVISIONS', label: 'Revisions' },
  { id: 'COMPLETED', label: 'Completed' },
];

const ACTION_CONFIG: Record<
  string,
  {
    label: string;
    menuLabel?: string;
    primaryClass: string;
    needsReason?: boolean;
    needsRemarks?: boolean;
    needsRating?: boolean;
    needsClientDelivery?: boolean;
    needsTargetArtists?: boolean;
    title: string;
    description: string;
  }
> = {
  START_WORK: {
    label: 'Start Work',
    primaryClass: 'bg-blue-600 hover:bg-blue-700 text-white',
    title: 'Start Artist Work',
    description: 'Move assignment to In Progress.',
  },
  RESPOND_CORRECTION: {
    label: 'Start Revision',
    primaryClass: 'bg-orange-600 hover:bg-orange-700 text-white',
    title: 'Start Work on Kickback',
    description: 'Resume working on this correction round.',
  },
  SUBMIT_LEAD_REVIEW: {
    label: 'Submit Review',
    primaryClass: 'bg-amber-600 hover:bg-amber-700 text-white',
    needsRemarks: true,
    title: 'Submit for Lead Review',
    description: 'Submit completed artist work to Team Lead for review.',
  },
  APPROVE_TO_SUP: {
    label: 'Approve',
    menuLabel: 'Approve to Sup Review',
    primaryClass: 'bg-emerald-600 hover:bg-emerald-700 text-white',
    needsRating: true,
    needsRemarks: true,
    title: 'Lead Approve → Sup Review',
    description: 'Approve Lead Review and forward this assignment to Supervisor / QC Review.',
  },
  SEND_LEAD_KB: {
    label: 'Request Changes (Lead KB)',
    primaryClass: 'bg-orange-600 hover:bg-orange-700 text-white',
    needsReason: true,
    needsRemarks: true,
    title: 'Request Changes (Lead KB)',
    description: 'Record a Lead KB correction event attributed to you and return task to artist.',
  },
  INTERNAL_APPROVE: {
    label: 'Approve',
    menuLabel: 'Internal Approve',
    primaryClass: 'bg-emerald-600 hover:bg-emerald-700 text-white',
    needsRating: true,
    needsRemarks: true,
    title: 'Supervisor / QC Internal Approve',
    description: 'Grant authoritative Internal Approval. Does not mark client Final Approve.',
  },
  SEND_SUP_KB: {
    label: 'Request Changes (Sup KB)',
    primaryClass: 'bg-orange-600 hover:bg-orange-700 text-white',
    needsReason: true,
    needsRemarks: true,
    title: 'Request Changes (Sup KB)',
    description: 'Record a Supervisor KB correction event attributed to you and return task to artist.',
  },
  HOLD: {
    label: 'Hold',
    primaryClass: 'bg-zinc-600 hover:bg-zinc-700 text-white',
    needsReason: true,
    title: 'Place Task on Hold',
    description: 'Place task/assignment on Hold while preserving prior workflow status.',
  },
  INTERNAL_HOLD: {
    label: 'Internal Hold',
    primaryClass: 'bg-amber-700 hover:bg-amber-600 text-white',
    needsReason: true,
    title: 'Place on Internal Hold',
    description: 'Place task/assignment on Internal Hold while preserving prior workflow status.',
  },
  RESUME_HOLD: {
    label: 'Resume',
    primaryClass: 'bg-blue-600 hover:bg-blue-700 text-white',
    needsRemarks: true,
    title: 'Resume from Hold',
    description: 'Restore previous workflow status prior to Hold.',
  },
  OMIT: {
    label: 'Omit',
    primaryClass: 'bg-red-700 hover:bg-red-600 text-white',
    needsReason: true,
    title: 'Omit Task (Soft State)',
    description: 'Soft-mark this task as OMIT while preserving assignments, TimeLogs, and KB history.',
  },
  SEND_TO_CLIENT: {
    label: 'Send to Client',
    primaryClass: 'bg-blue-600 hover:bg-blue-700 text-white',
    needsClientDelivery: true,
    needsRemarks: true,
    title: 'Send Internally Approved Work to Client',
    description: 'Deliver internally approved shot to client and move workflow to Client Review Pending.',
  },
  RECORD_CLIENT_KB: {
    label: 'Request Changes (Client KB)',
    primaryClass: 'bg-orange-600 hover:bg-orange-700 text-white',
    needsReason: true,
    needsRemarks: true,
    needsTargetArtists: true,
    title: 'Record Client KB Correction',
    description: 'Record Client KB against the selected artist assignment(s) without overwriting other artists.',
  },
  RECORD_CLIENT_APPROVAL: {
    label: 'Final Approve',
    primaryClass: 'bg-emerald-600 hover:bg-emerald-700 text-white',
    needsRemarks: true,
    title: 'Record Client Final Approval',
    description: 'Record Client Final Approval and close the client delivery round.',
  },
};

function getShotGridBadgeClass(wf?: string | null): string {
  const code = String(wf || '').toUpperCase();
  if (code === 'INTERNAL_APPROVE' || code === 'FINAL_APPROVE') {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';
  }
  if (code === 'LEAD_REVIEW' || code === 'SUP_REVIEW') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
  }
  if (code === 'LEAD_KB' || code === 'SUP_KB' || code === 'CLIENT_KB') {
    return 'bg-orange-500/15 text-orange-300 border-orange-500/40';
  }
  if (code === 'CLIENT_REVIEW_PENDING' || code === 'IN_PROGRESS') {
    return 'bg-blue-500/15 text-blue-300 border-blue-500/40';
  }
  if (code === 'HOLD' || code === 'INTERNAL_HOLD' || code === 'OMIT') {
    return 'bg-red-500/15 text-red-300 border-red-500/40';
  }
  return 'bg-zinc-500/15 text-zinc-300 border-zinc-500/40';
}

function getPrimaryActionForRow(item: UnifiedReviewQueueItem): string | null {
  const avail = item.availableActions || [];
  if (avail.length === 0) return null;
  const wf = String(item.workflowStatus || '').toUpperCase();

  const priorityByStatus: Record<string, string[]> = {
    LEAD_REVIEW: ['APPROVE_TO_SUP'],
    SUP_REVIEW: ['INTERNAL_APPROVE'],
    READY_TO_START: ['START_WORK'],
    IN_PROGRESS: ['SUBMIT_LEAD_REVIEW'],
    LEAD_KB: ['RESPOND_CORRECTION', 'SUBMIT_LEAD_REVIEW'],
    SUP_KB: ['RESPOND_CORRECTION', 'SUBMIT_LEAD_REVIEW'],
    CLIENT_KB: ['RESPOND_CORRECTION', 'SUBMIT_LEAD_REVIEW'],
    INTERNAL_APPROVE: ['SEND_TO_CLIENT'],
    CLIENT_REVIEW_PENDING: ['RECORD_CLIENT_APPROVAL'],
    HOLD: ['RESUME_HOLD'],
    INTERNAL_HOLD: ['RESUME_HOLD'],
    FINAL_APPROVE: [],
    OMIT: [],
  };

  const candidates = priorityByStatus[wf] || [];
  for (const c of candidates) {
    if (avail.includes(c)) return c;
  }
  return null;
}

export default function ReviewQueuePage() {
  const { user, loading: authLoading } = useAuth();
  const canViewEstimatedBid = !user || (user.role !== 'Artist' && user.role !== 'Team Lead');

  const [queue, setQueue] = useState<UnifiedReviewQueueItem[]>([]);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [roleContext, setRoleContext] = useState<UnifiedReviewQueueResponse['roleContext']>();
  const [departmentName, setDepartmentName] = useState<string>('');
  const [isStudioManagement, setIsStudioManagement] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Filters (persisted per tab & synced to URL)
  const {
    state: filterState,
    updateFields: updateFilterState,
    resetState: resetFilterState,
    hydrated,
  } = usePersistentPageState({
    pageKey: '/reviews',
    urlKeys: ['primaryTab', 'workflowStatusFilter', 'stageIdFilter', 'projectFilter'],
    defaults: {
      primaryTab: 'ALL' as PrimaryTab,
      workflowStatusFilter: 'all',
      stageIdFilter: 'all',
      projectFilter: 'all',
      searchTerm: '',
    },
  });

  const {
    primaryTab,
    workflowStatusFilter,
    stageIdFilter,
    projectFilter,
    searchTerm,
  } = filterState;
  const debouncedSearchTerm = useDebouncedValue(searchTerm, 250);
  const setPrimaryTab = (val: PrimaryTab) => updateFilterState({ primaryTab: val });
  const setWorkflowStatusFilter = (val: string) => updateFilterState({ workflowStatusFilter: val });
  const setStageIdFilter = (val: string) => updateFilterState({ stageIdFilter: val });
  const setProjectFilter = (val: string) => updateFilterState({ projectFilter: val });
  const setSearchTerm = (val: string) => updateFilterState({ searchTerm: val });

  const [knownProjects, setKnownProjects] = useState<Array<{ id: number; name: string }>>([]);
  const tableContainerRef = useRef<HTMLDivElement | null>(null);

  // Transition Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [activeAction, setActiveAction] = useState<string>('');
  const [selectedItem, setSelectedItem] = useState<UnifiedReviewQueueItem | null>(null);
  const [reasonText, setReasonText] = useState('');
  const [remarksText, setRemarksText] = useState('');
  const [ratingValue, setRatingValue] = useState<number>(5);
  const [clients, setClients] = useState<InlineClientItem[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<string>('');
  const [versionLabel, setVersionLabel] = useState('v001');
  const [deliveryReference, setDeliveryReference] = useState('');
  const [selectedTargetIds, setSelectedTargetIds] = useState<number[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Inline Client Management Modal
  const [clientModalOpen, setClientModalOpen] = useState(false);
  const [newClientName, setNewClientName] = useState('');
  const [newContactPerson, setNewContactPerson] = useState('');
  const [newClientEmail, setNewClientEmail] = useState('');
  const [newClientPhone, setNewClientPhone] = useState('');
  const [savingClient, setSavingClient] = useState(false);

  // KB History Dialog + Side Task Detail Drawer
  const [kbTaskId, setKbTaskId] = useState<number | null>(null);
  const [kbOpen, setKbOpen] = useState(false);
  const [detailItem, setDetailItem] = useState<UnifiedReviewQueueItem | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const loadQueue = useCallback(async () => {
    if (!hydrated) return;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await taskService.getUnifiedReviewQueue({
        stageFilter: workflowStatusFilter,
        stageId: stageIdFilter !== 'all' ? stageIdFilter : undefined,
        projectId: projectFilter !== 'all' ? projectFilter : undefined,
        search: debouncedSearchTerm.trim() || undefined,
      });
      const items = data.items || [];
      setQueue(items);
      setHasLoadedOnce(true);
      setRoleContext(data.roleContext);
      setDepartmentName(data.department || '');
      setIsStudioManagement(Boolean(data.isStudioManagement));

      setKnownProjects((prev) => {
        const map = new Map<number, string>(prev.map((p) => [p.id, p.name]));
        items.forEach((it) => {
          if (it.projectId && !map.has(it.projectId)) {
            map.set(it.projectId, it.projectName || `Project ${it.projectId}`);
          }
        });
        return Array.from(map.entries())
          .map(([id, name]) => ({ id, name }))
          .sort((a, b) => a.name.localeCompare(b.name));
      });
    } catch (err: any) {
      setLoadError(err?.response?.data?.message || err?.message || 'Failed to load review queue');
    } finally {
      setLoading(false);
    }
  }, [hydrated, workflowStatusFilter, stageIdFilter, projectFilter, debouncedSearchTerm]);

  useEffect(() => {
    if (!authLoading && hydrated) {
      loadQueue();
    }
  }, [authLoading, hydrated, loadQueue]);

  useScrollRestoration({
    pageKey: '/reviews',
    isReady: hydrated && hasLoadedOnce && !loading,
    tableRef: tableContainerRef,
  });

  useEffect(() => {
    if (roleContext?.isProduction) {
      taskService.getInlineClients().then(setClients);
    }
  }, [roleContext?.isProduction]);

  const kpiSummary = useMemo(() => {
    if (!hasLoadedOnce && loadError) {
      return null;
    }
    return {
      leadReview: queue.filter((q) => q.workflowStatus === 'LEAD_REVIEW').length,
      supReview: queue.filter((q) => q.workflowStatus === 'SUP_REVIEW').length,
      activeKb: queue.filter((q) => ['LEAD_KB', 'SUP_KB', 'CLIENT_KB'].includes(q.workflowStatus)).length,
      clientPending: queue.filter((q) => q.workflowStatus === 'CLIENT_REVIEW_PENDING').length,
    };
  }, [queue, hasLoadedOnce, loadError]);

  const displayedQueue = useMemo(() => {
    return queue.filter((item) => {
      if (primaryTab === 'MY_DEPT') {
        if (roleContext?.stageId) {
          if (Number(item.stageId) !== Number(roleContext.stageId)) return false;
        } else if (departmentName && !['Administration', 'Production', 'Quality Control'].includes(departmentName)) {
          if (String(item.stageName || '').toLowerCase() !== departmentName.toLowerCase()) return false;
        }
      } else if (primaryTab === 'NEEDS_REVIEW') {
        if (!['LEAD_REVIEW', 'SUP_REVIEW', 'CLIENT_REVIEW_PENDING'].includes(item.workflowStatus)) return false;
      } else if (primaryTab === 'REVISIONS') {
        if (!['LEAD_KB', 'SUP_KB', 'CLIENT_KB'].includes(item.workflowStatus)) return false;
      } else if (primaryTab === 'COMPLETED') {
        if (!['INTERNAL_APPROVE', 'FINAL_APPROVE'].includes(item.workflowStatus)) return false;
      }

      if (searchTerm.trim()) {
        const q = searchTerm.trim().toLowerCase();
        const hit =
          String(item.shotCode || '').toLowerCase().includes(q) ||
          String(item.taskCode || '').toLowerCase().includes(q) ||
          String(item.taskName || '').toLowerCase().includes(q) ||
          String(item.assignedArtistName || '').toLowerCase().includes(q) ||
          String(item.projectName || '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [queue, primaryTab, roleContext?.stageId, departmentName, searchTerm]);

  const openActionModal = (item: UnifiedReviewQueueItem, actionCode: string) => {
    setSelectedItem(item);
    setActiveAction(actionCode);
    setReasonText('');
    setRemarksText('');
    setRatingValue(5);
    setModalError(null);

    if (actionCode === 'SEND_TO_CLIENT') {
      const defClientId = item.latestClientId || clients[0]?.clientId || '';
      setSelectedClientId(defClientId ? String(defClientId) : '');
      setVersionLabel(item.latestVersionLabel ? item.latestVersionLabel : 'v001');
      setDeliveryReference('');
      if (clients.length === 0) {
        taskService.getInlineClients().then((list) => {
          setClients(list);
          if (!defClientId && list[0]?.clientId) {
            setSelectedClientId(String(list[0].clientId));
          }
        });
      }
    }

    if (actionCode === 'RECORD_CLIENT_KB') {
      const assignments = item.taskAssignments || [];
      if (assignments.length === 1) {
        setSelectedTargetIds([assignments[0].assignmentId]);
      } else if (item.assignmentId && assignments.length === 0) {
        setSelectedTargetIds([item.assignmentId]);
      } else {
        setSelectedTargetIds([]);
      }
    } else {
      setSelectedTargetIds([]);
    }

    setModalOpen(true);
  };

  const handleSubmitTransition = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem || !activeAction) return;
    const cfg = ACTION_CONFIG[activeAction];
    if (cfg?.needsReason && !reasonText.trim()) {
      setModalError('Reason is required.');
      return;
    }
    if (cfg?.needsClientDelivery && !selectedClientId) {
      setModalError('Select a Client (or create one in Manage Clients).');
      return;
    }
    if (
      cfg?.needsTargetArtists &&
      (selectedItem.taskAssignments?.length || 0) > 0 &&
      selectedTargetIds.length === 0
    ) {
      setModalError('Select at least one artist assignment to attribute this Client KB.');
      return;
    }

    setSubmitting(true);
    setModalError(null);
    const res = await taskService.transitionWorkflow({
      action: activeAction,
      assignmentId: selectedItem.assignmentId,
      taskId: selectedItem.taskId,
      targetAssignmentIds: selectedTargetIds.length > 0 ? selectedTargetIds : undefined,
      reason: reasonText.trim() || undefined,
      remarks: remarksText.trim() || undefined,
      rating: cfg?.needsRating ? ratingValue : undefined,
      clientId: selectedClientId ? Number(selectedClientId) : undefined,
      versionLabel: versionLabel.trim() || undefined,
      deliveryReference: deliveryReference.trim() || undefined,
    });
    setSubmitting(false);

    if (!res.success) {
      setModalError(res.message || 'Workflow action failed.');
      return;
    }

    setModalOpen(false);
    setFeedback({ type: 'success', message: res.message || 'Workflow updated.' });
    await loadQueue();
  };

  const handleCreateInlineClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newClientName.trim()) return;
    setSavingClient(true);
    const res = await taskService.createInlineClient({
      clientName: newClientName.trim(),
      contactPerson: newContactPerson.trim() || undefined,
      email: newClientEmail.trim() || undefined,
      phone: newClientPhone.trim() || undefined,
    });
    setSavingClient(false);
    if (res.success && res.item) {
      const updated = await taskService.getInlineClients();
      setClients(updated);
      setNewClientName('');
      setNewContactPerson('');
      setNewClientEmail('');
      setNewClientPhone('');
      setFeedback({ type: 'success', message: `Client "${res.item.clientName}" saved.` });
    } else {
      setFeedback({ type: 'error', message: res.message || 'Failed to add client' });
    }
  };

  const activeCfg = activeAction ? ACTION_CONFIG[activeAction] : null;

  return (
    <div className="flex h-screen bg-[#111216] text-zinc-100 overflow-hidden">
      <AppSidebar />
      <main data-app-scroll-container="main" className="flex-1 min-w-0 p-5 md:p-6 overflow-y-auto overflow-x-hidden">
        <div className="max-w-[1440px] mx-auto space-y-5">
          {/* Compact ShotGrid Header */}
          <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#242730]">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-2xl font-semibold tracking-tight text-white">Review Queue</h1>
                {roleContext?.roleName && (
                  <Badge variant="outline" className="border-[#2e323d] bg-[#16181d] text-zinc-300 text-[11px] font-normal">
                    {roleContext.roleName}
                    {departmentName ? ` • ${departmentName}` : ''}
                  </Badge>
                )}
              </div>
              <p className="text-xs text-zinc-400 mt-1">
                Manage internal reviews, revisions and client approvals.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {roleContext?.isProduction && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    taskService.getInlineClients().then(setClients);
                    setClientModalOpen(true);
                  }}
                  className="h-8 border-[#2e323d] bg-[#16181d] text-zinc-100 hover:bg-[#1f222a] gap-1.5 text-xs"
                  data-testid="manage-clients-btn"
                >
                  <Building2 className="w-3.5 h-3.5 text-blue-400" />
                  Manage Clients ({clients.length})
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={loadQueue}
                disabled={loading}
                className="h-8 border-[#2e323d] bg-[#16181d] text-zinc-100 hover:bg-[#1f222a] gap-1.5 text-xs"
                data-testid="refresh-queue-btn"
              >
                <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
                Refresh
              </Button>
            </div>
          </header>

          {feedback && (
            <div
              className={cn(
                'px-3.5 py-2.5 rounded-md border text-xs flex items-center justify-between',
                feedback.type === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : 'bg-red-500/10 border-red-500/30 text-red-300'
              )}
            >
              <span className="flex items-center gap-2">
                {feedback.type === 'success' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                )}
                {feedback.message}
              </span>
              <button
                type="button"
                className="underline opacity-80 hover:opacity-100"
                onClick={() => setFeedback(null)}
              >
                Dismiss
              </button>
            </div>
          )}

          {loadError && (
            <div className="px-3.5 py-2.5 rounded-md bg-red-500/10 border border-red-500/30 text-red-300 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {loadError}
            </div>
          )}

          {/* 4 Compact Summary KPI Cards */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-[#16181d] border border-[#262932] border-l-2 border-l-amber-500 rounded-md px-4 py-3">
              <div className="text-[11px] font-medium text-zinc-400">Needs Lead Review</div>
              <div className="text-2xl font-semibold font-mono text-white mt-1">
                {kpiSummary ? kpiSummary.leadReview : 'N/A'}
              </div>
            </div>
            <div className="bg-[#16181d] border border-[#262932] border-l-2 border-l-amber-400 rounded-md px-4 py-3">
              <div className="text-[11px] font-medium text-zinc-400">Needs Supervisor/QC Review</div>
              <div className="text-2xl font-semibold font-mono text-white mt-1">
                {kpiSummary ? kpiSummary.supReview : 'N/A'}
              </div>
            </div>
            <div className="bg-[#16181d] border border-[#262932] border-l-2 border-l-orange-500 rounded-md px-4 py-3">
              <div className="text-[11px] font-medium text-zinc-400">Active KB Rounds</div>
              <div className="text-2xl font-semibold font-mono text-white mt-1">
                {kpiSummary ? kpiSummary.activeKb : 'N/A'}
              </div>
            </div>
            <div className="bg-[#16181d] border border-[#262932] border-l-2 border-l-blue-500 rounded-md px-4 py-3">
              <div className="text-[11px] font-medium text-zinc-400">Client Review Pending</div>
              <div className="text-2xl font-semibold font-mono text-white mt-1">
                {kpiSummary ? kpiSummary.clientPending : 'N/A'}
              </div>
            </div>
          </section>

          {/* Primary 5 Filters + Single Horizontal Filter Bar */}
          <section className="bg-[#16181d] border border-[#262932] rounded-md p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#242730]">
              <div className="flex flex-wrap items-center gap-1" data-testid="primary-queue-tabs">
                {PRIMARY_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setPrimaryTab(tab.id);
                      if (workflowStatusFilter !== 'all') setWorkflowStatusFilter('all');
                    }}
                    data-testid={`primary-tab-${tab.id}`}
                    className={cn(
                      'px-3 py-1.5 rounded text-xs font-medium transition-colors',
                      primaryTab === tab.id && workflowStatusFilter === 'all'
                        ? 'bg-[#2a2e39] text-white border border-[#3c4252]'
                        : 'text-zinc-400 hover:text-zinc-100 hover:bg-[#1c1f26] border border-transparent'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <span className="text-[11px] text-zinc-400 font-mono">
                {displayedQueue.length} of {queue.length} tasks
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {(isStudioManagement || roleContext?.isSupervisorQc) && (
                <select
                  aria-label="Filter by Department"
                  data-testid="filter-department"
                  value={stageIdFilter}
                  onChange={(e) => setStageIdFilter(e.target.value)}
                  className="h-8 bg-[#111216] border border-[#2e323d] rounded px-2.5 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                >
                  <option value="all">All Departments</option>
                  <option value="1">Roto</option>
                  <option value="2">Paint</option>
                  <option value="3">Comp</option>
                  <option value="4">CG</option>
                </select>
              )}

              <select
                aria-label="Filter by Project"
                data-testid="filter-project"
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                className="h-8 bg-[#111216] border border-[#2e323d] rounded px-2.5 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500 max-w-[200px]"
              >
                <option value="all">All Projects</option>
                {knownProjects.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by Workflow Status"
                data-testid="filter-workflow-status"
                value={workflowStatusFilter}
                onChange={(e) => {
                  setWorkflowStatusFilter(e.target.value);
                  if (e.target.value !== 'all') setPrimaryTab('ALL');
                }}
                className="h-8 bg-[#111216] border border-[#2e323d] rounded px-2.5 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
              >
                {WORKFLOW_STAGE_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.value === 'all' ? 'Workflow Status: All' : opt.label}
                  </option>
                ))}
              </select>

              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-2.5" />
                <Input
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search shot, task code, artist..."
                  data-testid="filter-search"
                  className="pl-8 h-8 bg-[#111216] border-[#2e323d] text-xs text-zinc-100 placeholder:text-zinc-500"
                />
              </div>

              {(primaryTab !== 'ALL' || workflowStatusFilter !== 'all' || stageIdFilter !== 'all' || projectFilter !== 'all' || searchTerm) && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => resetFilterState()}
                  data-testid="reviews-clear-filters"
                  className="h-8 border-[#2e323d] bg-[#111216] text-zinc-300 hover:bg-[#1f222a] text-xs"
                >
                  Clear Filters
                </Button>
              )}
            </div>
          </section>

          {/* Compact ShotGrid Production Table */}
          <section className="bg-[#16181d] border border-[#262932] rounded-md overflow-hidden">
            {loading && !hasLoadedOnce ? (
              <div className="flex items-center justify-center py-16 text-zinc-400 text-xs">
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
                Loading workflow queue...
              </div>
            ) : displayedQueue.length > 0 ? (
              <Table
                containerRef={tableContainerRef}
                dataTableScrollId="reviews-queue-table"
                containerClassName="max-h-[65vh]"
              >
                <TableHeader sticky className="bg-[#1b1e25] border-b border-[#262932]">
                  <TableRow className="border-[#262932] hover:bg-transparent h-9 text-[10px] uppercase tracking-wider font-semibold text-zinc-400">
                    <TableHead className="pl-3 pr-2 whitespace-nowrap sticky left-0 z-30 bg-[#1b1e25] min-w-[185px] border-r border-[#262932] shadow-[4px_0_8px_rgba(0,0,0,0.35)]">Shot / Task</TableHead>
                    <TableHead className="px-2 whitespace-nowrap">Department</TableHead>
                    <TableHead className="px-2 whitespace-nowrap">Artist</TableHead>
                    <TableHead className="px-2 whitespace-nowrap">Workflow Status</TableHead>
                    <TableHead className="px-2 whitespace-nowrap">Bid / Utilized</TableHead>
                    <TableHead className="px-2 whitespace-nowrap text-center">Int. KB</TableHead>
                    <TableHead className="px-2 whitespace-nowrap text-center">Client KB</TableHead>
                    <TableHead className="px-2 whitespace-nowrap">Latest Activity</TableHead>
                    <TableHead className="pl-2 pr-3 text-right whitespace-nowrap sticky right-0 z-30 bg-[#1b1e25] border-l border-[#262932] shadow-[-4px_0_8px_rgba(0,0,0,0.35)]">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="divide-y divide-[#22252e]">
                    {displayedQueue.map((item) => {
                      const wfMeta = getWorkflowStateMeta(item.workflowStatus);
                      const primaryActionCode = getPrimaryActionForRow(item);
                      const primaryCfg = primaryActionCode ? ACTION_CONFIG[primaryActionCode] : null;
                      const secondaryActions = (item.availableActions || []).filter(
                        (a) => a !== primaryActionCode && Boolean(ACTION_CONFIG[a])
                      );
                      const isTerminalReadOnly = ['FINAL_APPROVE', 'OMIT'].includes(
                        String(item.workflowStatus || '').toUpperCase()
                      );

                      return (
                        <TableRow
                          key={`rq-${item.taskId}-${item.assignmentId || 'task'}`}
                          className="group border-[#22252e] hover:bg-[#1c1f27] transition-colors"
                          data-testid={`review-row-${item.taskId}-${item.assignmentId || 0}`}
                        >
                          {/* 1. Shot / Task (Task Name prominent, code secondary; clicks open detail drawer) */}
                          <TableCell className="pl-3 pr-2 py-2.5 align-middle min-w-[185px] max-w-[205px] sticky left-0 z-10 bg-[#16181d] group-hover:bg-[#1c1f27] border-r border-[#22252e] shadow-[4px_0_8px_rgba(0,0,0,0.35)]">
                            <button
                              type="button"
                              onClick={() => {
                                setDetailItem(item);
                                setDetailOpen(true);
                              }}
                              data-testid={`open-task-detail-${item.taskId}`}
                              className="text-left group/btn block w-full"
                            >
                              <div className="text-[13px] font-medium text-white group-hover/btn:text-blue-400 transition-colors truncate">
                                {item.taskName || item.shotCode}
                              </div>
                              <div className="text-[11px] text-zinc-400 font-mono truncate">
                                {item.shotCode} • {item.taskCode}
                              </div>
                              <div className="text-[10px] text-zinc-500 truncate">
                                {item.projectName}
                                {item.reel ? ` • ${item.reel}` : ''}
                              </div>
                            </button>
                          </TableCell>

                          {/* 2. Department */}
                          <TableCell className="px-2 py-2.5 align-middle whitespace-nowrap">
                            <span className="inline-flex px-2 py-0.5 rounded bg-[#111216] border border-[#2c303a] text-[11px] font-medium text-zinc-300">
                              {item.stageName}
                            </span>
                          </TableCell>

                          {/* 3. Artist */}
                          <TableCell className="px-2 py-2.5 align-middle text-xs max-w-[130px]">
                            <div className="font-medium text-zinc-100 truncate" title={item.assignedArtistName || 'Unassigned'}>
                              {item.assignedArtistName || 'Unassigned'}
                            </div>
                            {item.leadNames && (
                              <div className="text-[10px] text-zinc-500 truncate" title={`Lead: ${item.leadNames}`}>
                                Lead: {item.leadNames}
                              </div>
                            )}
                            {item.latestClientName && (
                              <div className="text-[10px] text-blue-400 truncate">
                                {item.latestClientName} {item.latestVersionLabel ? `(${item.latestVersionLabel})` : ''}
                              </div>
                            )}
                          </TableCell>

                          {/* 4. Workflow Status */}
                          <TableCell className="px-2 py-2.5 align-middle whitespace-nowrap">
                            <Badge variant="outline" className={cn('text-[11px] font-medium', getShotGridBadgeClass(item.workflowStatus))}>
                              {wfMeta.label}
                            </Badge>
                            {item.holdReason && (
                              <div className="text-[10px] text-red-300 mt-1 max-w-[125px] truncate" title={item.holdReason}>
                                {item.holdReason}
                              </div>
                            )}
                            {item.omitReason && (
                              <div className="text-[10px] text-zinc-400 mt-1 max-w-[125px] truncate" title={item.omitReason}>
                                {item.omitReason}
                              </div>
                            )}
                          </TableCell>

                          {/* 5. Bid / Utilized */}
                          <TableCell className="px-2 py-2.5 align-middle font-mono text-[11px] whitespace-nowrap">
                            <div className="text-zinc-200">
                              {Number(item.targetBid || 0).toFixed(2)} Bid
                              {canViewEstimatedBid && item.estimatedBid != null && (
                                <span className="text-zinc-500 text-[10px] ml-1">/ {item.estimatedBid.toFixed(2)}</span>
                              )}
                            </div>
                            <div className="text-[10px] text-zinc-400">
                              {Number(item.actualWorkedHours || 0).toFixed(1)}h ({Number(item.actualWorkedBid || 0).toFixed(2)} Bid)
                            </div>
                          </TableCell>

                          {/* 6. Internal KB */}
                          <TableCell className="px-2 py-2.5 align-middle text-center">
                            <button
                              type="button"
                              onClick={() => {
                                setKbTaskId(item.taskId);
                                setKbOpen(true);
                              }}
                              data-testid={`review-internal-kb-${item.taskId}`}
                              title={`Lead: ${item.leadKbCount} | Sup: ${item.supKbCount} | Legacy: ${item.legacyInternalKbCount}`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#111216] border border-[#2c303a] hover:border-zinc-500 font-mono text-xs text-orange-300"
                            >
                              <span>{item.internalKbCount}</span>
                              {item.internalKbCount > 0 && (
                                <span className="text-[10px] text-zinc-500">
                                  L{item.leadKbCount}/S{item.supKbCount}
                                </span>
                              )}
                            </button>
                          </TableCell>

                          {/* 7. Client KB */}
                          <TableCell className="px-2 py-2.5 align-middle text-center">
                            <button
                              type="button"
                              onClick={() => {
                                setKbTaskId(item.taskId);
                                setKbOpen(true);
                              }}
                              data-testid={`review-client-kb-${item.taskId}`}
                              title="Click for Client KB history"
                              className="inline-flex items-center justify-center min-w-[2rem] px-2 py-0.5 rounded bg-[#111216] border border-[#2c303a] hover:border-zinc-500 font-mono text-xs text-blue-300"
                            >
                              {item.clientKbCount}
                            </button>
                          </TableCell>

                          {/* 8. Latest Activity */}
                          <TableCell className="px-2 py-2.5 align-middle text-xs max-w-[140px]">
                            <div
                              className="text-zinc-300 truncate"
                              title={item.submissionRemarks || 'No notes'}
                            >
                              {item.submissionRemarks || '-'}
                            </div>
                            <div className="text-[10px] text-zinc-500 font-mono mt-0.5 truncate">
                              {item.submissionDate ? formatDateTimeLocal(item.submissionDate) : '-'}
                            </div>
                          </TableCell>

                          {/* 9. Actions: strictly ONE Primary Action button + ONE More Actions dropdown */}
                          <TableCell className="pl-2 pr-3 py-2.5 align-middle text-right whitespace-nowrap sticky right-0 z-10 bg-[#16181d] group-hover:bg-[#1c1f27] border-l border-[#22252e] shadow-[-4px_0_8px_rgba(0,0,0,0.35)]">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {primaryActionCode && primaryCfg ? (
                                <Button
                                  size="sm"
                                  onClick={() => openActionModal(item, primaryActionCode)}
                                  data-testid={`primary-action-${primaryActionCode}-${item.taskId}-${item.assignmentId || 0}`}
                                  className={cn('h-7 px-2.5 text-xs font-medium rounded', primaryCfg.primaryClass)}
                                >
                                  {primaryCfg.label}
                                </Button>
                              ) : isTerminalReadOnly ? (
                                <span className="text-[11px] text-zinc-400 font-medium px-1.5">
                                  {wfMeta.label}
                                </span>
                              ) : (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setDetailItem(item);
                                    setDetailOpen(true);
                                  }}
                                  className="h-7 px-2.5 text-xs border-[#2e323d] bg-[#111216] text-zinc-200 hover:bg-[#1f222a]"
                                >
                                  Details
                                </Button>
                              )}

                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    data-testid={`more-actions-${item.taskId}-${item.assignmentId || 0}`}
                                    aria-label={`More actions for ${item.taskCode}`}
                                    className="h-7 px-2 border-[#2e323d] bg-[#111216] text-zinc-300 hover:bg-[#1f222a] hover:text-white gap-1 text-xs"
                                  >
                                    <MoreHorizontal className="w-3.5 h-3.5" />
                                    <ChevronDown className="w-3 h-3 text-zinc-500" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-56 bg-[#16181d] border-[#2e323d] text-zinc-100 text-xs">
                                  {secondaryActions.map((act) => {
                                    const cfg = ACTION_CONFIG[act];
                                    if (!cfg) return null;
                                    const isDanger = act === 'OMIT';
                                    return (
                                      <DropdownMenuItem
                                        key={act}
                                        onClick={() => openActionModal(item, act)}
                                        data-testid={`menu-action-${act}-${item.taskId}-${item.assignmentId || 0}`}
                                        className={cn(
                                          'cursor-pointer focus:bg-[#222631]',
                                          isDanger ? 'text-red-400 focus:text-red-300' : 'text-zinc-200'
                                        )}
                                      >
                                        {cfg.menuLabel || cfg.label}
                                      </DropdownMenuItem>
                                    );
                                  })}
                                  {secondaryActions.length > 0 && (
                                    <DropdownMenuSeparator className="bg-[#262932]" />
                                  )}
                                  <DropdownMenuItem
                                    onClick={() => {
                                      setDetailItem(item);
                                      setDetailOpen(true);
                                    }}
                                    className="cursor-pointer focus:bg-[#222631] gap-2"
                                  >
                                    <FileText className="w-3.5 h-3.5 text-zinc-400" />
                                    View Details
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onClick={() => {
                                      setKbTaskId(item.taskId);
                                      setKbOpen(true);
                                    }}
                                    className="cursor-pointer focus:bg-[#222631] gap-2"
                                  >
                                    <History className="w-3.5 h-3.5 text-zinc-400" />
                                    View History
                                  </DropdownMenuItem>
                                  <DropdownMenuItem asChild className="cursor-pointer focus:bg-[#222631]">
                                    <Link href={taskDetailHref(item.taskId, 'reviews')} className="flex items-center gap-2">
                                      <ExternalLink className="w-3.5 h-3.5 text-zinc-400" />
                                      Open Task Workbench
                                    </Link>
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
            ) : (
              <div className="py-16 text-center text-zinc-400 text-xs">
                <p className="text-sm font-medium text-zinc-200">No matching tasks in Review Queue</p>
                <p className="mt-1">Adjust the primary filter tab, status dropdown, or search term.</p>
              </div>
            )}
          </section>
        </div>
      </main>

      {/* Workflow Transition Dialog (Preserves all existing endpoints, validation & payloads) */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="bg-[#16181d] border-[#2e323d] text-zinc-100 sm:max-w-[540px] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold text-white">
              {activeCfg?.title || activeAction}
            </DialogTitle>
            <DialogDescription className="text-zinc-400 text-xs">
              {selectedItem?.shotCode} • {selectedItem?.taskCode} • {selectedItem?.assignedArtistName || 'Task'}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmitTransition} className="space-y-4 py-1">
            {activeCfg?.description && (
              <p className="text-xs text-zinc-300 bg-[#111216] border border-[#262932] rounded-md p-3">
                {activeCfg.description}
              </p>
            )}

            {modalError && (
              <div className="p-3 rounded-md bg-red-500/10 border border-red-500/30 text-red-300 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{modalError}</span>
              </div>
            )}

            {activeCfg?.needsRating && (
              <div className="space-y-1.5">
                <Label className="text-xs uppercase text-zinc-400">Quality Rating</Label>
                <div className="flex gap-1.5">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setRatingValue(star)}
                      className="p-1.5 rounded bg-[#111216] border border-[#2e323d]"
                    >
                      <Star
                        className={cn(
                          'w-4 h-4',
                          star <= ratingValue ? 'text-amber-400 fill-amber-400' : 'text-zinc-600'
                        )}
                      />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {activeCfg?.needsClientDelivery && (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label className="text-xs uppercase text-zinc-400">Client *</Label>
                  <select
                    aria-label="Client"
                    value={selectedClientId}
                    onChange={(e) => setSelectedClientId(e.target.value)}
                    className="w-full bg-[#111216] border border-[#2e323d] rounded-md px-3 py-2 text-sm text-zinc-100"
                    required
                  >
                    <option value="">-- Select Client --</option>
                    {clients.map((c) => (
                      <option key={c.clientId} value={String(c.clientId)}>
                        {c.clientName}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs uppercase text-zinc-400">Version</Label>
                    <Input
                      value={versionLabel}
                      onChange={(e) => setVersionLabel(e.target.value)}
                      placeholder="v001"
                      className="bg-[#111216] border-[#2e323d] text-zinc-100 text-sm"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs uppercase text-zinc-400">Delivery Link / Path</Label>
                    <Input
                      value={deliveryReference}
                      onChange={(e) => setDeliveryReference(e.target.value)}
                      placeholder="https://... or path"
                      className="bg-[#111216] border-[#2e323d] text-zinc-100 text-sm"
                    />
                  </div>
                </div>
              </div>
            )}

            {activeCfg?.needsTargetArtists && (selectedItem?.taskAssignments?.length || 0) > 0 && (
              <div className="space-y-2">
                <Label className="text-xs uppercase text-zinc-400">
                  Select Artist Assignment(s) to Attribute Client KB *
                </Label>
                <div className="space-y-1.5 bg-[#111216] border border-[#2e323d] rounded-md p-3 max-h-40 overflow-y-auto">
                  {selectedItem?.taskAssignments.map((a) => {
                    const checked = selectedTargetIds.includes(a.assignmentId);
                    return (
                      <label
                        key={a.assignmentId}
                        className="flex items-center justify-between text-xs cursor-pointer py-1"
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedTargetIds((prev) => [...prev, a.assignmentId]);
                              } else {
                                setSelectedTargetIds((prev) =>
                                  prev.filter((id) => id !== a.assignmentId)
                                );
                              }
                            }}
                          />
                          <span className="text-zinc-100 font-medium">{a.artistName}</span>
                        </span>
                        <span className="text-zinc-400 font-mono">
                          {getWorkflowStateMeta(a.workflowStatus).shortLabel}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {activeCfg?.needsReason && (
              <div className="space-y-1.5">
                <Label className="text-xs uppercase text-zinc-400">Mandatory Reason *</Label>
                <Input
                  value={reasonText}
                  onChange={(e) => setReasonText(e.target.value)}
                  placeholder="Enter clear reason..."
                  className="bg-[#111216] border-[#2e323d] text-zinc-100 text-sm"
                  data-testid="transition-reason-input"
                  required
                />
              </div>
            )}

            {(activeCfg?.needsRemarks || activeAction === 'RECORD_CLIENT_KB') && (
              <div className="space-y-1.5">
                <Label className="text-xs uppercase text-zinc-400">Notes / Reviewer Remarks</Label>
                <Textarea
                  value={remarksText}
                  onChange={(e) => setRemarksText(e.target.value)}
                  placeholder="Enter detailed notes or feedback..."
                  rows={3}
                  className="bg-[#111216] border-[#2e323d] text-zinc-100 text-sm"
                  data-testid="transition-remarks-input"
                />
              </div>
            )}

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setModalOpen(false)}
                className="border-[#2e323d] bg-[#111216] text-zinc-200"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={submitting}
                data-testid="confirm-transition-btn"
                className={cn(activeCfg?.primaryClass || 'bg-emerald-600 text-white')}
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Processing...
                  </>
                ) : (
                  activeCfg?.label || 'Confirm'
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Inline Manage Clients Modal */}
      <Dialog open={clientModalOpen} onOpenChange={setClientModalOpen}>
        <DialogContent className="bg-[#16181d] border-[#2e323d] text-zinc-100 sm:max-w-[520px] max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Building2 className="w-4 h-4 text-blue-400" />
              Manage Clients
            </DialogTitle>
            <DialogDescription className="text-zinc-400 text-xs">
              Quick client directory integrated into the Review Queue.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateInlineClient} className="space-y-3 p-3 rounded-md bg-[#111216] border border-[#262932]">
            <div className="text-[11px] font-semibold uppercase text-zinc-400">Add Client</div>
            <div className="grid grid-cols-2 gap-2.5">
              <Input
                value={newClientName}
                onChange={(e) => setNewClientName(e.target.value)}
                placeholder="Client Name *"
                className="bg-[#16181d] border-[#2e323d] text-xs text-zinc-100"
                required
              />
              <Input
                value={newContactPerson}
                onChange={(e) => setNewContactPerson(e.target.value)}
                placeholder="Contact Person"
                className="bg-[#16181d] border-[#2e323d] text-xs text-zinc-100"
              />
              <Input
                value={newClientEmail}
                onChange={(e) => setNewClientEmail(e.target.value)}
                placeholder="Email"
                className="bg-[#16181d] border-[#2e323d] text-xs text-zinc-100"
              />
              <Input
                value={newClientPhone}
                onChange={(e) => setNewClientPhone(e.target.value)}
                placeholder="Phone"
                className="bg-[#16181d] border-[#2e323d] text-xs text-zinc-100"
              />
            </div>
            <Button
              type="submit"
              size="sm"
              disabled={savingClient || !newClientName.trim()}
              className="bg-blue-600 hover:bg-blue-700 text-white text-xs gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> {savingClient ? 'Saving...' : 'Save Client'}
            </Button>
          </form>

          <div className="space-y-2 max-h-60 overflow-y-auto">
            {clients.map((c) => (
              <div
                key={c.clientId}
                className="p-2.5 rounded bg-[#111216] border border-[#262932] flex items-center justify-between text-xs"
              >
                <div>
                  <div className="font-medium text-zinc-100">{c.clientName}</div>
                  <div className="text-zinc-400 text-[11px]">
                    {c.contactPerson || '-'} {c.email ? `• ${c.email}` : ''}
                  </div>
                </div>
                {c.clientCode && (
                  <Badge variant="outline" className="text-[10px] border-[#2e323d] text-zinc-300">
                    {c.clientCode}
                  </Badge>
                )}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <TaskKbHistoryDialog taskId={kbTaskId} open={kbOpen} onOpenChange={setKbOpen} />

      <ReviewTaskDetailDrawer
        item={detailItem}
        open={detailOpen}
        onOpenChange={setDetailOpen}
        canViewEstimatedBid={canViewEstimatedBid}
        getBadgeClass={getShotGridBadgeClass}
        getStatusLabel={(wf) => getWorkflowStateMeta(wf).label}
      />
    </div>
  );
}
