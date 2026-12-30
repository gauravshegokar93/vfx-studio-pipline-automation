"use client";

import React, { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription
} from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Loader2, History, GitCommit, CheckCircle2, AlertTriangle, Clock, Send, RotateCcw, UserCheck } from 'lucide-react';
import {
  clientWorkflowService,
  ClientSubmissionStatus,
  SubmissionHistoryResponse
} from '@/services/clientWorkflowService';

export function formatClientStatusLabel(status?: string | null): string {
  switch (status) {
    case 'APPROVED':
      return 'Client Approved';
    case 'LEAD_ACCEPTED':
      return 'Lead Accepted';
    case 'ARTIST_RESUBMITTED':
      return 'Artist Resubmitted';
    case 'CLIENT_REVISION':
      return 'Client Revision';
    case 'REVIEW_PENDING':
      return 'Review Pending';
    case 'SENT':
      return 'Sent';
    default:
      return status || '-';
  }
}

export function ClientStatusBadge({ status }: { status: ClientSubmissionStatus | string }) {
  switch (status) {
    case 'APPROVED':
      return (
        <Badge className="bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 text-[10px]">
          <CheckCircle2 className="w-3 h-3 mr-1" /> Client Approved
        </Badge>
      );
    case 'LEAD_ACCEPTED':
      return (
        <Badge className="bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 text-[10px]">
          <UserCheck className="w-3 h-3 mr-1" /> Lead Accepted
        </Badge>
      );
    case 'ARTIST_RESUBMITTED':
      return (
        <Badge className="bg-purple-500/15 text-purple-300 border border-purple-500/30 text-[10px]">
          <RotateCcw className="w-3 h-3 mr-1" /> Artist Resubmitted
        </Badge>
      );
    case 'CLIENT_REVISION':
      return (
        <Badge className="bg-rose-500/15 text-rose-400 border border-rose-500/30 text-[10px]">
          <AlertTriangle className="w-3 h-3 mr-1" /> Client Revision
        </Badge>
      );
    case 'REVIEW_PENDING':
      return (
        <Badge className="bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px]">
          <Clock className="w-3 h-3 mr-1" /> Review Pending
        </Badge>
      );
    case 'SENT':
    default:
      return (
        <Badge className="bg-sky-500/15 text-sky-400 border border-sky-500/30 text-[10px]">
          <Send className="w-3 h-3 mr-1" /> Sent
        </Badge>
      );
  }
}

export function formatClientDate(dt?: string | null) {
  if (!dt) return '-';
  try {
    return new Date(dt).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return dt;
  }
}

interface SubmissionHistoryDialogProps {
  submissionId: number | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function SubmissionHistoryDialog({
  submissionId,
  open,
  onOpenChange
}: SubmissionHistoryDialogProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<SubmissionHistoryResponse | null>(null);

  useEffect(() => {
    if (!open || !submissionId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    clientWorkflowService
      .getDeliveryHistory(submissionId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err: any) => {
        if (!cancelled) {
          setError(err?.response?.data?.message || err?.message || 'Failed to load submission history.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, submissionId]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl bg-card border border-sidebar-border text-white max-h-[85vh] overflow-y-auto custom-scrollbar">
        <DialogHeader>
          <DialogTitle className="text-lg font-headline text-white flex items-center gap-2">
            <History className="w-5 h-5 text-crimson" />
            {detail?.submission?.shotCode || 'Submission Details'} — Version &amp; Audit History
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            {detail?.submission
              ? `${detail.submission.projectName} (${detail.submission.projectCode}) · ${detail.submission.stageName} · Client: ${detail.submission.clientName}`
              : 'Complete submission versions and client review audit trail.'}
          </DialogDescription>
        </DialogHeader>

        {loading && (
          <div className="flex items-center justify-center py-12 text-xs text-muted-foreground gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-crimson" /> Loading version history...
          </div>
        )}

        {error && (
          <div className="p-4 rounded-xl bg-red-950/30 border border-red-800/50 text-xs text-red-200">
            {error}
          </div>
        )}

        {!loading && !error && detail && (
          <div className="space-y-5">
            {/* Versions Matrix */}
            <div className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Submitted Versions ({detail.versions.length})
              </h4>
              <div className="border border-sidebar-border rounded-xl overflow-x-auto">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="bg-sidebar-accent/50 text-[10px] uppercase text-muted-foreground font-sans">
                    <tr>
                      <th className="px-4 py-2.5">Version</th>
                      <th className="px-3 py-2.5">Status</th>
                      <th className="px-3 py-2.5 text-center">Rev Round</th>
                      <th className="px-3 py-2.5">Sent</th>
                      <th className="px-3 py-2.5">Reviewed</th>
                      <th className="px-3 py-2.5">Delivery Ref</th>
                      <th className="px-4 py-2.5">Feedback / Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-sidebar-border/60">
                    {detail.versions.map((v) => (
                      <tr key={v.submissionId} className="hover:bg-sidebar-accent/20">
                        <td className="px-4 py-2.5 font-bold text-white">{v.versionLabel}</td>
                        <td className="px-3 py-2.5 font-sans">
                          <ClientStatusBadge status={v.clientStatus} />
                        </td>
                        <td className="px-3 py-2.5 text-center text-muted-foreground">{v.revisionRound}</td>
                        <td className="px-3 py-2.5 text-[11px] text-muted-foreground font-sans">{formatClientDate(v.sentDate)}</td>
                        <td className="px-3 py-2.5 text-[11px] text-muted-foreground font-sans">{formatClientDate(v.clientReviewedDate)}</td>
                        <td className="px-3 py-2.5 text-[11px] text-sky-300 max-w-[180px] truncate" title={v.deliveryReference}>
                          {v.deliveryReference || '-'}
                        </td>
                        <td className="px-4 py-2.5 text-[11px] font-sans text-white/90 max-w-[240px]">
                          {v.clientFeedback || v.remarks || '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Chronological Audit Trail */}
            <div className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Audit Trail ({detail.history.length} events)
              </h4>
              <div className="space-y-2 max-h-[260px] overflow-y-auto pr-1 custom-scrollbar">
                {detail.history.map((h) => (
                  <div
                    key={h.historyId}
                    className="p-3 rounded-xl bg-sidebar-accent/25 border border-sidebar-border/60 flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="flex items-start gap-2.5">
                      <GitCommit className="w-4 h-4 text-crimson mt-0.5 shrink-0" />
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-white">{h.versionLabel}</span>
                          <Badge variant="outline" className="text-[10px] border-sidebar-border text-muted-foreground">
                            {h.actionType}
                          </Badge>
                          <span className="text-muted-foreground">
                            {h.fromStatus ? `${formatClientStatusLabel(h.fromStatus)} → ` : ''}
                            <span className="text-white font-semibold">{formatClientStatusLabel(h.toStatus)}</span>
                          </span>
                        </div>
                        {h.remarks && <p className="text-muted-foreground mt-1">Remarks: {h.remarks}</p>}
                      </div>
                    </div>
                    <div className="text-right shrink-0 text-[10px] text-muted-foreground">
                      <div className="font-semibold text-white/80">By {h.actorName}</div>
                      <div>{formatClientDate(h.actionDate)}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
