"use client";

import React, { useMemo, useState } from 'react';
import { Package } from 'lucide-react';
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
import type { BatchUtilizationItem, BatchUtilizationResponse } from '@/types/resourceReports';

interface Props {
  data: BatchUtilizationResponse;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}

export function BatchUtilizationView({ data, onPageChange, onPageSizeChange }: Props) {
  const [sortKey, setSortKey] = useState<string>('batchNo');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const g = data.grandTotal;

  const handleSort = (key: string) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir(['batchNo', 'batchName', 'projectCode', 'department', 'completionStatus'].includes(key) ? 'asc' : 'desc');
    }
  };

  const sortedItems = useMemo<BatchUtilizationItem[]>(() => {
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

  return (
    <div className="space-y-5">
      <ReportWindowBanner scope={data.scope} extraNote={data.batchSourceNote} />

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-muted-foreground">Total Batches</p>
          <p className="text-2xl font-headline text-white mt-1">{fmtInt(g.totalBatches)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-muted-foreground">Total Shots</p>
          <p className="text-2xl font-headline text-white mt-1">{fmtInt(g.totalShots)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-emerald-400">Tasks Done / Total</p>
          <p className="text-xl font-headline text-white mt-1">
            {fmtInt(g.completedTasks)} / {fmtInt(g.totalTasks)}
          </p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-muted-foreground">Estimated Bid</p>
          <p className="text-2xl font-headline text-white mt-1">{fmtNum(g.estimatedBid)}</p>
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
      </div>

      {/* Batch Table */}
      <Card className="bg-card/85 border-sidebar-border shadow-xl">
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <div className="flex items-center gap-2">
            <Package className="w-4 h-4 text-crimson" />
            <CardTitle className="text-base text-white">Production Batch Utilization</CardTitle>
          </div>
          <span className="text-xs text-muted-foreground">Showing {data.items?.length || 0} batches on this page</span>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-md border border-sidebar-border/60">
            <table className="w-full text-xs">
              <thead className="bg-sidebar/90 border-b border-sidebar-border">
                <tr>
                  <SortableTh label="Batch No" sortKey="batchNo" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Batch Name / Code" sortKey="batchName" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Project / Show" sortKey="projectCode" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Department" sortKey="department" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Artists" sortKey="artist" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Shots" sortKey="totalShots" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Tasks (Done/All)" sortKey="completedTasks" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Est. Bid" sortKey="estimatedBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Assigned Bid" sortKey="assignedBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Utilized Bid" sortKey="utilizedBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Remaining Bid" sortKey="remainingBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Util %" sortKey="utilizationPct" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Completion" sortKey="completionStatus" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="center" />
                </tr>
              </thead>
              <tbody className="divide-y divide-sidebar-border/40">
                {sortedItems.map((b) => (
                  <tr key={`${b.importBatchId}-${b.batchCode || 'none'}-${b.projectId}`} className="hover:bg-sidebar/35">
                    <td className="px-3 py-2.5 font-mono font-semibold text-white">{b.batchNo}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-white">{b.batchName}</div>
                      {b.batchCode && <div className="text-[10px] font-mono text-muted-foreground">Code: {b.batchCode}</div>}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="font-mono font-semibold text-zinc-100">{b.projectCode}</span>
                      <span className="text-muted-foreground ml-1 text-[11px]">— {b.projectName}</span>
                    </td>
                    <td className="px-3 py-2.5 text-zinc-200">{b.department}</td>
                    <td className="px-3 py-2.5 text-zinc-300 max-w-[200px] truncate" title={b.artist}>
                      {b.artist}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">{fmtInt(b.totalShots)}</td>
                    <td className="px-3 py-2.5 text-right font-mono text-zinc-200">
                      {b.completedTasks} / {b.totalTasks}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">{fmtNum(b.estimatedBid)}</td>
                    <td className="px-3 py-2.5 text-right font-mono text-blue-300">{fmtNum(b.assignedBid)}</td>
                    <td className="px-3 py-2.5 text-right font-mono text-crimson font-semibold">{fmtNum(b.utilizedBid)}</td>
                    <td className="px-3 py-2.5 text-right">
                      <RemainingBidCell value={b.remainingBid} />
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-sky-300">{fmtPct(b.utilizationPct)}</td>
                    <td className="px-3 py-2.5 text-center space-y-1">
                      <Badge
                        variant="outline"
                        className={
                          b.completionStatus === 'Completed'
                            ? 'bg-emerald-950/50 border-emerald-700/60 text-emerald-300 text-[10px]'
                            : b.completionStatus === 'In Progress'
                            ? 'bg-blue-950/50 border-blue-700/60 text-blue-300 text-[10px]'
                            : 'border-sidebar-border text-zinc-300 text-[10px]'
                        }
                      >
                        {b.completionStatus} {b.completionPct !== null ? `(${fmtPct(b.completionPct)})` : ''}
                      </Badge>
                      {b.isOverUtilized && (
                        <div>
                          <OverUtilIndicator isOverUtilized />
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-sidebar border-t-2 border-crimson/60 font-bold text-white">
                <tr>
                  <td className="px-3 py-3 uppercase">GRAND TOTAL</td>
                  <td className="px-3 py-3 text-muted-foreground">{fmtInt(g.totalBatches)} Batches</td>
                  <td className="px-3 py-3" />
                  <td className="px-3 py-3" />
                  <td className="px-3 py-3" />
                  <td className="px-3 py-3 text-right font-mono">{fmtInt(g.totalShots)}</td>
                  <td className="px-3 py-3 text-right font-mono">
                    {fmtInt(g.completedTasks)} / {fmtInt(g.totalTasks)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono">{fmtNum(g.estimatedBid)}</td>
                  <td className="px-3 py-3 text-right font-mono text-blue-300">{fmtNum(g.assignedBid)}</td>
                  <td className="px-3 py-3 text-right font-mono text-crimson">{fmtNum(g.utilizedBid)}</td>
                  <td className="px-3 py-3 text-right">
                    <RemainingBidCell value={g.remainingBid} />
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-sky-300">{fmtPct(g.utilizationPct)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>

          <ServerPaginationBar
            pagination={data.pagination}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
            itemLabel="batches"
          />
        </CardContent>
      </Card>
    </div>
  );
}
