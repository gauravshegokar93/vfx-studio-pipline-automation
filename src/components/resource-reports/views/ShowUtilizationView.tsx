"use client";

import React, { useMemo, useState } from 'react';
import { Briefcase, ChevronDown, ChevronRight, Coffee, PauseCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  OverUtilIndicator,
  RemainingBidCell,
  ReportWindowBanner,
  ServerPaginationBar,
  SortableTh,
  fmtInt,
  fmtNum,
  fmtPct,
} from '../ResourceReportUtils';
import type { ShowUtilizationItem, ShowUtilizationResponse } from '@/types/resourceReports';

interface Props {
  data: ShowUtilizationResponse;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}

type DrillTab = 'departments' | 'artists' | 'sequences' | 'shots';

export function ShowUtilizationView({ data, onPageChange, onPageSizeChange }: Props) {
  const [expandedShows, setExpandedShows] = useState<Record<number, boolean>>({});
  const [showTab, setShowTab] = useState<Record<number, DrillTab>>({});
  const [expandedShowShots, setExpandedShowShots] = useState<Record<number, boolean>>({});
  const [selectedSeqByShow, setSelectedSeqByShow] = useState<Record<number, number | null>>({});
  const [selectedDeptByShow, setSelectedDeptByShow] = useState<Record<number, string | null>>({});
  const [sortKey, setSortKey] = useState<string>('projectCode');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const g = data.grandTotal;

  const handleSort = (key: string) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir(['projectCode', 'projectName', 'projectStatus'].includes(key) ? 'asc' : 'desc');
    }
  };

  const sortedItems = useMemo<ShowUtilizationItem[]>(() => {
    const arr = [...(data.items || [])];
    arr.sort((a: any, b: any) => {
      const factor = sortDir === 'asc' ? 1 : -1;
      const av = a[sortKey];
      const bv = b[sortKey];
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * factor;
      return String(av).localeCompare(String(bv)) * factor;
    });
    return arr;
  }, [data.items, sortKey, sortDir]);

  const toggleShow = (projectId: number) =>
    setExpandedShows((prev) => ({ ...prev, [projectId]: !prev[projectId] }));

  const activeDrillTab = (projectId: number): DrillTab => showTab[projectId] || 'departments';

  return (
    <div className="space-y-5">
      <ReportWindowBanner
        windowMeta={data.window}
        scope={data.scope}
        rolePopulation={data.rolePopulation}
        extraNote="Click any Show row to drill down cleanly through: Show → Department → Artist → Sequence → Shot → Task."
      />

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-muted-foreground">Total Shows</p>
          <p className="text-2xl font-headline text-white mt-1">{fmtInt(g.totalShows)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-muted-foreground">Show Bids</p>
          <p className="text-2xl font-headline text-white mt-1">{fmtNum(g.totalShowBids)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-blue-400">Assigned Bid</p>
          <p className="text-2xl font-headline text-blue-400 mt-1">{fmtNum(g.totalAssignedBid)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-crimson">Utilized Bid</p>
          <p className="text-2xl font-headline text-crimson mt-1">{fmtNum(g.totalUtilizedBid)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-emerald-400">Remaining Bid</p>
          <p className={`text-2xl font-headline mt-1 ${g.totalRemainingBid < 0 ? 'text-red-400' : 'text-emerald-400'}`}>
            {fmtNum(g.totalRemainingBid)}
          </p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-sky-400">Bid Util %</p>
          <p className="text-2xl font-headline text-sky-300 mt-1">{fmtPct(g.bidUtilizationPct)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-emerald-400">Tasks Done / WIP</p>
          <p className="text-lg font-headline text-white mt-1">
            {fmtInt(g.completedTasksCount)} / {fmtInt(g.wipTasksCount)}
          </p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-red-400">Over-Util Shots</p>
          <p className="text-2xl font-headline text-red-400 mt-1">{fmtInt(g.overUtilizedShotsCount)}</p>
        </Card>
      </div>

      {/* Show Table */}
      <Card className="bg-card/85 border-sidebar-border shadow-xl">
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <div className="flex items-center gap-2">
            <Briefcase className="w-4 h-4 text-crimson" />
            <CardTitle className="text-base text-white">Show-wise Resource Utilization &amp; Multi-Level Drill-Down</CardTitle>
          </div>
          <span className="text-xs text-muted-foreground">Expand a Show row for Dept / Artist / Sequence / Shot / Task hierarchy</span>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-md border border-sidebar-border/60">
            <table className="w-full text-xs">
              <thead className="bg-sidebar/90 border-b border-sidebar-border">
                <tr>
                  <th className="w-8 px-2" />
                  <SortableTh label="Show Code" sortKey="projectCode" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Project / Show" sortKey="projectName" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Status" sortKey="projectStatus" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Artists" sortKey="totalArtistsAssigned" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Daily Avail" sortKey="totalDailyAvailabilityBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Show Bids" sortKey="totalShowBids" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Assigned Bid" sortKey="totalAssignedBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Utilized Bid" sortKey="totalUtilizedBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Remaining Bid" sortKey="totalRemainingBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Util %" sortKey="bidUtilizationPct" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Done / WIP" sortKey="completedTasksCount" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Over/Under Shots" sortKey="overUtilizedShotsCount" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                </tr>
              </thead>
              <tbody className="divide-y divide-sidebar-border/40">
                {sortedItems.map((sh) => {
                  const isOpen = !!expandedShows[sh.projectId];
                  const tab = activeDrillTab(sh.projectId);
                  const seqFilter = selectedSeqByShow[sh.projectId] ?? null;
                  const deptFilter = selectedDeptByShow[sh.projectId] ?? null;

                  const filteredArtists = deptFilter
                    ? sh.artistUtilization.filter((a) => a.departmentName === deptFilter)
                    : sh.artistUtilization;

                  const filteredShots = sh.shotUtilization.filter((shot) => {
                    if (seqFilter && shot.sequenceId !== seqFilter) return false;
                    if (deptFilter && !shot.tasks.some((t) => t.departmentName === deptFilter)) return false;
                    return true;
                  });

                  return (
                    <React.Fragment key={sh.projectId}>
                      <tr className="hover:bg-sidebar/35 cursor-pointer" onClick={() => toggleShow(sh.projectId)}>
                        <td className="px-2 py-2.5 text-muted-foreground">
                          {isOpen ? <ChevronDown className="w-4 h-4 text-crimson" /> : <ChevronRight className="w-4 h-4" />}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-bold text-white">{sh.projectCode}</td>
                        <td className="px-3 py-2.5 text-zinc-200">{sh.projectName}</td>
                        <td className="px-3 py-2.5">
                          <Badge variant="outline" className="border-sidebar-border text-[10px]">
                            {sh.projectStatus}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono">{fmtInt(sh.totalArtistsAssigned)}</td>
                        <td className="px-3 py-2.5 text-right font-mono">{fmtNum(sh.totalDailyAvailabilityBid)}</td>
                        <td className="px-3 py-2.5 text-right font-mono">{fmtNum(sh.totalShowBids)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-blue-300">{fmtNum(sh.totalAssignedBid)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-crimson font-semibold">{fmtNum(sh.totalUtilizedBid)}</td>
                        <td className="px-3 py-2.5 text-right">
                          <RemainingBidCell value={sh.totalRemainingBid} />
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-sky-300">{fmtPct(sh.bidUtilizationPct)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-zinc-200">
                          {sh.completedTasksCount} / {sh.wipTasksCount}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono">
                          <span className="text-red-300">{sh.overUtilizedShotsCount}</span>
                          {' / '}
                          <span className="text-emerald-300">{sh.underUtilizedShotsCount}</span>
                        </td>
                      </tr>

                      {isOpen && (
                        <tr className="bg-sidebar/40">
                          <td colSpan={13} className="px-6 py-4 space-y-3">
                            {/* Show Drill-Down Bar */}
                            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-sidebar-border/50 pb-2.5">
                              <div className="inline-flex rounded-md bg-background/60 border border-sidebar-border p-0.5 text-xs">
                                {(
                                  [
                                    { id: 'departments', label: `Departments (${sh.departmentUtilization.length})` },
                                    { id: 'artists', label: `Artists (${filteredArtists.length})` },
                                    { id: 'sequences', label: `Sequences (${sh.sequenceUtilization.length})` },
                                    { id: 'shots', label: `Shots & Tasks (${filteredShots.length})` },
                                  ] as Array<{ id: DrillTab; label: string }>
                                ).map((t) => (
                                  <button
                                    key={t.id}
                                    type="button"
                                    onClick={() => setShowTab((p) => ({ ...p, [sh.projectId]: t.id }))}
                                    className={`px-3 py-1 rounded font-semibold ${
                                      tab === t.id ? 'bg-crimson text-white' : 'text-muted-foreground hover:text-white'
                                    }`}
                                  >
                                    {t.label}
                                  </button>
                                ))}
                              </div>

                              <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                                {deptFilter && (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedDeptByShow((p) => ({ ...p, [sh.projectId]: null }))}
                                    className="px-2 py-0.5 rounded bg-crimson/20 text-crimson border border-crimson/40"
                                  >
                                    Dept: {deptFilter} ×
                                  </button>
                                )}
                                {seqFilter && (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedSeqByShow((p) => ({ ...p, [sh.projectId]: null }))}
                                    className="px-2 py-0.5 rounded bg-blue-950/60 text-blue-300 border border-blue-700/50"
                                  >
                                    Sequence Filtered ×
                                  </button>
                                )}
                                <span className="inline-flex items-center gap-1">
                                  <Coffee className="w-3 h-3 text-sky-400" /> Break: {fmtNum(sh.breakHours)}h
                                </span>
                                <span className="inline-flex items-center gap-1">
                                  <PauseCircle className="w-3 h-3 text-orange-400" /> Idle: {fmtNum(sh.idleHours)}h
                                </span>
                                <span>Unassigned Tasks: {sh.unassignedTasksCount}</span>
                              </div>
                            </div>

                            {/* 1. Departments */}
                            {tab === 'departments' && (
                              <div className="overflow-x-auto rounded border border-sidebar-border/60 bg-background/40">
                                <table className="w-full text-[11px]">
                                  <thead className="bg-sidebar/80 uppercase text-muted-foreground border-b border-sidebar-border/40">
                                    <tr>
                                      <th className="px-3 py-2 text-left">Department (Click to scope Artists/Shots)</th>
                                      <th className="px-3 py-2 text-right">Show Bids</th>
                                      <th className="px-3 py-2 text-right">Assigned Bid</th>
                                      <th className="px-3 py-2 text-right">Utilized Bid</th>
                                      <th className="px-3 py-2 text-right">Remaining Bid</th>
                                      <th className="px-3 py-2 text-right">Completed</th>
                                      <th className="px-3 py-2 text-right">WIP</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-sidebar-border/30">
                                    {sh.departmentUtilization.map((d) => (
                                      <tr
                                        key={d.departmentName}
                                        className="hover:bg-sidebar/30 cursor-pointer"
                                        onClick={() => {
                                          setSelectedDeptByShow((p) => ({ ...p, [sh.projectId]: d.departmentName }));
                                          setShowTab((p) => ({ ...p, [sh.projectId]: 'artists' }));
                                        }}
                                      >
                                        <td className="px-3 py-2 font-semibold text-white">{d.departmentName}</td>
                                        <td className="px-3 py-2 text-right font-mono">{fmtNum(d.showBids)}</td>
                                        <td className="px-3 py-2 text-right font-mono text-blue-300">{fmtNum(d.assignedBid)}</td>
                                        <td className="px-3 py-2 text-right font-mono text-crimson">{fmtNum(d.utilizedBid)}</td>
                                        <td className="px-3 py-2 text-right">
                                          <RemainingBidCell value={d.remainingBid} />
                                        </td>
                                        <td className="px-3 py-2 text-right font-mono text-emerald-300">{d.completedTasksCount}</td>
                                        <td className="px-3 py-2 text-right font-mono text-amber-300">{d.wipTasksCount}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}

                            {/* 2. Artists */}
                            {tab === 'artists' && (
                              <div className="overflow-x-auto rounded border border-sidebar-border/60 bg-background/40">
                                <table className="w-full text-[11px]">
                                  <thead className="bg-sidebar/80 uppercase text-muted-foreground border-b border-sidebar-border/40">
                                    <tr>
                                      <th className="px-3 py-2 text-left">Artist</th>
                                      <th className="px-3 py-2 text-left">Emp Code</th>
                                      <th className="px-3 py-2 text-left">Department</th>
                                      <th className="px-3 py-2 text-right">Tasks</th>
                                      <th className="px-3 py-2 text-right">Daily Avail</th>
                                      <th className="px-3 py-2 text-right">Assigned Bid</th>
                                      <th className="px-3 py-2 text-right">Utilized Bid</th>
                                      <th className="px-3 py-2 text-right">Remaining Bid</th>
                                      <th className="px-3 py-2 text-center">Status</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-sidebar-border/30">
                                    {filteredArtists.map((a) => (
                                      <tr key={a.artistId} className="hover:bg-sidebar/25">
                                        <td className="px-3 py-2 font-semibold text-white">{a.artistName}</td>
                                        <td className="px-3 py-2 font-mono text-muted-foreground">{a.employeeCode}</td>
                                        <td className="px-3 py-2 text-zinc-200">{a.departmentName}</td>
                                        <td className="px-3 py-2 text-right font-mono">{a.assignedTasksCount}</td>
                                        <td className="px-3 py-2 text-right font-mono">{fmtNum(a.dailyAvailabilityBid)}</td>
                                        <td className="px-3 py-2 text-right font-mono text-blue-300">{fmtNum(a.assignedBid)}</td>
                                        <td className="px-3 py-2 text-right font-mono text-crimson">{fmtNum(a.utilizedBid)}</td>
                                        <td className="px-3 py-2 text-right">
                                          <RemainingBidCell value={a.remainingBid} />
                                        </td>
                                        <td className="px-3 py-2 text-center">
                                          <OverUtilIndicator isOverUtilized={a.isOverUtilized} />
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}

                            {/* 3. Sequences */}
                            {tab === 'sequences' && (
                              <div className="overflow-x-auto rounded border border-sidebar-border/60 bg-background/40">
                                <table className="w-full text-[11px]">
                                  <thead className="bg-sidebar/80 uppercase text-muted-foreground border-b border-sidebar-border/40">
                                    <tr>
                                      <th className="px-3 py-2 text-left">Sequence (Click to inspect Shots)</th>
                                      <th className="px-3 py-2 text-right">Shots</th>
                                      <th className="px-3 py-2 text-right">Show Bids</th>
                                      <th className="px-3 py-2 text-right">Assigned Bid</th>
                                      <th className="px-3 py-2 text-right">Utilized Bid</th>
                                      <th className="px-3 py-2 text-right">Remaining Bid</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-sidebar-border/30">
                                    {sh.sequenceUtilization.map((sq) => (
                                      <tr
                                        key={sq.sequenceId}
                                        className="hover:bg-sidebar/30 cursor-pointer"
                                        onClick={() => {
                                          setSelectedSeqByShow((p) => ({ ...p, [sh.projectId]: sq.sequenceId }));
                                          setShowTab((p) => ({ ...p, [sh.projectId]: 'shots' }));
                                        }}
                                      >
                                        <td className="px-3 py-2 font-mono font-semibold text-white">{sq.sequenceCode}</td>
                                        <td className="px-3 py-2 text-right font-mono">{sq.totalShots}</td>
                                        <td className="px-3 py-2 text-right font-mono">{fmtNum(sq.showBids)}</td>
                                        <td className="px-3 py-2 text-right font-mono text-blue-300">{fmtNum(sq.assignedBid)}</td>
                                        <td className="px-3 py-2 text-right font-mono text-crimson">{fmtNum(sq.utilizedBid)}</td>
                                        <td className="px-3 py-2 text-right">
                                          <RemainingBidCell value={sq.remainingBid} />
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}

                            {/* 4. Shots -> Tasks */}
                            {tab === 'shots' && (
                              <div className="overflow-x-auto rounded border border-sidebar-border/60 bg-background/40">
                                <table className="w-full text-[11px]">
                                  <thead className="bg-sidebar/80 uppercase text-muted-foreground border-b border-sidebar-border/40">
                                    <tr>
                                      <th className="w-7 px-2" />
                                      <th className="px-3 py-2 text-left">Sequence</th>
                                      <th className="px-3 py-2 text-left">Shot (Click to expand Tasks)</th>
                                      <th className="px-3 py-2 text-right">Show Bids</th>
                                      <th className="px-3 py-2 text-right">Assigned Bid</th>
                                      <th className="px-3 py-2 text-right">Utilized Bid</th>
                                      <th className="px-3 py-2 text-right">Remaining Bid</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-sidebar-border/30">
                                    {filteredShots.slice(0, 150).map((shot) => {
                                      const shotOpen = !!expandedShowShots[shot.shotId];
                                      return (
                                        <React.Fragment key={shot.shotId}>
                                          <tr
                                            className="hover:bg-sidebar/30 cursor-pointer"
                                            onClick={() =>
                                              setExpandedShowShots((p) => ({ ...p, [shot.shotId]: !p[shot.shotId] }))
                                            }
                                          >
                                            <td className="px-2 py-2 text-muted-foreground">
                                              {shotOpen ? <ChevronDown className="w-3.5 h-3.5 text-crimson" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                            </td>
                                            <td className="px-3 py-2 font-mono text-zinc-300">{shot.sequenceCode}</td>
                                            <td className="px-3 py-2 font-mono font-semibold text-white">
                                              {shot.shotCode}{' '}
                                              <span className="text-[10px] text-muted-foreground">({shot.tasks.length} tasks)</span>
                                            </td>
                                            <td className="px-3 py-2 text-right font-mono">{fmtNum(shot.showBids)}</td>
                                            <td className="px-3 py-2 text-right font-mono text-blue-300">{fmtNum(shot.assignedBid)}</td>
                                            <td className="px-3 py-2 text-right font-mono text-crimson">{fmtNum(shot.utilizedBid)}</td>
                                            <td className="px-3 py-2 text-right">
                                              <RemainingBidCell value={shot.remainingBid} />
                                            </td>
                                          </tr>

                                          {shotOpen && (
                                            <tr className="bg-sidebar/25">
                                              <td colSpan={7} className="px-6 py-2">
                                                <table className="w-full text-[11px] border border-sidebar-border/40 rounded">
                                                  <thead className="bg-sidebar/70 text-muted-foreground uppercase">
                                                    <tr>
                                                      <th className="px-2 py-1 text-left">Task Code</th>
                                                      <th className="px-2 py-1 text-left">Name</th>
                                                      <th className="px-2 py-1 text-left">Department</th>
                                                      <th className="px-2 py-1 text-right">Est Bid</th>
                                                      <th className="px-2 py-1 text-right">Assigned</th>
                                                      <th className="px-2 py-1 text-right">Utilized</th>
                                                      <th className="px-2 py-1 text-right">Remaining</th>
                                                      <th className="px-2 py-1 text-left">Status</th>
                                                    </tr>
                                                  </thead>
                                                  <tbody className="divide-y divide-sidebar-border/20">
                                                    {shot.tasks.map((t) => (
                                                      <tr key={t.taskId}>
                                                        <td className="px-2 py-1 font-mono text-white">{t.taskCode}</td>
                                                        <td className="px-2 py-1 text-zinc-300">{t.taskName}</td>
                                                        <td className="px-2 py-1 text-zinc-200">{t.departmentName}</td>
                                                        <td className="px-2 py-1 text-right font-mono">{fmtNum(t.estimatedBid)}</td>
                                                        <td className="px-2 py-1 text-right font-mono text-blue-300">{fmtNum(t.assignedBid)}</td>
                                                        <td className="px-2 py-1 text-right font-mono text-crimson">{fmtNum(t.utilizedBid)}</td>
                                                        <td className="px-2 py-1 text-right">
                                                          <RemainingBidCell value={t.remainingBid} />
                                                        </td>
                                                        <td className="px-2 py-1">
                                                          <Badge variant="outline" className="border-sidebar-border text-[9px]">
                                                            {t.taskStatus}
                                                          </Badge>
                                                        </td>
                                                      </tr>
                                                    ))}
                                                  </tbody>
                                                </table>
                                              </td>
                                            </tr>
                                          )}
                                        </React.Fragment>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
              <tfoot className="bg-sidebar border-t-2 border-crimson/60 font-bold text-white">
                <tr>
                  <td />
                  <td className="px-3 py-3 uppercase">GRAND TOTAL</td>
                  <td className="px-3 py-3 text-muted-foreground">{fmtInt(g.totalShows)} Shows</td>
                  <td className="px-3 py-3" />
                  <td className="px-3 py-3" />
                  <td className="px-3 py-3" />
                  <td className="px-3 py-3 text-right font-mono">{fmtNum(g.totalShowBids)}</td>
                  <td className="px-3 py-3 text-right font-mono text-blue-300">{fmtNum(g.totalAssignedBid)}</td>
                  <td className="px-3 py-3 text-right font-mono text-crimson">{fmtNum(g.totalUtilizedBid)}</td>
                  <td className="px-3 py-3 text-right">
                    <RemainingBidCell value={g.totalRemainingBid} />
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-sky-300">{fmtPct(g.bidUtilizationPct)}</td>
                  <td className="px-3 py-3 text-right font-mono">
                    {fmtInt(g.completedTasksCount)} / {fmtInt(g.wipTasksCount)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-red-300">{fmtInt(g.overUtilizedShotsCount)}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          <ServerPaginationBar
            pagination={data.pagination}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
            itemLabel="shows"
          />
        </CardContent>
      </Card>
    </div>
  );
}
