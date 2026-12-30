"use client";

import React, { useCallback, useEffect, useState } from 'react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useAuth } from '@/context/AuthContext';
import { useLuminaStore } from '@/lib/store';
import {
  ClipboardCheck,
  CheckCircle2,
  AlertTriangle,
  History,
  ShieldAlert,
  Loader2,
  Search,
  RefreshCw
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription
} from '@/components/ui/dialog';
import {
  clientWorkflowService,
  ClientItem,
  ClientProjectLink,
  ClientDeliveryItem,
  ManualClientReviewStatus
} from '@/services/clientWorkflowService';
import {
  SubmissionHistoryDialog,
  ClientStatusBadge,
  formatClientDate,
  formatClientStatusLabel
} from '@/components/client-workflow/SubmissionHistoryDialog';

const MANUAL_STATUS_OPTIONS: { value: ManualClientReviewStatus; label: string }[] = [
  { value: 'CLIENT_REVISION', label: 'Client Revision' },
  { value: 'ARTIST_RESUBMITTED', label: 'Artist Resubmitted' },
  { value: 'LEAD_ACCEPTED', label: 'Lead Accepted' },
  { value: 'APPROVED', label: 'Client Approved' }
];

function suggestNextManualStatus(currentStatus?: string): ManualClientReviewStatus {
  switch (currentStatus) {
    case 'CLIENT_REVISION':
      return 'ARTIST_RESUBMITTED';
    case 'ARTIST_RESUBMITTED':
      return 'LEAD_ACCEPTED';
    case 'LEAD_ACCEPTED':
      return 'APPROVED';
    case 'APPROVED':
      return 'CLIENT_REVISION';
    default:
      return 'CLIENT_REVISION';
  }
}

