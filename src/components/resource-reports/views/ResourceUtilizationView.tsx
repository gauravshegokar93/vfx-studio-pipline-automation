"use client";

import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Coffee, Layers, PauseCircle, CalendarOff } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import type { ResourceUtilizationDeptGroup, ResourceUtilizationItem, ResourceUtilizationResponse } from '@/types/resourceReports';

interface Props {
  data: ResourceUtilizationResponse;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}

function compareValues(a: any, b: any, dir: 'asc' | 'desc') {
  const factor = dir === 'asc' ? 1 : -1;
  if (typeof a === 'number' || typeof b === 'number') {
    return ((Number(a ?? -Infinity) - Number(b ?? -Infinity)) || 0) * factor;
  }
  return String(a ?? '').localeCompare(String(b ?? '')) * factor;
}

export function ResourceUtilizationView({ data, onPageChange, onPageSizeChange }: Props) {
  const [viewMode, setViewMode] = useState<'grouped' | 'flat'>('grouped');
  const [expandedDepts, setExpandedDepts] = useState<Record<string, boolean>>({});
  const [sortKey, setSortKey] = useState<string>('departmentName');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const g = data.grandTotal;

  const isDeptExpanded = (deptName: string) => expandedDepts[deptName] !== false; // default expanded

  const toggleDept = (deptName: string) => {
    setExpandedDepts((prev) => ({
      ...prev,
      [deptName]: prev[deptName] === false ? true : false,
    }));
  };

  const setAllExpanded = (expanded: boolean) => {
    const next: Record<string, boolean> = {};
    for (const d of data.departmentSubtotals || []) {
      next[d.departmentName] = expanded;
    }
    setExpandedDepts(next);
  };

  const handleSort = (key: string) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'departmentName' || key === 'projectCode' ? 'asc' : 'desc');
    }
  };

  const sortedGroups = useMemo<ResourceUtilizationDeptGroup[]>(() => {
    const groups = [...(data.departmentSubtotals || [])];
    groups.sort((a: any, b: any) => compareValues(a[sortKey], b[sortKey], sortDir));
    return groups.map((grp) => ({
      ...grp,
      projects: [...(grp.projects || [])].sort((a: any, b: any) => compareValues(a[sortKey], b[sortKey], sortDir)),
    }));
  }, [data.departmentSubtotals, sortKey, sortDir]);

  const sortedFlatItems = useMemo<ResourceUtilizationItem[]>(() => {
    return [...(data.items || [])].sort((a: any, b: any) => compareValues(a[sortKey], b[sortKey], sortDir));
  }, [data.items, sortKey, sortDir]);

  return (
    <div className="space-y-5">
      <ReportWindowBanner
        windowMeta={data.window}
        scope={data.scope}
        rolePopulation={data.rolePopulation}
        training={g.nonProductive?.training}
      />

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-muted-foreground">Daily Availability</p>
          <p className="text-2xl font-headline text-white mt-1">{fmtNum(g.totalDailyAvailabilityBid)}</p>
          <p className="text-[11px] text-muted-foreground">Bid Capacity (Mon–Sat)</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-blue-400">Assigned Bid</p>
          <p className="text-2xl font-headline text-blue-400 mt-1">{fmtNum(g.assignedBid)}</p>
          <p className="text-[11px] text-muted-foreground">Allocated Task Target</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-crimson">Utilized Bid</p>
          <p className="text-2xl font-headline text-crimson mt-1">{fmtNum(g.utilizedBid)}</p>
          <p className="text-[11px] text-muted-foreground">Productive Hours / 8</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-emerald-400">Remaining Bid</p>
          <p className={`text-2xl font-headline mt-1 ${g.remainingBid < 0 ? 'text-red-400' : 'text-emerald-400'}`}>
            {fmtNum(g.remainingBid)}
          </p>
          <p className="text-[11px] text-muted-foreground">{g.overUtilizedProjectRows} over-utilized rows</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-sky-400">Capacity Util %</p>
          <p className="text-2xl font-headline text-sky-300 mt-1">{fmtPct(g.capacityUtilizationPct)}</p>
          <p className="text-[11px] text-muted-foreground">Unused: {fmtNum(g.unusedCapacityBid)} Bid</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-purple-400">Bid Util %</p>
          <p className="text-2xl font-headline text-purple-300 mt-1">{fmtPct(g.bidUtilizationPct)}</p>
          <p className="text-[11px] text-muted-foreground">Utilized / Assigned Bid</p>
        </Card>
      </div>

      {/* Non-Productive Telemetry Strip (Strictly Separated) */}
      <div className="flex flex-wrap items-center gap-4 rounded-lg border border-sidebar-border bg-sidebar/50 px-4 py-2.5 text-xs">
        <span className="font-bold uppercase tracking-wider text-muted-foreground">Non-Productive (Excluded from Utilized Bid):</span>
        <span className="inline-flex items-center gap-1.5 text-zinc-200">
          <CalendarOff className="w-3.5 h-3.5 text-amber-400" />
          Approved Leave: <strong>{fmtInt(g.nonProductive?.approvedLeaveDays)} days</strong>
        </span>
        <span className="inline-flex items-center gap-1.5 text-zinc-200">
          <Coffee className="w-3.5 h-3.5 text-sky-400" />
          Break: <strong>{fmtNum(g.nonProductive?.breakHours)} hrs</strong>
        </span>
        <span className="inline-flex items-center gap-1.5 text-zinc-200">
          <PauseCircle className="w-3.5 h-3.5 text-orange-400" />
          Idle: <strong>{fmtNum(g.nonProductive?.idleHours)} hrs</strong>
        </span>
      </div>

      {/* Main Table Card */}
      <Card className="bg-card/85 border-sidebar-border shadow-xl">
        <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-crimson" />
            <CardTitle className="text-base text-white">Department &amp; Project Resource Utilization</CardTitle>
            <Badge variant="outline" className="border-sidebar-border text-xs text-muted-foreground">
              {data.departmentSubtotals?.length || 0} Departments
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md bg-sidebar border border-sidebar-border p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setViewMode('grouped')}
                className={`px-3 py-1 rounded font-semibold ${
                  viewMode === 'grouped' ? 'bg-crimson text-white' : 'text-muted-foreground hover:text-white'
                }`}
              >
                Grouped by Dept
              </button>
              <button
                type="button"
                onClick={() => setViewMode('flat')}
                className={`px-3 py-1 rounded font-semibold ${
                  viewMode === 'flat' ? 'bg-crimson text-white' : 'text-muted-foreground hover:text-white'
                }`}
              >
                Paginated Rows
              </button>
            </div>

            {viewMode === 'grouped' && (
              <>
                <Button variant="outline" size="sm" className="h-7 text-xs border-sidebar-border bg-sidebar" onClick={() => setAllExpanded(true)}>
                  Expand All
                </Button>
                <Button variant="outline" size="sm" className="h-7 text-xs border-sidebar-border bg-sidebar" onClick={() => setAllExpanded(false)}>
                  Collapse All
                </Button>
              </>
            )}
          </div>
        </CardHeader>

        <CardContent>
          <div className="overflow-x-auto rounded-md border border-sidebar-border/60">
            <table className="w-full text-xs">
              <thead className="bg-sidebar/90 border-b border-sidebar-border">
                <tr>
                  <SortableTh label="Department / Group" sortKey="departmentName" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Project / Show" sortKey="projectCode" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Daily Avail Bid" sortKey="totalDailyAvailabilityBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Assigned Bid" sortKey="assignedBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Utilized Bid" sortKey="utilizedBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Remaining Bid" sortKey="remainingBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Bid Util %" sortKey="bidUtilizationPct" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Cap Util %" sortKey="capacityUtilizationPct" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <th className="h-10 px-3 text-center text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Status</th>
                </tr>
              </thead>

              <tbody className="divide-y divide-sidebar-border/40">
                {viewMode === 'grouped' ? (
                  sortedGroups.map((grp) => {
                    const expanded = isDeptExpanded(grp.departmentName);
                    return (
                      <React.Fragment key={grp.departmentName}>
                        {/* Department Subtotal Row */}
                        <tr
                          onClick={() => toggleDept(grp.departmentName)}
                          className="bg-sidebar/65 hover:bg-sidebar/90 cursor-pointer font-semibold"
                        >
                          <td className="px-3 py-2.5 text-white">
                            <span className="inline-flex items-center gap-1.5">
                              {expanded ? <ChevronDown className="w-4 h-4 text-crimson" /> : <ChevronRight className="w-4 h-4 text-muted-foreground" />}
                              <span>{grp.departmentName} Subtotal</span>
                              <Badge variant="outline" className="ml-1 border-sidebar-border text-[10px] text-zinc-300">
                                {grp.eligibleArtistsCount} artists
                              </Badge>
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-muted-foreground">
                            {grp.projects.length} {grp.projects.length === 1 ? 'project' : 'projects'}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-white">{fmtNum(grp.totalDailyAvailabilityBid)}</td>
                          <td className="px-3 py-2.5 text-right font-mono text-blue-300">{fmtNum(grp.assignedBid)}</td>
                          <td className="px-3 py-2.5 text-right font-mono text-crimson">{fmtNum(grp.utilizedBid)}</td>
                          <td className="px-3 py-2.5 text-right">
                            <RemainingBidCell value={grp.remainingBid} />
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-zinc-200">{fmtPct(grp.bidUtilizationPct)}</td>
                          <td className="px-3 py-2.5 text-right font-mono text-sky-300">{fmtPct(grp.capacityUtilizationPct)}</td>
                          <td className="px-3 py-2.5 text-center">
                            <OverUtilIndicator isOverUtilized={grp.isOverUtilized} />
                          </td>
                        </tr>

                        {/* Nested Project Rows */}
                        {expanded &&
                          (grp.projects.length === 0 ? (
                            <tr className="bg-card/30 text-muted-foreground">
                              <td className="px-8 py-2 italic" colSpan={9}>
                                No project tasks or time logs recorded for this department in the selected filter window.
                              </td>
                            </tr>
                          ) : (
                            grp.projects.map((p) => (
                              <tr key={`${grp.departmentName}-${p.projectId}`} className="hover:bg-sidebar/30">
                                <td className="px-3 py-2 pl-9 text-muted-foreground">{p.departmentName}</td>
                                <td className="px-3 py-2 text-white">
                                  <span className="font-mono font-semibold text-zinc-100">{p.projectCode}</span>
                                  <span className="text-muted-foreground ml-1.5">— {p.projectName}</span>
                                </td>
                                <td className="px-3 py-2 text-right font-mono text-muted-foreground">{fmtNum(p.totalDailyAvailabilityBid)}</td>
                                <td className="px-3 py-2 text-right font-mono text-zinc-200">{fmtNum(p.assignedBid)}</td>
                                <td className="px-3 py-2 text-right font-mono text-zinc-200">{fmtNum(p.utilizedBid)}</td>
                                <td className="px-3 py-2 text-right">
                                  <RemainingBidCell value={p.remainingBid} />
                                </td>
                                <td className="px-3 py-2 text-right font-mono text-zinc-300">{fmtPct(p.bidUtilizationPct)}</td>
                                <td className="px-3 py-2 text-right font-mono text-zinc-300">{fmtPct(p.capacityUtilizationPct)}</td>
                                <td className="px-3 py-2 text-center">
                                  <OverUtilIndicator isOverUtilized={p.isOverUtilized} label={p.overUtilizationIndicator} />
                                </td>
                              </tr>
                            ))
                          ))}
                      </React.Fragment>
                    );
                  })
                ) : (
                  sortedFlatItems.map((p) => (
                    <tr key={`${p.departmentName}-${p.projectId}`} className="hover:bg-sidebar/30">
                      <td className="px-3 py-2.5 text-white font-medium">{p.departmentName}</td>
                      <td className="px-3 py-2.5 text-white">
                        <span className="font-mono font-semibold">{p.projectCode}</span>
                        <span className="text-muted-foreground ml-1.5">— {p.projectName}</span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-300">{fmtNum(p.totalDailyAvailabilityBid)}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-200">{fmtNum(p.assignedBid)}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-200">{fmtNum(p.utilizedBid)}</td>
                      <td className="px-3 py-2.5 text-right">
                        <RemainingBidCell value={p.remainingBid} />
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-300">{fmtPct(p.bidUtilizationPct)}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-300">{fmtPct(p.capacityUtilizationPct)}</td>
                      <td className="px-3 py-2.5 text-center">
                        <OverUtilIndicator isOverUtilized={p.isOverUtilized} label={p.overUtilizationIndicator} />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>

              {/* Grand Total Footer */}
              <tfoot className="bg-sidebar border-t-2 border-crimson/60 font-bold text-white">
                <tr>
                  <td className="px-3 py-3 uppercase tracking-wider">GRAND TOTAL</td>
                  <td className="px-3 py-3 text-muted-foreground">All Filtered Departments &amp; Projects</td>
                  <td className="px-3 py-3 text-right font-mono">{fmtNum(g.totalDailyAvailabilityBid)}</td>
                  <td className="px-3 py-3 text-right font-mono text-blue-300">{fmtNum(g.assignedBid)}</td>
                  <td className="px-3 py-3 text-right font-mono text-crimson">{fmtNum(g.utilizedBid)}</td>
                  <td className="px-3 py-3 text-right">
                    <RemainingBidCell value={g.remainingBid} />
                  </td>
                  <td className="px-3 py-3 text-right font-mono">{fmtPct(g.bidUtilizationPct)}</td>
                  <td className="px-3 py-3 text-right font-mono text-sky-300">{fmtPct(g.capacityUtilizationPct)}</td>
                  <td className="px-3 py-3 text-center">
                    <OverUtilIndicator isOverUtilized={g.isOverUtilized} />
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {viewMode === 'flat' && (
            <ServerPaginationBar
              pagination={data.pagination}
              onPageChange={onPageChange}
              onPageSizeChange={onPageSizeChange}
              itemLabel="department-project rows"
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
