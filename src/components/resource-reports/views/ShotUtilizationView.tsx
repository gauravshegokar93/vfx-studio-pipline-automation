"use client";

import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Clapperboard } from 'lucide-react';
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
import type { ShotUtilizationItem, ShotUtilizationResponse } from '@/types/resourceReports';

interface Props {
  data: ShotUtilizationResponse;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}

export function ShotUtilizationView({ data, onPageChange, onPageSizeChange }: Props) {
  const [expandedShots, setExpandedShots] = useState<Record<number, boolean>>({});
  const [sortKey, setSortKey] = useState<string>('shotCode');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const g = data.grandTotal;

  const handleSort = (key: string) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir(['projectCode', 'sequenceCode', 'shotCode', 'department'].includes(key) ? 'asc' : 'desc');
    }
  };

  const sortedItems = useMemo<ShotUtilizationItem[]>(() => {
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

  const toggleShot = (shotId: number) => {
    setExpandedShots((prev) => ({ ...prev, [shotId]: !prev[shotId] }));
  };

  return (
    <div className="space-y-5">
      <ReportWindowBanner
        scope={data.scope}
        extraNote="Click any Shot row to inspect individual Task-level Show Bids, Assigned Bid, Utilized Bid, and Artist attribution (multi-artist assignments are never multiplied)."
      />

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-muted-foreground">Total Shots</p>
          <p className="text-2xl font-headline text-white mt-1">{fmtInt(g.totalShots)}</p>
          <p className="text-[11px] text-muted-foreground">{fmtInt(g.totalTasks)} Tasks</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-muted-foreground">Show Bids</p>
          <p className="text-2xl font-headline text-white mt-1">{fmtNum(g.showBids)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-blue-400">Assigned Bid</p>
          <p className="text-2xl font-headline text-blue-400 mt-1">{fmtNum(g.assignedBid)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-crimson">Utilized Bid</p>
          <p className="text-2xl font-headline text-crimson mt-1">{fmtNum(g.utilizedBid)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-emerald-400">Remaining Bid</p>
          <p className={`text-2xl font-headline mt-1 ${g.remainingBid < 0 ? 'text-red-400' : 'text-emerald-400'}`}>
            {fmtNum(g.remainingBid)}
          </p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-sky-400">Utilization %</p>
          <p className="text-2xl font-headline text-sky-300 mt-1">{fmtPct(g.utilizationPct)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-red-400">Over-Utilized Shots</p>
          <p className="text-2xl font-headline text-red-400 mt-1">{fmtInt(g.overUtilizedShotsCount)}</p>
        </Card>
      </div>

      {/* Shot Table */}
      <Card className="bg-card/85 border-sidebar-border shadow-xl">
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <div className="flex items-center gap-2">
            <Clapperboard className="w-4 h-4 text-crimson" />
            <CardTitle className="text-base text-white">Shot-wise Bid &amp; Task Drill-Down</CardTitle>
          </div>
          <span className="text-xs text-muted-foreground">Showing {data.items?.length || 0} shots on this page</span>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-md border border-sidebar-border/60">
            <table className="w-full text-xs">
              <thead className="bg-sidebar/90 border-b border-sidebar-border">
                <tr>
                  <th className="w-8 px-2" />
                  <SortableTh label="Project" sortKey="projectCode" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Sequence" sortKey="sequenceCode" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Shot Code" sortKey="shotCode" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Department" sortKey="department" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Assigned Artist" sortKey="assignedArtist" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Show Bids" sortKey="showBids" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Assigned Bid" sortKey="assignedBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Utilized Bid" sortKey="utilizedBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Remaining Bid" sortKey="remainingBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Util %" sortKey="utilizationPct" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Task Status" sortKey="taskStatus" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                </tr>
              </thead>
              <tbody className="divide-y divide-sidebar-border/40">
                {sortedItems.map((shot) => {
                  const isOpen = !!expandedShots[shot.shotId];
                  return (
                    <React.Fragment key={shot.shotId}>
                      <tr className="hover:bg-sidebar/35 cursor-pointer" onClick={() => toggleShot(shot.shotId)}>
                        <td className="px-2 py-2.5 text-muted-foreground">
                          {isOpen ? <ChevronDown className="w-4 h-4 text-crimson" /> : <ChevronRight className="w-4 h-4" />}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-semibold text-white">{shot.projectCode}</td>
                        <td className="px-3 py-2.5 font-mono text-zinc-300">{shot.sequenceCode}</td>
                        <td className="px-3 py-2.5">
                          <span className="font-mono font-semibold text-white">{shot.shotCode}</span>
                          <span className="ml-1.5 text-[10px] text-muted-foreground">({shot.taskCount} tasks)</span>
                        </td>
                        <td className="px-3 py-2.5 text-zinc-200">{shot.department}</td>
                        <td className="px-3 py-2.5 text-zinc-300 max-w-[220px] truncate" title={shot.assignedArtist}>
                          {shot.assignedArtist}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-zinc-200">{fmtNum(shot.showBids)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-blue-300">{fmtNum(shot.assignedBid)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-crimson">{fmtNum(shot.utilizedBid)}</td>
                        <td className="px-3 py-2.5 text-right">
                          <RemainingBidCell value={shot.remainingBid} />
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-sky-300">{fmtPct(shot.utilizationPct)}</td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <Badge variant="outline" className="border-sidebar-border text-[10px] text-zinc-200">
                              {shot.taskStatus}
                            </Badge>
                            {shot.isOverUtilized && <OverUtilIndicator isOverUtilized />}
                          </div>
                        </td>
                      </tr>

                      {/* Task-level Drill-Down */}
                      {isOpen && (
                        <tr className="bg-sidebar/40">
                          <td colSpan={12} className="px-6 py-3">
                            <div className="rounded border border-sidebar-border/60 bg-background/40 overflow-x-auto">
                              <table className="w-full text-[11px]">
                                <thead className="bg-sidebar/80 text-muted-foreground uppercase border-b border-sidebar-border/50">
                                  <tr>
                                    <th className="px-3 py-1.5 text-left">Task Code</th>
                                    <th className="px-3 py-1.5 text-left">Task Name</th>
                                    <th className="px-3 py-1.5 text-left">Department</th>
                                    <th className="px-3 py-1.5 text-left">Assigned Artist</th>
                                    <th className="px-3 py-1.5 text-right">Show Bid</th>
                                    <th className="px-3 py-1.5 text-right">Assigned Bid</th>
                                    <th className="px-3 py-1.5 text-right">Utilized Bid</th>
                                    <th className="px-3 py-1.5 text-right">Remaining Bid</th>
                                    <th className="px-3 py-1.5 text-right">Util %</th>
                                    <th className="px-3 py-1.5 text-left">Status</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-sidebar-border/30">
                                  {shot.tasks.map((t) => (
                                    <tr key={t.taskId} className="hover:bg-sidebar/20">
                                      <td className="px-3 py-1.5 font-mono text-white">{t.taskCode}</td>
                                      <td className="px-3 py-1.5 text-zinc-300">{t.taskName}</td>
                                      <td className="px-3 py-1.5 text-zinc-200">{t.departmentName}</td>
                                      <td className="px-3 py-1.5 text-zinc-300">{t.assignedArtist}</td>
                                      <td className="px-3 py-1.5 text-right font-mono">{fmtNum(t.showBid)}</td>
                                      <td className="px-3 py-1.5 text-right font-mono text-blue-300">{fmtNum(t.assignedBid)}</td>
                                      <td className="px-3 py-1.5 text-right font-mono text-crimson">{fmtNum(t.utilizedBid)}</td>
                                      <td className="px-3 py-1.5 text-right">
                                        <RemainingBidCell value={t.remainingBid} />
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono">{fmtPct(t.utilizationPct)}</td>
                                      <td className="px-3 py-1.5">
                                        <Badge variant="outline" className="border-sidebar-border text-[10px]">
                                          {t.taskStatus}
                                        </Badge>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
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
                  <td className="px-3 py-3">—</td>
                  <td className="px-3 py-3 font-mono">{fmtInt(g.totalShots)} Shots ({fmtInt(g.totalTasks)} Tasks)</td>
                  <td className="px-3 py-3" />
                  <td className="px-3 py-3" />
                  <td className="px-3 py-3 text-right font-mono">{fmtNum(g.showBids)}</td>
                  <td className="px-3 py-3 text-right font-mono text-blue-300">{fmtNum(g.assignedBid)}</td>
                  <td className="px-3 py-3 text-right font-mono text-crimson">{fmtNum(g.utilizedBid)}</td>
                  <td className="px-3 py-3 text-right">
                    <RemainingBidCell value={g.remainingBid} />
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-sky-300">{fmtPct(g.utilizationPct)}</td>
                  <td className="px-3 py-3 text-xs text-red-300">Over-Utilized: {fmtInt(g.overUtilizedShotsCount)}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          <ServerPaginationBar
            pagination={data.pagination}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
            itemLabel="shots"
          />
        </CardContent>
      </Card>
    </div>
  );
}
