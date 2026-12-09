"use client";

import React, { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription
} from '@/components/ui/dialog';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  UserCircle,
  Clock,
  Activity,
  Briefcase,
  Layers,
  AlertCircle,
  CheckCircle2,
  PlayCircle
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatDateTimeLocal, formatDateLocal } from '@/lib/formatTime';
import { artistMonitoringService, ArtistDetailResponse } from '@/services/artistMonitoringService';

interface ArtistDetailDrawerProps {
  artistId: number | null;
  onClose: () => void;
}

export function formatDurationSeconds(sec: number): string {
  if (!sec || sec <= 0) return '0m';
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m`;
}

export function ArtistDetailDrawer({ artistId, onClose }: ArtistDetailDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ArtistDetailResponse | null>(null);
  const [activeTab, setActiveTab] = useState<'tasks' | 'projects' | 'attendance' | 'timelogs' | 'workstatus'>('tasks');

  useEffect(() => {
    if (!artistId) return;
    let mounted = true;
    setLoading(true);
    setError(null);
    setActiveTab('tasks');

    artistMonitoringService
      .getArtistDetails(artistId)
      .then((res) => {
        if (mounted) setData(res);
      })
      .catch((err: any) => {
        if (mounted) {
          setError(err?.response?.data?.message || err?.message || 'Failed to load artist details.');
        }
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [artistId]);

  if (!artistId) return null;

  return (
    <Dialog open={Boolean(artistId)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[92vw] w-[1320px] h-[90vh] bg-sidebar border-sidebar-border text-white flex flex-col p-0 gap-0 overflow-hidden">
        <DialogHeader className="p-6 border-b border-sidebar-border bg-sidebar-accent/30 flex-shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <DialogTitle className="text-2xl font-headline flex items-center gap-3">
              <UserCircle className="w-8 h-8 text-crimson" />
              <span>{data?.profile.fullName || 'Artist Monitoring Details'}</span>
              {data && (() => {
                const wsCode = data.workStatus?.statusCode || (data.attendance.isOnline ? 'WORKING' : 'OFFLINE');
                const wsLabel = data.workStatus?.currentStatus || (data.attendance.isOnline ? 'Working' : 'Offline');
                const badgeClass =
                  wsCode === 'BREAK' ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30' :
                  wsCode === 'IDLE' ? 'bg-orange-500/20 text-orange-400 border border-orange-500/30' :
                  wsCode === 'WORKING' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' :
                  'bg-zinc-500/20 text-zinc-400 border border-zinc-500/30';
                return (
                  <Badge className={cn("uppercase text-[10px] font-bold ml-2", badgeClass)}>
                    {wsLabel}
                    {wsCode !== 'OFFLINE' && (data.workStatus?.elapsedSeconds ?? 0) > 0
                      ? ` (${formatDurationSeconds(data.workStatus?.elapsedSeconds ?? 0)})`
                      : ''}
                  </Badge>
                );
              })()}
            </DialogTitle>
            {data && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Badge variant="outline" className="border-crimson/30 text-crimson uppercase">
                  {data.profile.departmentName}
                </Badge>
                <span className="font-mono text-white">{data.profile.employeeCode}</span>
              </div>
            )}
          </div>
          <DialogDescription className="text-muted-foreground text-xs">
            Comprehensive attendance, task execution, Bid utilization, and project breakdown.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-auto p-6 space-y-6 bg-background/50">
          {loading ? (
            <div className="flex items-center justify-center h-64 text-muted-foreground">
              Loading artist monitoring telemetry...
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center h-64 text-red-400 gap-2">
              <AlertCircle className="w-8 h-8" />
              <p className="font-medium">{error}</p>
            </div>
          ) : !data ? null : (
            <>
              {/* Profile & Attendance Summary Row */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <Card className="bg-sidebar border-sidebar-border shadow-md">
                  <CardHeader className="pb-2 border-b border-sidebar-border/60">
                    <CardTitle className="text-xs font-bold uppercase text-muted-foreground tracking-wider">
                      Artist Profile
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="pt-4 grid grid-cols-2 sm:grid-cols-3 gap-4 text-sm">
                    <div>
                      <p className="text-[10px] uppercase text-muted-foreground font-bold">Employee ID</p>
                      <p className="font-mono text-white mt-0.5">{data.profile.employeeCode}</p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase text-muted-foreground font-bold">Department</p>
                      <p className="text-white font-semibold mt-0.5">{data.profile.departmentName}</p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase text-muted-foreground font-bold">Account Status</p>
                      <Badge
                        variant="outline"
                        className={cn(
                          "mt-0.5 text-[10px]",
                          data.profile.isActive ? "text-emerald-400 border-emerald-500/30" : "text-red-400 border-red-500/30"
                        )}
                      >
                        {data.profile.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase text-muted-foreground font-bold">Role</p>
                      <p className="text-white mt-0.5">{data.profile.roleName}</p>
                    </div>
                    <div className="col-span-2">
                      <p className="text-[10px] uppercase text-muted-foreground font-bold">Email</p>
                      <p className="text-muted-foreground text-xs mt-0.5 truncate">{data.profile.email}</p>
                    </div>
                  </CardContent>
                </Card>

                <Card className="bg-sidebar border-sidebar-border shadow-md">
                  <CardHeader className="pb-2 border-b border-sidebar-border/60">
                    <CardTitle className="text-xs font-bold uppercase text-muted-foreground tracking-wider flex items-center justify-between">
                      <span>Today&apos;s Attendance &amp; Session</span>
                      {data.attendance.activeTabCount > 0 && (
                        <span className="text-emerald-400 font-mono text-[10px]">
                          {data.attendance.activeTabCount} Active Tab(s)
                        </span>
                      )}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="pt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-sm">
                    <div>
                      <p className="text-[10px] uppercase text-muted-foreground font-bold">First Login</p>
                      <p className="font-mono text-white text-xs mt-1">
                        {data.attendance.firstLoginAt ? formatDateTimeLocal(data.attendance.firstLoginAt) : 'Not Recorded'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase text-muted-foreground font-bold">Last Activity</p>
                      <p className="font-mono text-white text-xs mt-1">
                        {data.attendance.lastActivityAt ? formatDateTimeLocal(data.attendance.lastActivityAt) : '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase text-muted-foreground font-bold">Last Logout</p>
                      <p className="font-mono text-white text-xs mt-1">
                        {data.attendance.lastLogoutAt ? formatDateTimeLocal(data.attendance.lastLogoutAt) : '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase text-muted-foreground font-bold">Login Duration</p>
                      <p className="font-mono text-blue-400 font-bold text-sm mt-0.5">
                        {formatDurationSeconds(data.attendance.totalLoginSecondsToday)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase text-amber-400 font-bold">Today Break</p>
                      <p className="font-mono text-amber-300 font-bold text-sm mt-0.5">
                        {formatDurationSeconds(data.workStatus?.todayBreakSeconds ?? 0)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase text-orange-400 font-bold">Today Idle</p>
                      <p className="font-mono text-orange-300 font-bold text-sm mt-0.5">
                        {formatDurationSeconds(data.workStatus?.todayIdleSeconds ?? 0)}
                      </p>
                    </div>
                  </CardContent>
                </Card>
              </div>

              {/* Task Stats & Bid Performance Grids */}
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
                <Card className="bg-card border-sidebar-border p-3 text-center">
                  <p className="text-[10px] uppercase font-bold text-muted-foreground">Assigned</p>
                  <p className="text-xl font-bold text-white mt-1">{data.taskStats.totalAssignments}</p>
                  <p className="text-[10px] text-muted-foreground">{data.taskStats.uniqueTasks} unique</p>
                </Card>
                <Card className="bg-card border-sidebar-border p-3 text-center">
                  <p className="text-[10px] uppercase font-bold text-emerald-400">Completed</p>
                  <p className="text-xl font-bold text-emerald-400 mt-1">{data.taskStats.completed}</p>
                </Card>
                <Card className="bg-card border-sidebar-border p-3 text-center">
                  <p className="text-[10px] uppercase font-bold text-blue-400">In Progress</p>
                  <p className="text-xl font-bold text-blue-400 mt-1">{data.taskStats.inProgress}</p>
                </Card>
                <Card className="bg-card border-sidebar-border p-3 text-center">
                  <p className="text-[10px] uppercase font-bold text-amber-400">In Review</p>
                  <p className="text-xl font-bold text-amber-400 mt-1">{data.taskStats.review}</p>
                </Card>
                <Card className="bg-card border-sidebar-border p-3 text-center">
                  <p className="text-[10px] uppercase font-bold text-purple-400">Rework</p>
                  <p className="text-xl font-bold text-purple-400 mt-1">{data.taskStats.rework}</p>
                </Card>
                <Card className="bg-card border-sidebar-border p-3 text-center">
                  <p className="text-[10px] uppercase font-bold text-zinc-400">Pending</p>
                  <p className="text-xl font-bold text-zinc-300 mt-1">{data.taskStats.pending}</p>
                </Card>
                <Card className="bg-card border-sidebar-border p-3 text-center">
                  <p className="text-[10px] uppercase font-bold text-muted-foreground">Completion</p>
                  <p className="text-xl font-bold text-white mt-1">{data.bidSummary.completionPercent.toFixed(1)}%</p>
                </Card>
                <Card className="bg-card border-sidebar-border p-3 text-center">
                  <p className="text-[10px] uppercase font-bold text-crimson">Work Hours</p>
                  <p className="text-xl font-bold text-crimson mt-1">{data.timeTracking.totalActualHours.toFixed(1)}h</p>
                  <p className="text-[10px] text-muted-foreground">Today: {data.timeTracking.todayWorkingHours.toFixed(1)}h</p>
                </Card>
              </div>

              {/* Bid Summary & Active Timer */}
              <div className="grid grid-cols-1 md:grid-cols-6 gap-4">
                <Card className="bg-sidebar-accent/30 border-sidebar-border p-4">
                  <p className="text-[10px] uppercase font-bold text-muted-foreground">Estimated Bid</p>
                  <p className="text-lg font-mono font-bold text-white mt-1">{data.bidSummary.estimatedBid.toFixed(2)} Bid</p>
                </Card>
                <Card className="bg-sidebar-accent/30 border-sidebar-border p-4">
                  <p className="text-[10px] uppercase font-bold text-blue-400">Target Bid</p>
                  <p className="text-lg font-mono font-bold text-blue-400 mt-1">{data.bidSummary.targetBid.toFixed(2)} Bid</p>
                </Card>
                <Card className="bg-sidebar-accent/30 border-sidebar-border p-4">
                  <p className="text-[10px] uppercase font-bold text-crimson">Utilized Bid</p>
                  <p className="text-lg font-mono font-bold text-crimson mt-1">{data.bidSummary.utilizedBid.toFixed(2)} Bid</p>
                </Card>
                <Card className="bg-sidebar-accent/30 border-sidebar-border p-4">
                  <p className="text-[10px] uppercase font-bold text-emerald-400">Remaining Bid</p>
                  <p className={cn("text-lg font-mono font-bold mt-1", data.bidSummary.remainingBid < 0 ? "text-red-400" : "text-emerald-400")}>
                    {data.bidSummary.remainingBid.toFixed(2)} Bid
                  </p>
                </Card>
                <Card className="bg-sidebar-accent/30 border-sidebar-border p-4">
                  <p className="text-[10px] uppercase font-bold text-amber-400">Utilization %</p>
                  <p className={cn("text-lg font-mono font-bold mt-1", data.bidSummary.utilizationPercent > 100 ? "text-red-400" : "text-amber-400")}>
                    {data.bidSummary.utilizationPercent.toFixed(1)}%
                  </p>
                </Card>
                <Card className="bg-sidebar-accent/30 border-sidebar-border p-4">
                  <p className="text-[10px] uppercase font-bold text-muted-foreground">Active Task Timer</p>
                  {data.timeTracking.activeTimer ? (
                    <div className="mt-1">
                      <p className="text-xs font-mono text-emerald-400 font-bold flex items-center gap-1 truncate">
                        <PlayCircle className="w-3.5 h-3.5 shrink-0 animate-pulse" />
                        {data.timeTracking.activeTimer.taskCode}
                      </p>
                      <p className="text-[10px] text-muted-foreground font-mono">
                        {data.timeTracking.activeTimer.elapsedHours.toFixed(2)} hrs elapsed
                      </p>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground mt-1.5">No running timer</p>
                  )}
                </Card>
              </div>

              {/* Detail Sub-Tabs */}
              <div className="flex flex-wrap gap-2 border-b border-sidebar-border pb-3">
                {[
                  { id: 'tasks', label: `Task Breakdown (${data.timeTracking.taskBreakdown.length})` },
                  { id: 'projects', label: `Project Performance (${data.projectPerformance.length})` },
                  { id: 'attendance', label: `Attendance & Sessions (${data.attendance.sessionHistory.length})` },
                  { id: 'timelogs', label: `Recent TimeLogs (${data.timeTracking.recentLogs.length})` },
                  { id: 'workstatus', label: `Break & Idle (${data.workStatus?.history?.length ?? 0})` }
                ].map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id as any)}
                    className={cn(
                      "px-4 py-1.5 rounded-md text-xs font-semibold transition-colors",
                      activeTab === tab.id
                        ? "bg-crimson text-white"
                        : "bg-sidebar-accent/40 text-muted-foreground hover:text-white"
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Tab Content */}
              {activeTab === 'tasks' && (
                <Card className="bg-card border-sidebar-border overflow-hidden">
                  <Table>
                    <TableHeader className="bg-sidebar-accent/50">
                      <TableRow className="border-sidebar-border">
                        <TableHead>Project</TableHead>
                        <TableHead>Shot / Task Code</TableHead>
                        <TableHead>Stage</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Target Bid</TableHead>
                        <TableHead className="text-right">Utilized Bid</TableHead>
                        <TableHead className="text-right">Remaining Bid</TableHead>
                        <TableHead className="text-right">Actual Hrs</TableHead>
                        <TableHead className="text-right">Entries</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.timeTracking.taskBreakdown.length > 0 ? (
                        data.timeTracking.taskBreakdown.map((t) => (
                          <TableRow key={t.assignmentId} className="border-sidebar-border">
                            <TableCell className="text-xs font-medium text-white">{t.projectName}</TableCell>
                            <TableCell>
                              <p className="font-mono text-xs text-white font-bold">{t.taskCode}</p>
                              <p className="text-[10px] text-muted-foreground">{t.shotCode}</p>
                            </TableCell>
                            <TableCell><Badge variant="outline" className="text-[10px]">{t.stageName}</Badge></TableCell>
                            <TableCell>
                              <Badge variant="outline" className="text-[10px]">
                                {t.hasActiveTimer ? 'Timer Running' : t.statusName}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs text-blue-400">{t.targetBid.toFixed(2)}</TableCell>
                            <TableCell className="text-right font-mono text-xs text-crimson">{t.utilizedBid.toFixed(2)}</TableCell>
                            <TableCell className={cn("text-right font-mono text-xs", t.remainingBid < 0 ? "text-red-400" : "text-emerald-400")}>
                              {t.remainingBid.toFixed(2)}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs text-white">{t.actualHours.toFixed(2)}h</TableCell>
                            <TableCell className="text-right font-mono text-xs text-muted-foreground">{t.timeLogCount}</TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={9} className="text-center py-8 text-muted-foreground">
                            No tasks assigned to this artist.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </Card>
              )}

              {activeTab === 'projects' && (
                <Card className="bg-card border-sidebar-border overflow-hidden">
                  <Table>
                    <TableHeader className="bg-sidebar-accent/50">
                      <TableRow className="border-sidebar-border">
                        <TableHead>Project</TableHead>
                        <TableHead className="text-right">Assigned</TableHead>
                        <TableHead className="text-right">Completed</TableHead>
                        <TableHead className="text-right">In Progress</TableHead>
                        <TableHead className="text-right">Review</TableHead>
                        <TableHead className="text-right">Rework</TableHead>
                        <TableHead className="text-right">Target Bid</TableHead>
                        <TableHead className="text-right">Utilized Bid</TableHead>
                        <TableHead className="text-right">Hours</TableHead>
                        <TableHead className="text-right">Completion %</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.projectPerformance.length > 0 ? (
                        data.projectPerformance.map((p, idx) => (
                          <TableRow key={`${p.projectId}-${idx}`} className="border-sidebar-border">
                            <TableCell className="font-medium text-white text-xs">{p.projectName} ({p.projectCode})</TableCell>
                            <TableCell className="text-right font-mono text-xs">{p.totalAssignments}</TableCell>
                            <TableCell className="text-right font-mono text-xs text-emerald-400">{p.completed}</TableCell>
                            <TableCell className="text-right font-mono text-xs text-blue-400">{p.inProgress}</TableCell>
                            <TableCell className="text-right font-mono text-xs text-amber-400">{p.review}</TableCell>
                            <TableCell className="text-right font-mono text-xs text-purple-400">{p.rework}</TableCell>
                            <TableCell className="text-right font-mono text-xs text-blue-400">{p.targetBid.toFixed(2)}</TableCell>
                            <TableCell className="text-right font-mono text-xs text-crimson">{p.utilizedBid.toFixed(2)}</TableCell>
                            <TableCell className="text-right font-mono text-xs">{p.actualHours.toFixed(2)}h</TableCell>
                            <TableCell className="text-right font-mono text-xs font-bold">{p.completionPercent.toFixed(1)}%</TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={10} className="text-center py-8 text-muted-foreground">
                            No project activity recorded.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </Card>
              )}

              {activeTab === 'attendance' && (
                <div className="space-y-4">
                  <Card className="bg-card border-sidebar-border overflow-hidden">
                    <CardHeader className="py-3 border-b border-sidebar-border">
                      <CardTitle className="text-xs uppercase font-bold text-muted-foreground">Daily Attendance Summary</CardTitle>
                    </CardHeader>
                    <Table>
                      <TableHeader className="bg-sidebar-accent/50">
                        <TableRow className="border-sidebar-border">
                          <TableHead>Date</TableHead>
                          <TableHead>First Login</TableHead>
                          <TableHead>Last Logout</TableHead>
                          <TableHead className="text-right">Sessions</TableHead>
                          <TableHead className="text-right">Total Login Duration</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.attendance.dailyHistory.length > 0 ? (
                          data.attendance.dailyHistory.map((d) => (
                            <TableRow key={d.date} className="border-sidebar-border">
                              <TableCell className="font-mono text-xs text-white">{d.date}</TableCell>
                              <TableCell className="font-mono text-xs">{formatDateTimeLocal(d.firstLoginAt)}</TableCell>
                              <TableCell className="font-mono text-xs">{d.lastLogoutAt ? formatDateTimeLocal(d.lastLogoutAt) : 'Active / Timeout'}</TableCell>
                              <TableCell className="text-right font-mono text-xs">{d.sessionCount}</TableCell>
                              <TableCell className="text-right font-mono text-xs text-blue-400 font-bold">{formatDurationSeconds(d.totalLoginSeconds)}</TableCell>
                            </TableRow>
                          ))
                        ) : (
                          <TableRow>
                            <TableCell colSpan={5} className="text-center py-6 text-muted-foreground">
                              No login sessions recorded yet.
                            </TableCell>
                          </TableRow>
                        )}
                      </TableBody>
                    </Table>
                  </Card>

                  <Card className="bg-card border-sidebar-border overflow-hidden">
                    <CardHeader className="py-3 border-b border-sidebar-border">
                      <CardTitle className="text-xs uppercase font-bold text-muted-foreground">Session Log</CardTitle>
                    </CardHeader>
                    <Table>
                      <TableHeader className="bg-sidebar-accent/50">
                        <TableRow className="border-sidebar-border">
                          <TableHead>Login Time</TableHead>
                          <TableHead>Logout Time</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>IP Address</TableHead>
                          <TableHead className="text-right">Duration</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.attendance.sessionHistory.length > 0 ? (
                          data.attendance.sessionHistory.map((s) => (
                            <TableRow key={s.loginHistoryId} className="border-sidebar-border">
                              <TableCell className="font-mono text-xs">{formatDateTimeLocal(s.loginDateTime)}</TableCell>
                              <TableCell className="font-mono text-xs">{s.logoutDateTime ? formatDateTimeLocal(s.logoutDateTime) : '—'}</TableCell>
                              <TableCell><Badge variant="outline" className="text-[10px]">{s.loginStatus || 'Active'}</Badge></TableCell>
                              <TableCell className="font-mono text-xs text-muted-foreground">{s.ipAddress || '—'}</TableCell>
                              <TableCell className="text-right font-mono text-xs">{formatDurationSeconds(s.durationSeconds)}</TableCell>
                            </TableRow>
                          ))
                        ) : (
                          <TableRow>
                            <TableCell colSpan={5} className="text-center py-6 text-muted-foreground">
                              No session entries found.
                            </TableCell>
                          </TableRow>
                        )}
                      </TableBody>
                    </Table>
                  </Card>
                </div>
              )}

              {activeTab === 'timelogs' && (
                <Card className="bg-card border-sidebar-border overflow-hidden">
                  <Table>
                    <TableHeader className="bg-sidebar-accent/50">
                      <TableRow className="border-sidebar-border">
                        <TableHead>Task Code</TableHead>
                        <TableHead>Work Date</TableHead>
                        <TableHead>Start Time</TableHead>
                        <TableHead>End Time</TableHead>
                        <TableHead className="text-right">Hours Worked</TableHead>
                        <TableHead>Remarks</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.timeTracking.recentLogs.length > 0 ? (
                        data.timeTracking.recentLogs.map((l) => (
                          <TableRow key={l.timeLogId} className="border-sidebar-border">
                            <TableCell className="font-mono text-xs text-white font-bold">{l.taskCode}</TableCell>
                            <TableCell className="font-mono text-xs">{formatDateLocal(l.workDate)}</TableCell>
                            <TableCell className="font-mono text-xs">{formatDateTimeLocal(l.startTime)}</TableCell>
                            <TableCell className="font-mono text-xs">
                              {l.isActive ? (
                                <Badge className="bg-emerald-500/20 text-emerald-400 text-[10px]">Running</Badge>
                              ) : l.endTime ? formatDateTimeLocal(l.endTime) : '—'}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs text-crimson font-bold">{l.hoursWorked.toFixed(2)}h</TableCell>
                            <TableCell className="text-xs text-muted-foreground">{l.remarks || '—'}</TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                            No TimeLog entries recorded.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </Card>
              )}

              {activeTab === 'workstatus' && (
                <Card className="bg-card border-sidebar-border overflow-hidden">
                  <Table>
                    <TableHeader className="bg-sidebar-accent/50">
                      <TableRow className="border-sidebar-border">
                        <TableHead>Status</TableHead>
                        <TableHead>Work Date</TableHead>
                        <TableHead>Start Time</TableHead>
                        <TableHead>End Time</TableHead>
                        <TableHead className="text-right">Duration</TableHead>
                        <TableHead>Project / Task Context</TableHead>
                        <TableHead>Close Reason</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(data.workStatus?.history?.length ?? 0) > 0 ? (
                        data.workStatus!.history.map((w) => (
                          <TableRow key={w.statusLogId} className="border-sidebar-border">
                            <TableCell>
                              <Badge
                                className={cn(
                                  "text-[10px] uppercase font-bold",
                                  w.statusType === 'BREAK'
                                    ? "bg-amber-500/20 text-amber-400 border border-amber-500/30"
                                    : "bg-orange-500/20 text-orange-400 border border-orange-500/30"
                                )}
                              >
                                {w.statusType === 'BREAK' ? 'On Break' : 'Idle'}
                              </Badge>
                            </TableCell>
                            <TableCell className="font-mono text-xs">{formatDateLocal(w.workDate)}</TableCell>
                            <TableCell className="font-mono text-xs">{formatDateTimeLocal(w.startTime)}</TableCell>
                            <TableCell className="font-mono text-xs">
                              {w.isActive ? (
                                <Badge className="bg-emerald-500/20 text-emerald-400 text-[10px]">Active</Badge>
                              ) : w.endTime ? formatDateTimeLocal(w.endTime) : '—'}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs text-white font-bold">
                              {formatDurationSeconds(w.durationSeconds)}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {w.relatedProjectName || w.relatedTaskCode
                                ? `${w.relatedProjectName || ''}${w.relatedProjectName && w.relatedTaskCode ? ' / ' : ''}${w.relatedTaskCode || ''}`
                                : 'Unassociated'}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">{w.closeReason || '—'}</TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                            No Break or Idle sessions recorded.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </Card>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
