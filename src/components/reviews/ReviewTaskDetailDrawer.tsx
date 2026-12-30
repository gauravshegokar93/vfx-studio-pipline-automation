"use client";

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { taskDetailHref } from '@/lib/task-navigation';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Loader2,
  ExternalLink,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Send,
  ShieldAlert,
} from 'lucide-react';
import {
  taskService,
  UnifiedReviewQueueItem,
  TaskKbHistoryResponse,
} from '@/services/taskService';
import { formatDateTimeLocal } from '@/lib/formatTime';
import { cn } from '@/lib/utils';

interface ReviewTaskDetailDrawerProps {
  item: UnifiedReviewQueueItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canViewEstimatedBid: boolean;
  getBadgeClass: (wf?: string | null) => string;
  getStatusLabel: (wf?: string | null) => string;
}

const SOURCE_STYLE: Record<string, { label: string; className: string }> = {
  LEAD: { label: 'Lead KB', className: 'bg-orange-500/15 text-orange-300 border-orange-500/40' },
  SUPERVISOR: { label: 'Sup KB', className: 'bg-orange-500/15 text-orange-300 border-orange-500/40' },
  CLIENT: { label: 'Client KB', className: 'bg-blue-500/15 text-blue-300 border-blue-500/40' },
  LEGACY_INTERNAL: { label: 'Legacy Internal', className: 'bg-amber-500/15 text-amber-300 border-amber-500/40' },
};

