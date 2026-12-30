'use client';

import React, { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Loader2, AlertTriangle, CheckCircle2, Clock, Send, ShieldAlert } from 'lucide-react';
import { taskService, TaskKbHistoryResponse } from '@/services/taskService';
import { getWorkflowStateMeta } from '@/lib/workflow-status';
import { cn } from '@/lib/utils';

interface TaskKbHistoryDialogProps {
  taskId: number | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const KB_SOURCE_BADGES: Record<string, { label: string; className: string }> = {
  LEAD: { label: 'Lead KB', className: 'bg-orange-500/20 text-orange-300 border-orange-500/40' },
  SUPERVISOR: { label: 'Sup KB', className: 'bg-rose-500/20 text-rose-300 border-rose-500/40' },
  CLIENT: { label: 'Client KB', className: 'bg-red-500/20 text-red-300 border-red-500/40' },
  LEGACY_INTERNAL: { label: 'Legacy Internal KB', className: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
};

function formatDateTime(value?: string | null): string {
  if (!value) return '-';
  try {
    return new Date(value).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(value);
  }
}

export function TaskKbHistoryDialog({ taskId, open, onOpenChange }: TaskKbHistoryDialogProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<TaskKbHistoryResponse | null>(null);

  useEffect(() => {
    let active = true;
    if (!open || !taskId) {
      return;
    }
    setLoading(true);
    setError(null);
    taskService
      .getTaskKbHistory(taskId)
      .then((res) => {
        if (!active) return;
        if (res && res.success) {
          setData(res);
        } else {
          setError('Failed to load KB history.');
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err?.message || 'Failed to load KB history.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, taskId]);

  const workflowMeta = data?.task?.workflowStatus
    ? getWorkflowStateMeta(data.task.workflowStatus)
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[88vh] overflow-y-auto bg-card border-sidebar-border text-white">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 text-lg">
            <span>KB &amp; Review History</span>
            {data?.task && (
              <span className="font-mono text-sm text-crimson">
                {data.task.taskCode} — {data.task.shotCode}
              </span>
            )}
            {workflowMeta && (
              <Badge variant="outline" className={cn('text-xs', workflowMeta.badgeClass)}>
                {workflowMeta.label}
              </Badge>
            )}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {data?.task
              ? `${data.task.projectName || ''} • ${data.task.departmentName || ''}`
              : 'Detailed Lead KB, Supervisor KB, Legacy Internal KB, and Client KB breakdown'}
          </DialogDescription>
        </DialogHeader>

        {loading && (
          <div className="flex items-center justify-center py-12 text-muted-foreground">
            <Loader2 className="w-5 h-5 mr-2 animate-spin text-crimson" /> Loading KB history...
          </div>
        )}

        {error && !loading && (
          <div className="p-4 rounded-lg bg-red-500/10 border border-red-500/30 text-red-300 text-sm flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {data && !loading && (
          <div className="space-y-6">
            {/* Summary Breakdown Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div className="p-3 rounded-lg bg-sidebar border border-sidebar-border">
                <div className="text-[11px] uppercase text-muted-foreground">Lead KB</div>
                <div className="text-xl font-bold text-orange-400">{data.summary.leadKbCount}</div>
              </div>
              <div className="p-3 rounded-lg bg-sidebar border border-sidebar-border">
                <div className="text-[11px] uppercase text-muted-foreground">Sup / QC KB</div>
                <div className="text-xl font-bold text-rose-400">{data.summary.supKbCount}</div>
              </div>
              <div className="p-3 rounded-lg bg-sidebar border border-sidebar-border">
                <div className="text-[11px] uppercase text-muted-foreground">Legacy Internal</div>
                <div className="text-xl font-bold text-amber-400">{data.summary.legacyInternalKbCount}</div>
              </div>
              <div className="p-3 rounded-lg bg-sidebar border border-sidebar-border">
                <div className="text-[11px] uppercase text-muted-foreground">Total Internal KB</div>
                <div className="text-xl font-bold text-white">{data.summary.totalInternalKbCount}</div>
              </div>
              <div className="p-3 rounded-lg bg-sidebar border border-sidebar-border">
                <div className="text-[11px] uppercase text-muted-foreground">Client KB</div>
                <div className="text-xl font-bold text-red-400">{data.summary.clientKbCount}</div>
              </div>
            </div>

            {/* Event-Level KB Rows */}
            <div>
              <h4 className="text-xs uppercase font-bold tracking-wider text-muted-foreground mb-2">
                Correction / Kickback Events ({data.events.length})
              </h4>
              {data.events.length === 0 ? (
                <div className="p-4 rounded-lg bg-sidebar/50 border border-sidebar-border text-sm text-muted-foreground">
                  No KB corrections recorded for this task.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {data.events.map((ev) => {
                    const srcMeta = KB_SOURCE_BADGES[ev.kbSource] || KB_SOURCE_BADGES.LEGACY_INTERNAL;
                    return (
                      <div
                        key={ev.reworkId}
                        className="p-3 rounded-lg bg-sidebar border border-sidebar-border space-y-1.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="outline" className={srcMeta.className}>
                              {srcMeta.label}
                            </Badge>
                            <span className="font-mono text-white font-semibold">Round #{ev.reworkRound}</span>
                            {ev.artistName && (
                              <span className="text-muted-foreground">
                                Artist: <strong className="text-white">{ev.artistName}</strong>
                              </span>
                            )}
                            {ev.issuedByName && (
                              <span className="text-muted-foreground">
                                Issued By: <strong className="text-white">{ev.issuedByName}</strong>
                                {ev.issuedByRole ? ` (${ev.issuedByRole})` : ''}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            {ev.isCompleted ? (
                              <Badge variant="outline" className="bg-emerald-500/15 text-emerald-300 border-emerald-500/30 text-[10px]">
                                <CheckCircle2 className="w-3 h-3 mr-1" /> Resolved
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="bg-amber-500/15 text-amber-300 border-amber-500/30 text-[10px]">
                                <Clock className="w-3 h-3 mr-1" /> Open
                              </Badge>
                            )}
                            <span className="text-[11px] text-muted-foreground">
                              {formatDateTime(ev.requestedDate)}
                            </span>
                          </div>
                        </div>
                        <div className="text-white">
                          <span className="text-muted-foreground">Reason: </span>
                          {ev.reason}
                        </div>
                        {ev.reviewerRemarks && (
                          <div className="text-muted-foreground">
                            <span>Remarks: </span>
                            <span className="text-slate-200">{ev.reviewerRemarks}</span>
                          </div>
                        )}
                        {(ev.previousStatus || ev.newStatus) && (
                          <div className="text-[11px] text-muted-foreground">
                            Transition: {ev.previousStatus || '-'} &rarr; {ev.newStatus || '-'}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Client Submission History */}
            {data.clientSubmissions && data.clientSubmissions.length > 0 && (
              <div>
                <h4 className="text-xs uppercase font-bold tracking-wider text-muted-foreground mb-2">
                  Client Delivery &amp; Feedback History ({data.clientSubmissions.length})
                </h4>
                <div className="space-y-2">
                  {data.clientSubmissions.map((cs) => (
                    <div
                      key={cs.submissionId}
                      className="p-3 rounded-lg bg-sidebar border border-sidebar-border text-xs flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <Send className="w-3.5 h-3.5 text-cyan-400" />
                          <span className="font-semibold text-white">{cs.clientName || 'Client'}</span>
                          <Badge variant="outline" className="text-[10px]">
                            {cs.versionLabel || 'v001'}
                          </Badge>
                          <Badge variant="outline" className="text-[10px] bg-cyan-500/15 text-cyan-300 border-cyan-500/30">
                            {cs.clientStatus}
                          </Badge>
                        </div>
                        {cs.feedbackRemarks && (
                          <div className="text-muted-foreground">Remarks: {cs.feedbackRemarks}</div>
                        )}
                        {cs.deliveryReference && (
                          <div className="text-[11px] text-blue-300 break-all">{cs.deliveryReference}</div>
                        )}
                      </div>
                      <div className="text-[11px] text-muted-foreground text-right">
                        <div>Sent: {formatDateTime(cs.submittedDate)}</div>
                        {cs.reviewedDate && <div>Reviewed: {formatDateTime(cs.reviewedDate)}</div>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Review & Audit Timeline */}
            {data.workflowAudit && data.workflowAudit.length > 0 && (
              <div>
                <h4 className="text-xs uppercase font-bold tracking-wider text-muted-foreground mb-2">
                  Workflow Audit Trail ({data.workflowAudit.length})
                </h4>
                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                  {data.workflowAudit.map((au) => (
                    <div
                      key={au.auditId}
                      className="p-2.5 rounded bg-sidebar/60 border border-sidebar-border/80 text-xs flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <ShieldAlert className="w-3.5 h-3.5 text-muted-foreground" />
                        <span className="font-semibold text-white">{au.actionName}</span>
                        <span className="text-muted-foreground">
                          {au.previousStatus || '-'} &rarr; {au.newStatus}
                        </span>
                        {au.actorName && (
                          <span className="text-muted-foreground">
                            by <strong className="text-slate-200">{au.actorName}</strong> ({au.actorRole})
                          </span>
                        )}
                        {au.remarks && <span className="text-slate-300">— {au.remarks}</span>}
                      </div>
                      <span className="text-[11px] text-muted-foreground">
                        {formatDateTime(au.actionAt)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
