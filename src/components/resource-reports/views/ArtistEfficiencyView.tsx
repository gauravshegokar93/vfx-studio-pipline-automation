"use client";

import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Coffee, PauseCircle, TrendingUp, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  RemainingBidCell,
  ReportWindowBanner,
  ServerPaginationBar,
  SortableTh,
  fmtInt,
  fmtNum,
  fmtPct,
} from '../ResourceReportUtils';
import type { ArtistEfficiencyItem, ArtistEfficiencyResponse } from '@/types/resourceReports';

interface Props {
  data: ArtistEfficiencyResponse;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}

export function ArtistEfficiencyView({ data, onPageChange, onPageSizeChange }: Props) {
  const [expandedArtists, setExpandedArtists] = useState<Record<number, boolean>>({});
  const [showDeptSummary, setShowDeptSummary] = useState(true);
  const [sortKey, setSortKey] = useState<string>('artistName');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const g = data.grandTotal;

  const handleSort = (key: string) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir(key === 'artistName' || key === 'departmentName' || key === 'leadName' ? 'asc' : 'desc');
    }
  };

  const sortedItems = useMemo<ArtistEfficiencyItem[]>(() => {
    const arr = [...(data.items || [])];
    arr.sort((a: any, b: any) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      const factor = sortDir === 'asc' ? 1 : -1;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * factor;
      return String(av).localeCompare(String(bv)) * factor;
    });
    return arr;
  }, [data.items, sortKey, sortDir]);

  const toggleExpand = (artistId: number) => {
    setExpandedArtists((prev) => ({ ...prev, [artistId]: !prev[artistId] }));
  };

  return (
    <div className="space-y-5">
      <ReportWindowBanner
        windowMeta={data.window}
        scope={data.scope}
        rolePopulation={data.rolePopulation}
        training={data.training}
        extraNote="Efficiency % = (Earned Target Bid from Completed Assignments ÷ Productive TimeLog Bids on Completed Assignments) × 100. Capacity Util % = (Period Utilized Bid ÷ Net Daily Availability Bid) × 100."
      />

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-3">
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-muted-foreground">Eligible Resources</p>
          <p className="text-2xl font-headline text-white mt-1">{g.artistCount}</p>
          <p className="text-[11px] text-muted-foreground">Work Days: {g.workingDays}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-muted-foreground">Availability Bid</p>
          <p className="text-2xl font-headline text-white mt-1">{fmtNum(g.totalDailyAvailabilityBid)}</p>
          <p className="text-[11px] text-amber-300">Leaves: {g.approvedLeaveDays} days</p>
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
          <p className="text-[11px] text-red-300">{g.overUtilizedArtistsCount} over-utilized</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-sky-400">Capacity Util %</p>
          <p className="text-2xl font-headline text-sky-300 mt-1">{fmtPct(g.capacityUtilizationPct)}</p>
          <p className="text-[11px] text-muted-foreground">{g.unusedCapacityArtistsCount} unused cap</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-emerald-400">Efficiency %</p>
          <p className="text-2xl font-headline text-emerald-300 mt-1">{fmtPct(g.efficiencyPct)}</p>
          <p className="text-[11px] text-muted-foreground">Earned: {fmtNum(g.earnedTargetBid)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-muted-foreground">Break / Idle</p>
          <p className="text-sm font-mono text-zinc-200 mt-1.5 flex items-center gap-1">
            <Coffee className="w-3.5 h-3.5 text-sky-400" /> {fmtNum(g.breakHours)}h
          </p>
          <p className="text-sm font-mono text-zinc-200 flex items-center gap-1">
            <PauseCircle className="w-3.5 h-3.5 text-orange-400" /> {fmtNum(g.idleHours)}h
          </p>
        </Card>
      </div>

      {/* Department Summary Table */}
      <Card className="bg-card/85 border-sidebar-border">
        <CardHeader
          className="py-3 cursor-pointer flex flex-row items-center justify-between"
          onClick={() => setShowDeptSummary((s) => !s)}
        >
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-crimson" />
            <CardTitle className="text-sm text-white">Department-Level Summary ({data.departmentSummaries?.length || 0})</CardTitle>
          </div>
          {showDeptSummary ? <ChevronDown className="w-4 h-4 text-muted-foreground" /> : <ChevronRight className="w-4 h-4 text-muted-foreground" />}
        </CardHeader>

        {showDeptSummary && (
          <CardContent className="pt-0">
            <div className="overflow-x-auto rounded-md border border-sidebar-border/60">
              <table className="w-full text-xs">
                <thead className="bg-sidebar/90 border-b border-sidebar-border text-[11px] uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-left">Department</th>
                    <th className="px-3 py-2 text-right">Artists</th>
                    <th className="px-3 py-2 text-right">Work Days</th>
                    <th className="px-3 py-2 text-right">Leaves</th>
                    <th className="px-3 py-2 text-right">Avail Bid</th>
                    <th className="px-3 py-2 text-right">Assigned Bid</th>
                    <th className="px-3 py-2 text-right">Utilized Bid</th>
                    <th className="px-3 py-2 text-right">Remaining Bid</th>
                    <th className="px-3 py-2 text-right">Cap Util %</th>
                    <th className="px-3 py-2 text-right">Efficiency %</th>
                    <th className="px-3 py-2 text-right">Over-Util / Unused</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-sidebar-border/40">
                  {(data.departmentSummaries || []).map((ds) => (
                    <tr key={ds.departmentName} className="hover:bg-sidebar/30">
                      <td className="px-3 py-2 font-semibold text-white">{ds.departmentName}</td>
                      <td className="px-3 py-2 text-right font-mono">{fmtInt(ds.artistCount)}</td>
                      <td className="px-3 py-2 text-right font-mono">{fmtInt(ds.workingDays)}</td>
                      <td className="px-3 py-2 text-right font-mono text-amber-300">{fmtInt(ds.approvedLeaveDays)}</td>
                      <td className="px-3 py-2 text-right font-mono">{fmtNum(ds.totalDailyAvailabilityBid)}</td>
                      <td className="px-3 py-2 text-right font-mono text-blue-300">{fmtNum(ds.assignedBid)}</td>
                      <td className="px-3 py-2 text-right font-mono text-crimson">{fmtNum(ds.utilizedBid)}</td>
                      <td className="px-3 py-2 text-right">
                        <RemainingBidCell value={ds.remainingBid} />
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-sky-300">{fmtPct(ds.capacityUtilizationPct)}</td>
                      <td className="px-3 py-2 text-right font-mono text-emerald-300">{fmtPct(ds.efficiencyPct)}</td>
                      <td className="px-3 py-2 text-right font-mono text-muted-foreground">
                        {ds.overUtilizedArtistsCount} / {ds.unusedCapacityArtistsCount}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        )}
      </Card>

      {/* Main Artist Efficiency Table */}
      <Card className="bg-card/85 border-sidebar-border shadow-xl">
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-crimson" />
            <CardTitle className="text-base text-white">Individual Artist Efficiency &amp; Capacity</CardTitle>
          </div>
          <span className="text-xs text-muted-foreground">Click any artist row to inspect Month-over-Month comparison &amp; Break/Idle</span>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-md border border-sidebar-border/60">
            <table className="w-full text-xs">
              <thead className="bg-sidebar/90 border-b border-sidebar-border">
                <tr>
                  <th className="w-8 px-2" />
                  <SortableTh label="Artist" sortKey="artistName" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Department" sortKey="departmentName" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Lead" sortKey="leadName" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} />
                  <SortableTh label="Work Days" sortKey="workingDays" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Leaves" sortKey="approvedLeaveDays" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Daily Avail" sortKey="totalDailyAvailabilityBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Assigned Bid" sortKey="assignedBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Utilized Bid" sortKey="utilizedBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Remaining Bid" sortKey="remainingBid" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Efficiency %" sortKey="efficiencyPct" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <SortableTh label="Capacity %" sortKey="capacityUtilizationPct" activeSortKey={sortKey} sortDir={sortDir} onSort={handleSort} align="right" />
                  <th className="px-3 py-2 text-center text-[11px] font-bold uppercase text-muted-foreground">Flags</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-sidebar-border/40">
                {sortedItems.map((row) => {
                  const isOpen = !!expandedArtists[row.artistId];
                  return (
                    <React.Fragment key={row.artistId}>
                      <tr className="hover:bg-sidebar/35 cursor-pointer" onClick={() => toggleExpand(row.artistId)}>
                        <td className="px-2 py-2 text-muted-foreground">
                          {isOpen ? <ChevronDown className="w-4 h-4 text-crimson" /> : <ChevronRight className="w-4 h-4" />}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-semibold text-white">{row.artistName}</div>
                          <div className="text-[10px] text-muted-foreground font-mono">
                            {row.employeeCode} · {row.roleName}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-zinc-200">{row.departmentName}</td>
                        <td className="px-3 py-2.5 text-zinc-300">{row.leadName || '—'}</td>
                        <td className="px-3 py-2.5 text-right font-mono">{fmtInt(row.workingDays)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-amber-300">{fmtInt(row.approvedLeaveDays)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-white">{fmtNum(row.totalDailyAvailabilityBid)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-blue-300">{fmtNum(row.assignedBid)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-crimson">{fmtNum(row.utilizedBid)}</td>
                        <td className="px-3 py-2.5 text-right">
                          <RemainingBidCell value={row.remainingBid} />
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-emerald-300">
                          {fmtPct(row.efficiencyPct)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-semibold text-sky-300">
                          {fmtPct(row.capacityUtilizationPct)}
                        </td>
                        <td className="px-3 py-2.5 text-center space-x-1 whitespace-nowrap">
                          {row.isOverUtilized && (
                            <Badge variant="outline" className="bg-red-950/60 border-red-700/60 text-red-300 text-[10px]">
                              OVER-UTIL
                            </Badge>
                          )}
                          {row.hasUnusedCapacity && (
                            <Badge variant="outline" className="bg-sky-950/40 border-sky-700/50 text-sky-300 text-[10px]">
                              UNUSED CAP
                            </Badge>
                          )}
                          {!row.isOverUtilized && !row.hasUnusedCapacity && (
                            <Badge variant="outline" className="border-sidebar-border text-zinc-400 text-[10px]">
                              BALANCED
                            </Badge>
                          )}
                        </td>
                      </tr>

                      {isOpen && (
                        <tr className="bg-sidebar/45">
                          <td colSpan={13} className="px-6 py-3">
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                              <div className="space-y-1">
                                <p className="text-[10px] font-bold uppercase text-muted-foreground">Completed Output Breakdown</p>
                                <p>Assigned Tasks: <strong>{row.assignedTasksCount}</strong> · Completed Tasks: <strong>{row.completedTasksCount}</strong></p>
                                <p>Earned Target Bid: <strong className="text-emerald-300">{fmtNum(row.earnedTargetBid)}</strong> · Comp. Work Utilized Bid: <strong>{fmtNum(row.completedWorkUtilizedBid)}</strong></p>
                              </div>
                              <div className="space-y-1">
                                <p className="text-[10px] font-bold uppercase text-muted-foreground">Non-Productive &amp; Capacity</p>
                                <p>Unused Capacity Bid: <strong>{fmtNum(row.unusedCapacityBid)}</strong></p>
                                <p>Break Hours: <strong>{fmtNum(row.breakHours)}h</strong> · Idle Hours: <strong>{fmtNum(row.idleHours)}h</strong> (Excluded)</p>
                              </div>
                              <div className="space-y-1">
                                <p className="text-[10px] font-bold uppercase text-muted-foreground">
                                  Previous Month Comparison ({row.previousMonth ? `${row.previousMonth.year}-${String(row.previousMonth.month).padStart(2, '0')}` : 'N/A'})
                                </p>
                                {row.previousMonth ? (
                                  <>
                                    <p>Prev Utilized Bid: <strong>{fmtNum(row.previousMonth.utilizedBid)}</strong></p>
                                    <p>
                                      Prev Efficiency: <strong>{fmtPct(row.previousMonth.efficiencyPct)}</strong> · Prev Cap Util:{' '}
                                      <strong>{fmtPct(row.previousMonth.capacityUtilizationPct)}</strong>
                                    </p>
                                  </>
                                ) : (
                                  <p className="text-muted-foreground">No prior month comparison window available.</p>
                                )}
                              </div>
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
                  <td className="px-3 py-3 uppercase">GRAND TOTAL ({g.artistCount} Artists)</td>
                  <td className="px-3 py-3" />
                  <td className="px-3 py-3" />
                  <td className="px-3 py-3 text-right font-mono">{fmtInt(g.workingDays)}</td>
                  <td className="px-3 py-3 text-right font-mono text-amber-300">{fmtInt(g.approvedLeaveDays)}</td>
                  <td className="px-3 py-3 text-right font-mono">{fmtNum(g.totalDailyAvailabilityBid)}</td>
                  <td className="px-3 py-3 text-right font-mono text-blue-300">{fmtNum(g.assignedBid)}</td>
                  <td className="px-3 py-3 text-right font-mono text-crimson">{fmtNum(g.utilizedBid)}</td>
                  <td className="px-3 py-3 text-right">
                    <RemainingBidCell value={g.remainingBid} />
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-emerald-300">{fmtPct(g.efficiencyPct)}</td>
                  <td className="px-3 py-3 text-right font-mono text-sky-300">{fmtPct(g.capacityUtilizationPct)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>

          <ServerPaginationBar
            pagination={data.pagination}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
            itemLabel="artists"
          />
        </CardContent>
      </Card>
    </div>
  );
}