export function ReviewTaskDetailDrawer({
  item,
  open,
  onOpenChange,
  canViewEstimatedBid,
  getBadgeClass,
  getStatusLabel,
}: ReviewTaskDetailDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<TaskKbHistoryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!open || !item?.taskId) {
      return;
    }
    setLoading(true);
    setError(null);
    taskService
      .getTaskKbHistory(item.taskId)
      .then((res) => {
        if (!active) return;
        if (res && res.success) {
          setHistory(res);
        } else {
          setError('Unable to load KB and workflow history.');
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err?.message || 'Unable to load KB and workflow history.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, item?.taskId]);

  const internalEvents = (history?.events || []).filter((e) => e.kbSource !== 'CLIENT');
  const clientEvents = (history?.events || []).filter((e) => e.kbSource === 'CLIENT');

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-2xl bg-[#16181d] border-l border-[#2a2d37] text-zinc-100 overflow-y-auto p-6"
        data-testid="review-task-detail-drawer"
      >
        <SheetHeader className="border-b border-[#262932] pb-4 pr-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="border-[#323642] text-zinc-300 text-[10px] uppercase">
              {item?.stageName || 'Department'}
            </Badge>
            <Badge variant="outline" className={cn('text-[11px] font-medium', getBadgeClass(item?.workflowStatus))}>
              {getStatusLabel(item?.workflowStatus)}
            </Badge>
          </div>
          <SheetTitle className="text-xl font-semibold text-white mt-1">
            {item?.taskName || item?.taskCode || 'Task Details'}
          </SheetTitle>
          <SheetDescription className="text-xs text-zinc-400 font-mono">
            {item?.shotCode} • {item?.taskCode} • {item?.projectName}
            {item?.reel ? ` (${item.reel})` : ''}
          </SheetDescription>
        </SheetHeader>

        {item && (
          <div className="space-y-5 pt-5 text-xs">
            {/* Shot, Artist & Department Info */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#111216] border border-[#262932] rounded-md p-3.5">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">Artist</div>
                <div className="text-zinc-100 font-medium mt-0.5">{item.assignedArtistName || 'Unassigned'}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">Lead</div>
                <div className="text-zinc-300 mt-0.5">{item.leadNames || '-'}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">Assigned Bid</div>
                <div className="text-zinc-100 font-mono mt-0.5">
                  {Number(item.targetBid || 0).toFixed(2)} Bid
                  {canViewEstimatedBid && item.estimatedBid != null && (
                    <span className="text-zinc-500 ml-1">(Est {item.estimatedBid.toFixed(2)})</span>
                  )}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">Utilized Time</div>
                <div className="text-zinc-100 font-mono mt-0.5">
                  {Number(item.actualWorkedHours || 0).toFixed(1)}h ({Number(item.actualWorkedBid || 0).toFixed(2)} Bid)
                </div>
              </div>
            </div>

            {/* Hold / Omit / Latest Review Notes */}
            {(item.submissionRemarks || item.holdReason || item.omitReason) && (
              <div className="bg-[#111216] border border-[#262932] rounded-md p-3.5 space-y-2">
                <div className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">
                  Latest Review Notes &amp; Reasons
                </div>
                {item.submissionRemarks && (
                  <p className="text-zinc-200 leading-relaxed">{item.submissionRemarks}</p>
                )}
                {item.submissionDate && (
                  <p className="text-[11px] text-zinc-500 font-mono">
                    {item.latestReviewerName ? `${item.latestReviewerName} • ` : ''}
                    {formatDateTimeLocal(item.submissionDate)}
                  </p>
                )}
                {item.holdReason && (
                  <p className="text-red-300 text-xs">Hold Reason: {item.holdReason}</p>
                )}
                {item.omitReason && (
                  <p className="text-zinc-400 text-xs">Omit Reason: {item.omitReason}</p>
                )}
              </div>
            )}

            {/* KB Breakdown Summary */}
            <div className="grid grid-cols-5 gap-2">
              <div className="bg-[#111216] border border-[#262932] rounded-md p-2.5">
                <div className="text-[10px] uppercase text-zinc-500">Lead KB</div>
                <div className="text-base font-mono font-semibold text-orange-400 mt-0.5">
                  {history?.summary?.leadKbCount ?? item.leadKbCount}
                </div>
              </div>
              <div className="bg-[#111216] border border-[#262932] rounded-md p-2.5">
                <div className="text-[10px] uppercase text-zinc-500">Sup KB</div>
                <div className="text-base font-mono font-semibold text-orange-400 mt-0.5">
                  {history?.summary?.supKbCount ?? item.supKbCount}
                </div>
              </div>
              <div className="bg-[#111216] border border-[#262932] rounded-md p-2.5">
                <div className="text-[10px] uppercase text-zinc-500">Legacy Int.</div>
                <div className="text-base font-mono font-semibold text-amber-400 mt-0.5">
                  {history?.summary?.legacyInternalKbCount ?? item.legacyInternalKbCount}
                </div>
              </div>
              <div className="bg-[#111216] border border-[#262932] rounded-md p-2.5">
                <div className="text-[10px] uppercase text-zinc-500">Internal KB</div>
                <div className="text-base font-mono font-semibold text-zinc-100 mt-0.5">
                  {history?.summary?.totalInternalKbCount ?? item.internalKbCount}
                </div>
              </div>
              <div className="bg-[#111216] border border-[#262932] rounded-md p-2.5">
                <div className="text-[10px] uppercase text-zinc-500">Client KB</div>
                <div className="text-base font-mono font-semibold text-blue-400 mt-0.5">
                  {history?.summary?.clientKbCount ?? item.clientKbCount}
                </div>
              </div>
            </div>

            {loading ? (
              <div className="flex items-center justify-center py-8 text-zinc-400">
                <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Loading history...
              </div>
            ) : error ? (
              <div className="p-3 rounded-md bg-red-500/10 border border-red-500/30 text-red-300 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            ) : history ? (
              <div className="space-y-5">
                {/* Internal KB History */}
                <div className="space-y-2">
                  <div className="text-[11px] uppercase tracking-wider font-semibold text-zinc-400">
                    Internal KB History ({internalEvents.length})
                  </div>
                  {internalEvents.length === 0 ? (
                    <div className="p-3 rounded-md bg-[#111216] border border-[#262932] text-zinc-500">
                      No internal KB rounds recorded.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {internalEvents.map((ev) => {
                        const style = SOURCE_STYLE[ev.kbSource] || SOURCE_STYLE.LEGACY_INTERNAL;
                        return (
                          <div key={ev.reworkId} className="p-3 rounded-md bg-[#111216] border border-[#262932] space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <Badge variant="outline" className={cn('text-[10px]', style.className)}>
                                  {style.label}
                                </Badge>
                                <span className="font-mono text-zinc-200">Round #{ev.reworkRound}</span>
                                {ev.issuedByName && (
                                  <span className="text-zinc-400">by {ev.issuedByName}</span>
                                )}
                              </div>
                              <div className="flex items-center gap-2 text-[10px] text-zinc-500">
                                {ev.isCompleted ? (
                                  <span className="text-emerald-400 inline-flex items-center gap-1">
                                    <CheckCircle2 className="w-3 h-3" /> Resolved
                                  </span>
                                ) : (
                                  <span className="text-amber-400 inline-flex items-center gap-1">
                                    <Clock className="w-3 h-3" /> Open
                                  </span>
                                )}
                                <span>{ev.requestedDate ? formatDateTimeLocal(ev.requestedDate) : '-'}</span>
                              </div>
                            </div>
                            <div className="text-zinc-200">{ev.reason}</div>
                            {ev.reviewerRemarks && (
                              <div className="text-zinc-400">Remarks: {ev.reviewerRemarks}</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Client KB & Submission History */}
                <div className="space-y-2">
                  <div className="text-[11px] uppercase tracking-wider font-semibold text-zinc-400">
                    Client KB History ({clientEvents.length}) &amp; Deliveries ({history.clientSubmissions.length})
                  </div>
                  {clientEvents.length === 0 && history.clientSubmissions.length === 0 ? (
                    <div className="p-3 rounded-md bg-[#111216] border border-[#262932] text-zinc-500">
                      No client delivery or KB rounds recorded.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {clientEvents.map((ev) => (
                        <div key={`cli-${ev.reworkId}`} className="p-3 rounded-md bg-[#111216] border border-[#262932] space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Badge variant="outline" className={SOURCE_STYLE.CLIENT.className}>
                                Client KB
                              </Badge>
                              <span className="font-mono text-zinc-200">Round #{ev.reworkRound}</span>
                              {ev.artistName && <span className="text-zinc-400">Artist: {ev.artistName}</span>}
                            </div>
                            <span className="text-[10px] text-zinc-500">
                              {ev.requestedDate ? formatDateTimeLocal(ev.requestedDate) : '-'}
                            </span>
                          </div>
                          <div className="text-zinc-200">{ev.reason}</div>
                          {ev.reviewerRemarks && (
                            <div className="text-zinc-400">Remarks: {ev.reviewerRemarks}</div>
                          )}
                        </div>
                      ))}
                      {history.clientSubmissions.map((cs) => (
                        <div key={cs.submissionId} className="p-3 rounded-md bg-[#111216] border border-[#262932] flex items-center justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <Send className="w-3 h-3 text-blue-400" />
                              <span className="font-medium text-zinc-100">{cs.clientName || 'Client'}</span>
                              <Badge variant="outline" className="text-[10px] border-[#323642] text-zinc-300">
                                {cs.versionLabel || 'v001'}
                              </Badge>
                              <Badge variant="outline" className="text-[10px] bg-blue-500/15 text-blue-300 border-blue-500/40">
                                {cs.clientStatus}
                              </Badge>
                            </div>
                            {cs.feedbackRemarks && (
                              <div className="text-zinc-400 mt-1">{cs.feedbackRemarks}</div>
                            )}
                          </div>
                          <div className="text-[10px] text-zinc-500 text-right font-mono">
                            {cs.submittedDate ? formatDateTimeLocal(cs.submittedDate) : '-'}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Workflow Audit History */}
                <div className="space-y-2">
                  <div className="text-[11px] uppercase tracking-wider font-semibold text-zinc-400">
                    Workflow Audit History ({history.workflowAudit.length})
                  </div>
                  {history.workflowAudit.length === 0 ? (
                    <div className="p-3 rounded-md bg-[#111216] border border-[#262932] text-zinc-500">
                      No workflow transition audit events yet.
                    </div>
                  ) : (
                    <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                      {history.workflowAudit.map((au) => (
                        <div key={au.auditId} className="p-2.5 rounded-md bg-[#111216] border border-[#262932] flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <ShieldAlert className="w-3 h-3 text-zinc-500" />
                            <span className="font-medium text-zinc-200">{au.actionName}</span>
                            <span className="text-zinc-500 font-mono text-[11px]">
                              {au.previousStatus || '-'} &rarr; {au.newStatus}
                            </span>
                            {au.actorName && (
                              <span className="text-zinc-400">by {au.actorName}</span>
                            )}
                            {au.remarks && <span className="text-zinc-300">— {au.remarks}</span>}
                          </div>
                          <span className="text-[10px] text-zinc-500 font-mono">
                            {au.actionAt ? formatDateTimeLocal(au.actionAt) : '-'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : null}

            <div className="pt-2 border-t border-[#262932] flex justify-end">
              <Button variant="outline" size="sm" asChild className="border-[#2e323d] bg-[#111216] text-zinc-200 hover:bg-[#1f222a]">
                <Link href={taskDetailHref(item.taskId, 'reviews')} data-testid="drawer-open-full-task">
                  Open Full Task Workbench <ExternalLink className="w-3.5 h-3.5 ml-1.5" />
                </Link>
              </Button>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
