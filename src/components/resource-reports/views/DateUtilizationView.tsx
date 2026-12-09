"use client";

import React, { useMemo, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronRight, Coffee, PauseCircle, CalendarOff, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  RemainingBidCell,
  ReportWindowBanner,
  ServerPaginationBar,
  SortableTh,
  fmtNum,
  fmtPct,
} from '../ResourceReportUtils';
import type { DatePeriodItem, DatePivotRow, DateUtilizationResponse } from '@/types/resourceReports';

interface Props {
  data: DateUtilizationResponse;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}

export function DateUtilizationView({ data, onPageChange, onPageSizeChange }: Props) {
  const [expandedDepts, setExpandedDepts] = useState<Record<string, boolean>>({});
  const [expandedPeriods, setExpandedPeriods] = useState<Record<string, boolean>>({});
  const [pivotSortKey, setPivotSortKey] = useState<string>('departmentName');
  const [pivotSortDir, setPivotSortDir] = useState<'asc' | 'desc'>('asc');

  const g = data.grandTotal;
  const projectColumns = data.projectColumns || [];

  const handlePivotSort = (key: string) => {
    if (pivotSortKey === key) setPivotSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setPivotSortKey(key);
      setPivotSortDir(key === 'departmentName' ? 'asc' : 'desc');
    }
  };

  const sortedPivot = useMemo<DatePivotRow[]>(() => {
    const arr = [...(data.departmentPivot || [])];
    arr.sort((a: any, b: any) => {
      const factor = pivotSortDir === 'asc' ? 1 : -1;
      const av = pivotSortKey.startsWith('proj_')
        ? a.projectCells?.[pivotSortKey.slice(5)]?.utilizedBid ?? 0
        : a[pivotSortKey];
      const bv = pivotSortKey.startsWith('proj_')
        ? b.projectCells?.[pivotSortKey.slice(5)]?.utilizedBid ?? 0
        : b[pivotSortKey];
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * factor;
      return String(av ?? '').localeCompare(String(bv ?? '')) * factor;
    });
    return arr;
  }, [data.departmentPivot, pivotSortKey, pivotSortDir]);

  const toggleDept = (deptName: string) =>
    setExpandedDepts((p) => ({ ...p, [deptName]: !p[deptName] }));
  const togglePeriod = (periodKey: string) =>
    setExpandedPeriods((p) => ({ ...p, [periodKey]: !p[periodKey] }));

  return (
    <div className="space-y-5">
      <ReportWindowBanner
        windowMeta={data.window}
        scope={data.scope}
        rolePopulation={data.rolePopulation}
        training={g.training}
        extraNote={`Showing ${(data.periodType || 'daily').toUpperCase()} granularity. Leave, Break, and Idle columns represent non-productive time strictly excluded from Utilized Bid.`}
      />

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-3">
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-muted-foreground">Daily Availability</p>
          <p className="text-2xl font-headline text-white mt-1">{fmtNum(g.dailyAvailabilityBid)}</p>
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
          <p className="text-[10px] font-bold uppercase text-sky-400">Capacity Util %</p>
          <p className="text-2xl font-headline text-sky-300 mt-1">{fmtPct(g.capacityUtilizationPct)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-amber-400 flex items-center gap-1">
            <CalendarOff className="w-3 h-3" /> Leave Bid
          </p>
          <p className="text-2xl font-headline text-amber-300 mt-1">{fmtNum(g.approvedLeaveBid)}</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-sky-400 flex items-center gap-1">
            <Coffee className="w-3 h-3" /> Break Hrs
          </p>
          <p className="text-2xl font-headline text-zinc-200 mt-1">{fmtNum(g.breakHours)}h</p>
        </Card>
        <Card className="bg-card border-sidebar-border p-4">
          <p className="text-[10px] font-bold uppercase text-orange-400 flex items-center gap-1">
            <PauseCircle className="w-3 h-3" /> Idle Hrs
          </p>
          <p className="text-2xl font-headline text-zinc-200 mt-1">{fmtNum(g.idleHours)}h</p>
        </Card>
      </div>

      {/* Department × Project Pivot Matrix */}
      <Card className="bg-card/85 border-sidebar-border shadow-xl">
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <div className="flex items-center gap-2">
            <CalendarDays className="w-4 h-4 text-crimson" />
            <CardTitle className="text-base text-white">Department × Project Utilization Matrix</CardTitle>
          </div>
          <span className="text-xs text-muted-foreground">Expand a Department row to inspect Project &amp; Artist breakdown</span>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-md border border-sidebar-border/60">
            <table className="w-full text-xs">
              <thead className="bg-sidebar/90 border-b border-sidebar-border">
                <tr>
                  <th className="w-8 px-2" />
                  <SortableTh label="Department" sortKey="departmentName" activeSortKey={pivotSortKey} sortDir={pivotSortDir} onSort={handlePivotSort} />
                  <SortableTh label="Daily Avail" sortKey="dailyAvailabilityBid" activeSortKey={pivotSortKey} sortDir={pivotSortDir} onSort={handlePivotSort} align="right" />
                  {projectColumns.map((pc) => (
                    <SortableTh
                      key={pc.projectCode}
                      label={pc.projectCode}
                      sortKey={`proj_${pc.projectCode}`}
                      activeSortKey={pivotSortKey}
                      sortDir={pivotSortDir}
                      onSort={handlePivotSort}
                      align="right"
                    />
                  ))}
                  <SortableTh label="Leave (Non-Prod)" sortKey="approvedLeaveBid" activeSortKey={pivotSortKey} sortDir={pivotSortDir} onSort={handlePivotSort} align="right" />
                  <SortableTh label="Break (Non-Prod)" sortKey="breakBid" activeSortKey={pivotSortKey} sortDir={pivotSortDir} onSort={handlePivotSort} align="right" />
                  <SortableTh label="Idle (Non-Prod)" sortKey="idleBid" activeSortKey={pivotSortKey} sortDir={pivotSortDir} onSort={handlePivotSort} align="right" />
                  <th className="px-3 py-2 text-center text-[11px] font-bold uppercase text-amber-300">Training</th>
                  <SortableTh label="Assigned" sortKey="assignedBid" activeSortKey={pivotSortKey} sortDir={pivotSortDir} onSort={handlePivotSort} align="right" />
                  <SortableTh label="Utilized" sortKey="utilizedBid" activeSortKey={pivotSortKey} sortDir={pivotSortDir} onSort={handlePivotSort} align="right" />
                  <SortableTh label="Remaining" sortKey="remainingBid" activeSortKey={pivotSortKey} sortDir={pivotSortDir} onSort={handlePivotSort} align="right" />
                  <SortableTh label="Cap Util %" sortKey="capacityUtilizationPct" activeSortKey={pivotSortKey} sortDir={pivotSortDir} onSort={handlePivotSort} align="right" />
                </tr>
              </thead>
              <tbody className="divide-y divide-sidebar-border/40">
                {sortedPivot.map((row) => {
                  const isOpen = !!expandedDepts[row.departmentName];
                  const colSpanTotal = 11 + projectColumns.length;
                  return (
                    <React.Fragment key={row.departmentName}>
                      <tr className="hover:bg-sidebar/35 cursor-pointer" onClick={() => toggleDept(row.departmentName)}>
                        <td className="px-2 py-2.5 text-muted-foreground">
                          {isOpen ? <ChevronDown className="w-4 h-4 text-crimson" /> : <ChevronRight className="w-4 h-4" />}
                        </td>
                        <td className="px-3 py-2.5 font-semibold text-white whitespace-nowrap">{row.departmentName}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-white">{fmtNum(row.dailyAvailabilityBid)}</td>
                        {projectColumns.map((pc) => {
                          const cell = row.projectCells?.[pc.projectCode];
                          const val = cell?.utilizedBid || 0;
                          return (
                            <td
                              key={pc.projectCode}
                              className={`px-3 py-2.5 text-right font-mono ${
                                val > 0 ? (cell?.isOverUtilized ? 'text-red-300 font-semibold' : 'text-zinc-100') : 'text-muted-foreground/40'
                              }`}
                            >
                              {val > 0 ? fmtNum(val) : '—'}
                            </td>
                          );
                        })}
                        <td className="px-3 py-2.5 text-right font-mono text-amber-300">{fmtNum(row.approvedLeaveBid)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-sky-300">{fmtNum(row.breakBid)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-orange-300">{fmtNum(row.idleBid)}</td>
                        <td className="px-3 py-2.5 text-center">
                          <Badge variant="outline" className="border-amber-700/40 text-amber-300 text-[9px]">
                            NOT TRACKED
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-blue-300">{fmtNum(row.assignedBid)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-crimson font-semibold">{fmtNum(row.utilizedBid)}</td>
                        <td className="px-3 py-2.5 text-right">
                          <RemainingBidCell value={row.remainingBid} />
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-sky-300">{fmtPct(row.capacityUtilizationPct)}</td>
                      </tr>

                      {/* Dept -> Project -> Artist Drill-down */}
                      {isOpen && (
                        <tr className="bg-sidebar/40">
                          <td colSpan={colSpanTotal} className="px-6 py-3">
                            {row.drillDown.length === 0 ? (
                              <p className="text-xs italic text-muted-foreground">No project activity logged for this department in this window.</p>
                            ) : (
                              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                                {row.drillDown.map((pd) => (
                                  <div key={pd.projectId} className="rounded-md border border-sidebar-border/60 bg-background/50 p-3 space-y-2">
                                    <div className="flex items-center justify-between border-b border-sidebar-border/40 pb-1.5">
                                      <span className="font-mono font-bold text-white">{pd.projectCode}</span>
                                      <span className="text-[11px] font-mono text-crimson">Util: {fmtNum(pd.utilizedBid)} Bid</span>
                                    </div>
                                    <div className="space-y-1">
                                      {pd.artists.map((art) => (
                                        <div key={art.artistId} className="flex items-center justify-between text-[11px]">
                                          <span className="inline-flex items-center gap-1 text-zinc-200 truncate">
                                            <Users className="w-3 h-3 text-muted-foreground" />
                                            {art.artistName}
                                          </span>
                                          <span className="font-mono text-zinc-300">
                                            A: {fmtNum(art.assignedBid)} · U: <strong>{fmtNum(art.utilizedBid)}</strong>
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                ))}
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
                  <td className="px-3 py-3 text-right font-mono">{fmtNum(g.dailyAvailabilityBid)}</td>
                  {projectColumns.map((pc) => (
                    <td key={pc.projectCode} className="px-3 py-3 text-right font-mono text-zinc-100">
                      {fmtNum(pc.utilizedBid)}
                    </td>
                  ))}
                  <td className="px-3 py-3 text-right font-mono text-amber-300">{fmtNum(g.approvedLeaveBid)}</td>
                  <td className="px-3 py-3 text-right font-mono text-sky-300">{fmtNum((g.breakHours || 0) / 8)}</td>
                  <td className="px-3 py-3 text-right font-mono text-orange-300">{fmtNum((g.idleHours || 0) / 8)}</td>
                  <td className="px-3 py-3 text-center text-[10px] text-amber-300">NOT TRACKED</td>
                  <td className="px-3 py-3 text-right font-mono text-blue-300">{fmtNum(g.assignedBid)}</td>
                  <td className="px-3 py-3 text-right font-mono text-crimson">{fmtNum(g.utilizedBid)}</td>
                  <td className="px-3 py-3 text-right">
                    <RemainingBidCell value={g.remainingBid} />
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-sky-300">{fmtPct(g.capacityUtilizationPct)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Period Timeline Table (Server-Paginated) */}
      <Card className="bg-card/85 border-sidebar-border shadow-xl">
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <CardTitle className="text-base text-white">
            Period Timeline Breakdown ({String(data.periodType || 'daily').toUpperCase()})
          </CardTitle>
          <span className="text-xs text-muted-foreground">Click any period row to inspect Departments &amp; Projects</span>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-md border border-sidebar-border/60">
            <table className="w-full text-xs">
              <thead className="bg-sidebar/90 border-b border-sidebar-border text-[11px] uppercase text-muted-foreground">
                <tr>
                  <th className="w-8 px-2" />
                  <th className="px-3 py-2 text-left">Period</th>
                  <th className="px-3 py-2 text-left">Granularity</th>
                  <th className="px-3 py-2 text-right">Assigned Bid</th>
                  <th className="px-3 py-2 text-right">Utilized Bid</th>
                  <th className="px-3 py-2 text-right">Remaining Bid</th>
                  <th className="px-3 py-2 text-right">Break (hrs)</th>
                  <th className="px-3 py-2 text-right">Idle (hrs)</th>
                  <th className="px-3 py-2 text-right">Departments</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-sidebar-border/40">
                {(data.items || []).map((per: DatePeriodItem) => {
                  const isOpen = !!expandedPeriods[per.periodKey];
                  return (
                    <React.Fragment key={per.periodKey}>
                      <tr className="hover:bg-sidebar/35 cursor-pointer" onClick={() => togglePeriod(per.periodKey)}>
                        <td className="px-2 py-2.5 text-muted-foreground">
                          {isOpen ? <ChevronDown className="w-4 h-4 text-crimson" /> : <ChevronRight className="w-4 h-4" />}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-semibold text-white">{per.periodKey}</td>
                        <td className="px-3 py-2.5 uppercase text-muted-foreground">{per.periodType}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-blue-300">{fmtNum(per.assignedBid)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-crimson">{fmtNum(per.utilizedBid)}</td>
                        <td className="px-3 py-2.5 text-right">
                          <RemainingBidCell value={per.remainingBid} />
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-sky-300">{fmtNum(per.breakHours)}h</td>
                        <td className="px-3 py-2.5 text-right font-mono text-orange-300">{fmtNum(per.idleHours)}h</td>
                        <td className="px-3 py-2.5 text-right font-mono text-zinc-300">{per.departments?.length || 0}</td>
                      </tr>

                      {isOpen && (
                        <tr className="bg-sidebar/40">
                          <td colSpan={9} className="px-6 py-3">
                            <div className="overflow-x-auto rounded border border-sidebar-border/50 bg-background/40">
                              <table className="w-full text-[11px]">
                                <thead className="bg-sidebar/80 text-muted-foreground uppercase border-b border-sidebar-border/40">
                                  <tr>
                                    <th className="px-3 py-1.5 text-left">Department</th>
                                    <th className="px-3 py-1.5 text-left">Projects</th>
                                    <th className="px-3 py-1.5 text-right">Assigned Bid</th>
                                    <th className="px-3 py-1.5 text-right">Utilized Bid</th>
                                    <th className="px-3 py-1.5 text-right">Remaining Bid</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-sidebar-border/30">
                                  {per.departments.map((d) => (
                                    <tr key={`${per.periodKey}-${d.departmentName}`}>
                                      <td className="px-3 py-1.5 font-semibold text-white">{d.departmentName}</td>
                                      <td className="px-3 py-1.5 text-zinc-300">
                                        {d.projects.map((p) => `${p.projectCode} (${fmtNum(p.utilizedBid)})`).join(', ')}
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono text-blue-300">{fmtNum(d.assignedBid)}</td>
                                      <td className="px-3 py-1.5 text-right font-mono text-crimson">{fmtNum(d.utilizedBid)}</td>
                                      <td className="px-3 py-1.5 text-right">
                                        <RemainingBidCell value={d.remainingBid} />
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
            </table>
          </div>

          <ServerPaginationBar
            pagination={data.pagination}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
            itemLabel="periods"
          />
        </CardContent>
      </Card>
    </div>
  );
}
