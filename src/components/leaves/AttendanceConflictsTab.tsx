"use client";

import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, ShieldAlert, XOctagon } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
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
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { leaveService } from '@/services/leaveService';
import type { AttendanceLeaveConflict } from '@/lib/types';

interface AttendanceConflictsTabProps {
  conflicts: AttendanceLeaveConflict[];
  canResolveConflicts: boolean;
  loading: boolean;
  onRefresh: () => Promise<void> | void;
}

export function AttendanceConflictsTab({
  conflicts,
  canResolveConflicts,
  loading,
  onRefresh,
}: AttendanceConflictsTabProps) {
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [resolveTarget, setResolveTarget] = useState<AttendanceLeaveConflict | null>(null);
  const [resolveMode, setResolveMode] = useState<'RESOLVED' | 'DISMISSED'>('RESOLVED');
  const [remarks, setRemarks] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const visibleConflicts = conflicts.filter((c) =>
    statusFilter === 'ALL' ? true : c.status === statusFilter
  );

  const handleConfirmResolve = async () => {
    if (!resolveTarget) return;
    if (!remarks.trim()) {
      toast({ title: 'Remarks Required', description: 'Resolution remarks are mandatory.', variant: 'destructive' });
      return;
    }
    setSubmitting(true);
    try {
      await leaveService.resolveAttendanceConflict(resolveTarget.id, resolveMode, remarks.trim());
      toast({
        title: `Conflict ${resolveMode === 'RESOLVED' ? 'Resolved' : 'Dismissed'}`,
        description: `Conflict #${resolveTarget.id} updated cleanly without modifying historical TimeLogs.`,
      });
      setResolveTarget(null);
      setRemarks('');
      await onRefresh();
    } catch (err: any) {
      toast({
        title: 'Failed to Update Conflict',
        description: err?.response?.data?.message || err?.message || 'Unable to update conflict status',
        variant: 'destructive',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card className="bg-card border border-sidebar-border p-4 md:p-5 space-y-4">
      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 flex items-start gap-2.5 text-xs text-amber-200">
        <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
        <div>
          <strong className="font-semibold text-amber-100">Non-Destructive Attendance Audit:</strong>{' '}
          Flags work activity (`TIMELOG` or Break/Idle `WORK_STATUS`) logged on dates covered by Approved Leave. Existing TimeLog and WorkStatus records are preserved strictly read-only and are never deleted or modified.
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400" /> Attendance vs Leave Conflicts
          </h3>
          <p className="text-xs text-muted-foreground">
            Review cases where an employee logged studio production activity while on Approved Leave.
          </p>
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-[155px] h-9 bg-black/40 border-sidebar-border text-xs">
            <SelectValue placeholder="All Conflicts" />
          </SelectTrigger>
          <SelectContent className="bg-card border-sidebar-border text-white">
            <SelectItem value="ALL">All Conflicts</SelectItem>
            <SelectItem value="OPEN">Open Only</SelectItem>
            <SelectItem value="RESOLVED">Resolved</SelectItem>
            <SelectItem value="DISMISSED">Dismissed</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <div className="py-12 text-center text-sm text-muted-foreground">Scanning attendance conflicts...</div>
      ) : visibleConflicts.length === 0 ? (
        <div className="py-12 text-center border border-dashed border-sidebar-border rounded-lg text-sm text-muted-foreground">
          No attendance-leave conflicts found.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="border-sidebar-border hover:bg-transparent">
                <TableHead className="text-xs">Employee</TableHead>
                <TableHead className="text-xs">Conflict Date</TableHead>
                <TableHead className="text-xs">Approved Leave</TableHead>
                <TableHead className="text-xs">Activity Source</TableHead>
                <TableHead className="text-xs text-right">Logged Hours</TableHead>
                <TableHead className="text-xs">Status</TableHead>
                <TableHead className="text-xs">Resolution</TableHead>
                {canResolveConflicts && <TableHead className="text-xs text-right">Action</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleConflicts.map((c) => (
                <TableRow key={c.id} className="border-sidebar-border/70">
                  <TableCell>
                    <div className="font-semibold text-sm text-white">{c.employeeName}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {c.departmentName} {c.employeeCode ? `• ${c.employeeCode}` : ''}
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-xs text-zinc-200">{c.conflictDate}</TableCell>
                  <TableCell>
                    <div className="text-xs text-white font-medium">
                      {c.leaveType} ({c.leavePortionLabel})
                    </div>
                    <div className="text-[11px] font-mono text-muted-foreground">{c.leaveRange}</div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className="text-[10px] border-sidebar-border font-mono">
                      {c.activitySource} {c.activityReferenceId ? `#${c.activityReferenceId}` : ''}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs font-bold text-amber-300">
                    {c.loggedHours.toFixed(2)}h
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={cn(
                        'text-[10px] font-semibold',
                        c.status === 'OPEN' && 'bg-amber-500/20 text-amber-300 border-amber-500/40',
                        c.status === 'RESOLVED' && 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
                        c.status === 'DISMISSED' && 'bg-zinc-700/40 text-zinc-400 border-zinc-600/40'
                      )}
                    >
                      {c.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground max-w-[220px]">
                    {c.resolutionRemarks ? (
                      <div>
                        <span className="text-zinc-200">{c.resolutionRemarks}</span>
                        {c.resolvedByName && <div className="text-[10px]">by {c.resolvedByName}</div>}
                      </div>
                    ) : (
                      'Awaiting HR review'
                    )}
                  </TableCell>
                  {canResolveConflicts && (
                    <TableCell className="text-right">
                      {c.status === 'OPEN' ? (
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setResolveTarget(c);
                              setResolveMode('RESOLVED');
                              setRemarks('');
                            }}
                            className="h-7 px-2 text-xs border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/15 gap-1"
                          >
                            <CheckCircle2 className="w-3 h-3" /> Resolve
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setResolveTarget(c);
                              setResolveMode('DISMISSED');
                              setRemarks('');
                            }}
                            className="h-7 px-2 text-xs border-zinc-600 text-zinc-300 hover:bg-zinc-700/40 gap-1"
                          >
                            <XOctagon className="w-3 h-3" /> Dismiss
                          </Button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">Closed</span>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={Boolean(resolveTarget)} onOpenChange={(o) => !o && setResolveTarget(null)}>
        <DialogContent className="bg-card border-sidebar-border text-white max-w-md">
          <DialogHeader>
            <DialogTitle>
              {resolveMode === 'RESOLVED' ? 'Resolve Attendance Conflict' : 'Dismiss Attendance Conflict'}
            </DialogTitle>
            <DialogDescription>
              {resolveTarget?.employeeName} logged {resolveTarget?.loggedHours.toFixed(2)}h on {resolveTarget?.conflictDate} during Approved {resolveTarget?.leaveType}. Provide audit remarks.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label>Mandatory HR Review Remarks *</Label>
            <Textarea
              rows={3}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="Document leave adjustment, comp-off clarification, or false-positive explanation..."
              className="bg-black/40 border-sidebar-border"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResolveTarget(null)} className="border-sidebar-border">
              Cancel
            </Button>
            <Button
              disabled={submitting}
              onClick={handleConfirmResolve}
              className={cn(
                'text-white',
                resolveMode === 'RESOLVED' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-zinc-700 hover:bg-zinc-600'
              )}
            >
              {submitting ? 'Saving...' : `Confirm ${resolveMode === 'RESOLVED' ? 'Resolution' : 'Dismissal'}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