export default function ClientReviewsPage() {
  const { role: authRole } = useAuth();
  const { currentUser } = useLuminaStore();
  const effectiveRole = (currentUser as any)?.roleName || (currentUser as any)?.role || authRole || '';
  const isSuperAdmin = effectiveRole === 'Super Admin';

  const [clients, setClients] = useState<ClientItem[]>([]);
  const [projects, setProjects] = useState<ClientProjectLink[]>([]);
  const [submissions, setSubmissions] = useState<ClientDeliveryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Simple filters
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [clientId, setClientId] = useState<string>('all');
  const [projectId, setProjectId] = useState<string>('all');
  const [search, setSearch] = useState<string>('');

  // Decision modal
  const [decisionOpen, setDecisionOpen] = useState(false);
  const [targetSub, setTargetSub] = useState<ClientDeliveryItem | null>(null);
  const [decisionType, setDecisionType] = useState<'APPROVED' | 'CLIENT_REVISION'>('APPROVED');
  const [feedback, setFeedback] = useState('');
  const [deciding, setDeciding] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);

  // Manual Status Update modal
  const [statusModalOpen, setStatusModalOpen] = useState(false);
  const [statusTarget, setStatusTarget] = useState<ClientDeliveryItem | null>(null);
  const [newStatus, setNewStatus] = useState<ManualClientReviewStatus>('CLIENT_REVISION');
  const [statusRemarks, setStatusRemarks] = useState('');
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  // History modal
  const [historySubId, setHistorySubId] = useState<number | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  const loadLookups = useCallback(async () => {
    if (!isSuperAdmin) return;
    try {
      const res = await clientWorkflowService.listClients({});
      setClients(res.clients || []);
      setProjects(res.projects || []);
    } catch {
      // handled in UI
    }
  }, [isSuperAdmin]);

  const loadReviews = useCallback(async () => {
    if (!isSuperAdmin) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const res = await clientWorkflowService.listReviews({
        status: statusFilter,
        clientId,
        projectId,
        q: search.trim() || undefined
      });
      setSubmissions(res.submissions || []);
    } catch (err: any) {
      setError(err?.response?.data?.message || err?.message || 'Failed to load client reviews.');
    } finally {
      setLoading(false);
    }
  }, [isSuperAdmin, statusFilter, clientId, projectId, search]);

  useEffect(() => {
    loadLookups();
  }, [loadLookups]);

  useEffect(() => {
    loadReviews();
  }, [loadReviews]);

  const openDecisionModal = (sub: ClientDeliveryItem, type: 'APPROVED' | 'CLIENT_REVISION') => {
    setTargetSub(sub);
    setDecisionType(type);
    setFeedback('');
    setDecisionError(null);
    setDecisionOpen(true);
  };

  const openUpdateStatusModal = (sub: ClientDeliveryItem) => {
    setStatusTarget(sub);
    setNewStatus(suggestNextManualStatus(sub.clientStatus));
    setStatusRemarks('');
    setStatusError(null);
    setStatusModalOpen(true);
  };

  const handleConfirmUpdateStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!statusTarget) return;
    if (newStatus === statusTarget.clientStatus) {
      setStatusError(`Status is already ${formatClientStatusLabel(statusTarget.clientStatus)}. Select a new status.`);
      return;
    }
    if (newStatus === 'CLIENT_REVISION' && !statusRemarks.trim()) {
      setStatusError('Remarks are required when selecting Client Revision.');
      return;
    }
    try {
      setUpdatingStatus(true);
      setStatusError(null);
      await clientWorkflowService.updateStatus(statusTarget.submissionId, {
        status: newStatus,
        remarks: statusRemarks.trim() || undefined
      });
      setStatusModalOpen(false);
      setBanner(
        `Updated ${statusTarget.shotCode} (${statusTarget.versionLabel}) from ${formatClientStatusLabel(statusTarget.clientStatus)} to ${formatClientStatusLabel(newStatus)}.`
      );
      await loadReviews();
    } catch (err: any) {
      setStatusError(err?.response?.data?.message || err?.message || 'Failed to update status.');
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleConfirmDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetSub) return;
    if (decisionType === 'CLIENT_REVISION' && !feedback.trim()) {
      setDecisionError('Please enter feedback explaining the client revision.');
      return;
    }
    try {
      setDeciding(true);
      setDecisionError(null);
      await clientWorkflowService.recordDecision(targetSub.submissionId, {
        decision: decisionType,
        feedback: feedback.trim() || undefined
      });
      setDecisionOpen(false);
      setBanner(
        decisionType === 'APPROVED'
          ? `Marked ${targetSub.shotCode} (${targetSub.versionLabel}) as Approved.`
          : `Revision requested for ${targetSub.shotCode} (${targetSub.versionLabel}); studio task reopened.`
      );
      await loadReviews();
    } catch (err: any) {
      setDecisionError(err?.response?.data?.message || err?.message || 'Failed to record decision.');
    } finally {
      setDeciding(false);
    }
  };

  if (!isSuperAdmin) {
    return (
      <DashboardLayout>
        <div className="p-8 flex flex-col items-center justify-center min-h-[60vh] text-center">
          <ShieldAlert className="w-12 h-12 text-crimson mb-3" />
          <h2 className="text-xl font-bold text-white">Super Admin Access Required</h2>
          <p className="text-xs text-muted-foreground mt-1 max-w-md">
            Client Reviews is restricted strictly to Super Admin users.
          </p>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="p-6 lg:p-8 space-y-5 pb-20 max-w-7xl">
        {/* Header & Simple Filter Row */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <ClipboardCheck className="text-crimson w-4 h-4" />
              <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest">
                CLIENT WORKFLOW
              </span>
            </div>
            <h1 className="text-2xl font-headline text-white">Client Reviews</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              Update client workflow status, mark approvals, or request revisions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter status"
              className="bg-sidebar border border-sidebar-border rounded-lg px-2.5 py-1.5 text-white font-semibold"
            >
              <option value="ALL">All Statuses</option>
              <option value="PENDING_ALL">Pending Client Approval</option>
              <option value="SENT">Sent</option>
              <option value="CLIENT_REVISION">Client Revision</option>
              <option value="ARTIST_RESUBMITTED">Artist Resubmitted</option>
              <option value="LEAD_ACCEPTED">Lead Accepted</option>
              <option value="APPROVED">Client Approved</option>
            </select>

            <select
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              aria-label="Filter client"
              className="bg-sidebar border border-sidebar-border rounded-lg px-2.5 py-1.5 text-white"
            >
              <option value="all">All Clients</option>
              {clients.map((c) => (
                <option key={c.clientId} value={String(c.clientId)}>{c.clientName}</option>
              ))}
            </select>

            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              aria-label="Filter project"
              className="bg-sidebar border border-sidebar-border rounded-lg px-2.5 py-1.5 text-white"
            >
              <option value="all">All Projects</option>
              {projects.map((p) => (
                <option key={p.projectId} value={String(p.projectId)}>{p.projectCode}</option>
              ))}
            </select>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search shot..."
                className="bg-sidebar border border-sidebar-border rounded-lg pl-8 pr-3 py-1.5 text-white w-40"
              />
            </div>
          </div>
        </div>

        {banner && (
          <div className="p-3 rounded-xl bg-emerald-950/30 border border-emerald-700/50 text-xs text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{banner}</span>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-xl bg-red-950/30 border border-red-800/50 text-xs text-red-200">
            {error}
          </div>
        )}

        {/* Simple Table: Shot | Project | Client | Version | Submitted Date | Status | Action */}
        <Card className="bg-card border border-sidebar-border/50 shadow-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-sidebar-accent/50 text-[10px] uppercase font-bold text-muted-foreground border-b border-sidebar-border font-sans">
                <tr>
                  <th className="px-4 py-3">Shot</th>
                  <th className="px-3 py-3">Project</th>
                  <th className="px-3 py-3">Client</th>
                  <th className="px-3 py-3">Version</th>
                  <th className="px-3 py-3">Submitted Date</th>
                  <th className="px-3 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-sidebar-border/60">
                {loading && submissions.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-10 text-center text-muted-foreground font-sans">
                      <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-crimson" />
                      Loading client reviews...
                    </td>
                  </tr>
                ) : submissions.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-10 text-center text-muted-foreground font-sans">
                      No submissions awaiting client review.
                    </td>
                  </tr>
                ) : (
                  submissions.map((sub) => {
                    const isDecidable = sub.clientStatus === 'SENT' || sub.clientStatus === 'REVIEW_PENDING';
                    return (
                      <tr key={sub.submissionId} className="hover:bg-sidebar-accent/25">
                        <td className="px-4 py-3 font-bold text-white">{sub.shotCode}</td>
                        <td className="px-3 py-3 font-sans text-white/90">{sub.projectCode} ({sub.stageName})</td>
                        <td className="px-3 py-3 font-sans text-white/90">{sub.clientName}</td>
                        <td className="px-3 py-3">
                          <button
                            type="button"
                            onClick={() => {
                              setHistorySubId(sub.submissionId);
                              setHistoryOpen(true);
                            }}
                            className="font-bold text-sky-300 hover:underline inline-flex items-center gap-1"
                            title="View version & audit history"
                          >
                            {sub.versionLabel}
                            <History className="w-3 h-3 opacity-70" />
                          </button>
                        </td>
                        <td className="px-3 py-3 font-sans text-[11px] text-muted-foreground">{formatClientDate(sub.sentDate)}</td>
                        <td className="px-3 py-3 font-sans"><ClientStatusBadge status={sub.clientStatus} /></td>
                        <td className="px-4 py-3 text-right font-sans space-x-1.5 whitespace-nowrap">
                          {isDecidable && (
                            <>
                              <Button
                                size="sm"
                                onClick={() => openDecisionModal(sub, 'APPROVED')}
                                className="h-7 px-2.5 text-[11px] bg-emerald-600 hover:bg-emerald-500 text-white"
                              >
                                <CheckCircle2 className="w-3 h-3 mr-1" /> Mark Approved
                              </Button>
                              <Button
                                size="sm"
                                onClick={() => openDecisionModal(sub, 'CLIENT_REVISION')}
                                className="h-7 px-2.5 text-[11px] bg-crimson hover:bg-crimson/90 text-white"
                              >
                                <AlertTriangle className="w-3 h-3 mr-1" /> Request Revision
                              </Button>
                            </>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => openUpdateStatusModal(sub)}
                            className="h-7 px-2.5 text-[11px] border-sidebar-border bg-sidebar hover:bg-sidebar-accent text-white"
                          >
                            <RefreshCw className="w-3 h-3 mr-1" /> Update Status
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setHistorySubId(sub.submissionId);
                              setHistoryOpen(true);
                            }}
                            className="h-7 px-2 text-[11px] text-sky-400 hover:text-white"
                            title="View Version & Audit History"
                          >
                            <History className="w-3 h-3 mr-1" /> ({sub.totalVersions})
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card>

        {/* Simple Decision Dialog */}
        <Dialog open={decisionOpen} onOpenChange={setDecisionOpen}>
          <DialogContent className="max-w-md bg-card border border-sidebar-border text-white">
            <DialogHeader>
              <DialogTitle className="text-lg font-headline text-white">
                {decisionType === 'APPROVED' ? 'Mark Approved' : 'Request Revision'}
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                {targetSub ? `${targetSub.shotCode} · ${targetSub.versionLabel} · ${targetSub.clientName}` : ''}
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleConfirmDecision} className="space-y-4 text-xs">
              {decisionError && (
                <div className="p-3 rounded-lg bg-red-950/40 border border-red-800/60 text-red-200">
                  {decisionError}
                </div>
              )}

              <div>
                <label className="text-muted-foreground font-semibold block mb-1">
                  {decisionType === 'APPROVED' ? 'Remarks (Optional)' : 'Revision Feedback *'}
                </label>
                <textarea
                  rows={3}
                  required={decisionType === 'CLIENT_REVISION'}
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value)}
                  placeholder={
                    decisionType === 'APPROVED'
                      ? 'Optional client approval note...'
                      : 'Describe the client feedback / required revision...'
                  }
                  className="w-full bg-sidebar border border-sidebar-border rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                />
              </div>

              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setDecisionOpen(false)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={deciding}
                  className={`text-white ${
                    decisionType === 'APPROVED' ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-crimson hover:bg-crimson/90'
                  }`}
                >
                  {deciding
                    ? 'Saving...'
                    : decisionType === 'APPROVED'
                      ? 'Confirm Approved'
                      : 'Confirm Revision'}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        {/* Manual Status Update Dialog (Super Admin Only) */}
        <Dialog open={statusModalOpen} onOpenChange={setStatusModalOpen}>
          <DialogContent className="max-w-md bg-card border border-sidebar-border text-white">
            <DialogHeader>
              <DialogTitle className="text-lg font-headline text-white">Update Workflow Status</DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                {statusTarget ? `${statusTarget.shotCode} · ${statusTarget.versionLabel} · ${statusTarget.clientName}` : ''}
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleConfirmUpdateStatus} className="space-y-4 text-xs">
              {statusError && (
                <div className="p-3 rounded-lg bg-red-950/40 border border-red-800/60 text-red-200">
                  {statusError}
                </div>
              )}

              <div className="flex items-center justify-between p-2.5 rounded-lg bg-sidebar-accent/30 border border-sidebar-border/60">
                <span className="text-muted-foreground font-semibold">Previous Status</span>
                {statusTarget && <ClientStatusBadge status={statusTarget.clientStatus} />}
              </div>

              <div>
                <label className="text-muted-foreground font-semibold block mb-1">New Status *</label>
                <select
                  value={newStatus}
                  onChange={(e) => {
                    setNewStatus(e.target.value as ManualClientReviewStatus);
                    setStatusError(null);
                  }}
                  aria-label="Select new workflow status"
                  className="w-full bg-sidebar border border-sidebar-border rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                >
                  {MANUAL_STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-muted-foreground font-semibold block mb-1">
                  {newStatus === 'CLIENT_REVISION' ? 'Remarks * (Required for Client Revision)' : 'Remarks (Optional)'}
                </label>
                <textarea
                  rows={3}
                  required={newStatus === 'CLIENT_REVISION'}
                  value={statusRemarks}
                  onChange={(e) => setStatusRemarks(e.target.value)}
                  placeholder={
                    newStatus === 'CLIENT_REVISION'
                      ? 'Enter client revision feedback / reason...'
                      : 'Optional notes for audit history...'
                  }
                  className="w-full bg-sidebar border border-sidebar-border rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                />
              </div>

              <div className="p-2.5 rounded-lg bg-sidebar/60 border border-sidebar-border/50 text-[11px] text-muted-foreground">
                Automatically records Previous Status, New Status, Updated By, Timestamp, and Remarks in Version &amp; Audit History.
              </div>

              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setStatusModalOpen(false)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={updatingStatus}
                  className="bg-crimson hover:bg-crimson/90 text-white font-semibold"
                >
                  {updatingStatus ? 'Updating...' : 'Save Status'}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        <SubmissionHistoryDialog
          submissionId={historySubId}
          open={historyOpen}
          onOpenChange={setHistoryOpen}
        />
      </div>
    </DashboardLayout>
  );
}
