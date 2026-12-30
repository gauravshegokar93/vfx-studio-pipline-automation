"use client";

import React from 'react';
import { AlertCircle, Database, Table2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ReportWindowBanner } from '../ResourceReportUtils';
import type { ResourceUtilizationResponse } from '@/types/resourceReports';

interface Props {
  data: ResourceUtilizationResponse;
}

function fmtDaily(val: number | null | undefined): string {
  const num = Number(val ?? 0);
  if (!Number.isFinite(num)) return '0';
  const rounded = Math.round((num + Number.EPSILON) * 100) / 100;
  return rounded.toString();
}

export function ResourceUtilizationView({ data }: Props) {
  const columns = data.columns || [];
  const rows = data.rows || [];
  const g = data.grandTotal || { values: {}, grandTotal: 0 };
  const unavailable = data.unavailableCategories || [];
  const unmappedProjects = data.unmappedProjects || [];

  return (
    <div className="space-y-4">
      <ReportWindowBanner
        windowMeta={data.window}
        scope={data.scope}
        rolePopulation={data.rolePopulation}
        extraNote="Sum of Daily (1 Daily = 8.0 Hours = 1.0 Bid). Project columns = Artist TimeLog Hours / 8; LEAD = Verified Team Lead TimeLog Hours / 8; LEAVE = Approved Mon–Sat Leave Days."
      />

      <Card className="bg-card/90 border-sidebar-border shadow-xl">
        <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Table2 className="w-4 h-4 text-crimson" />
            <CardTitle className="text-base text-white">Overall Resource Utilization — Sum of Daily Pivot</CardTitle>
            <Badge variant="outline" className="border-sidebar-border text-[11px] text-amber-300 bg-sidebar">
              {data.aggregationLabel || 'Sum of Daily'}
            </Badge>
          </div>
          <span className="text-[11px] text-muted-foreground">
            {rows.length} {rows.length === 1 ? 'Department' : 'Departments'} • {columns.length} Columns + Grand Total
          </span>
        </CardHeader>

        <CardContent className="space-y-3">
          <div className="overflow-x-auto rounded-md border border-sidebar-border/70">
            <table className="w-full text-xs border-collapse" data-testid="sum-of-daily-pivot-table">
              <thead>
                {/* Excel Pivot Top Row: Sum of Daily | Column Labels */}
                <tr className="bg-sidebar border-b border-sidebar-border/70 text-[11px]">
                  <th className="sticky left-0 z-20 bg-sidebar border-r border-sidebar-border/70 px-3 py-2 text-left font-bold text-amber-300 whitespace-nowrap">
                    {data.aggregationLabel || 'Sum of Daily'}
                  </th>
                  <th
                    colSpan={columns.length}
                    className="px-3 py-2 text-left font-semibold uppercase tracking-wider text-muted-foreground"
                  >
                    Column Labels
                  </th>
                  <th className="sticky right-0 z-20 bg-sidebar border-l border-sidebar-border/70 px-3 py-2 text-right font-semibold text-muted-foreground whitespace-nowrap">
                    &nbsp;
                  </th>
                </tr>

                {/* Excel Pivot Header Row: Row Labels | 16 Categories | Grand Total */}
                <tr className="bg-sidebar/95 border-b border-sidebar-border text-[11px]">
                  <th className="sticky left-0 z-20 bg-sidebar/95 border-r border-sidebar-border/70 px-3 py-2.5 text-left font-bold uppercase tracking-wider text-white whitespace-nowrap min-w-[130px]">
                    Row Labels
                  </th>
                  {columns.map((col) => (
                    <th
                      key={col.key}
                      title={col.sourceNote || col.label}
                      className={`px-2.5 py-2.5 text-right font-bold tracking-wide whitespace-nowrap min-w-[82px] ${
                        col.tracked ? 'text-zinc-100' : 'text-zinc-400'
                      }`}
                    >
                      <span className="inline-flex items-center justify-end gap-1">
                        <span>{col.label}</span>
                        {!col.tracked && <span className="text-[9px] text-amber-400/80">*</span>}
                      </span>
                    </th>
                  ))}
                  <th className="sticky right-0 z-20 bg-sidebar border-l border-crimson/50 px-3 py-2.5 text-right font-bold uppercase tracking-wider text-white whitespace-nowrap min-w-[110px]">
                    Grand Total
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-sidebar-border/40">
                {rows.map((row) => (
                  <tr key={row.departmentName} className="hover:bg-sidebar/35 transition-colors">
                    <td className="sticky left-0 z-10 bg-card/95 border-r border-sidebar-border/70 px-3 py-2.5 font-semibold text-white whitespace-nowrap">
                      {row.departmentName}
                    </td>

                    {columns.map((col) => {
                      const val = Number(row.values?.[col.key] || 0);
                      const isZero = val === 0;
                      return (
                        <td
                          key={`${row.departmentName}-${col.key}`}
                          title={col.sourceNote}
                          className={`px-2.5 py-2.5 text-right font-mono tabular-nums whitespace-nowrap ${
                            !col.tracked
                              ? 'text-muted-foreground/40 bg-sidebar/15'
                              : isZero
                              ? 'text-muted-foreground/40'
                              : col.kind === 'leave'
                              ? 'text-amber-300 font-medium'
                              : col.kind === 'lead'
                              ? 'text-sky-300 font-medium'
                              : 'text-zinc-100'
                          }`}
                        >
                          {isZero ? '—' : fmtDaily(val)}
                        </td>
                      );
                    })}

                    <td
                      className="sticky right-0 z-10 bg-sidebar/85 border-l border-sidebar-border/70 px-3 py-2.5 text-right font-mono font-bold text-white tabular-nums whitespace-nowrap"
                      data-testid={`dept-total-${row.departmentName}`}
                    >
                      {fmtDaily(row.grandTotal)}
                    </td>
                  </tr>
                ))}
              </tbody>

              <tfoot className="bg-sidebar border-t-2 border-crimson/60 font-bold text-white">
                <tr>
                  <td className="sticky left-0 z-20 bg-sidebar border-r border-sidebar-border/70 px-3 py-3 whitespace-nowrap">
                    Grand Total
                  </td>
                  {columns.map((col) => {
                    const colTot = Number(g.values?.[col.key] || 0);
                    return (
                      <td
                        key={`grand-${col.key}`}
                        className={`px-2.5 py-3 text-right font-mono tabular-nums whitespace-nowrap ${
                          !col.tracked ? 'text-muted-foreground/60' : colTot > 0 ? 'text-white' : 'text-muted-foreground/60'
                        }`}
                        data-testid={`col-total-${col.key}`}
                      >
                        {fmtDaily(colTot)}
                      </td>
                    );
                  })}
                  <td
                    className="sticky right-0 z-20 bg-sidebar border-l border-crimson/50 px-3 py-3 text-right font-mono text-crimson text-sm tabular-nums whitespace-nowrap"
                    data-testid="overall-grand-total"
                  >
                    {fmtDaily(g.grandTotal)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Transparent Data-Source Disclosure */}
          <div className="rounded-md border border-sidebar-border/60 bg-sidebar/40 px-3.5 py-2.5 text-[11px] text-muted-foreground space-y-1">
            {unavailable.length > 0 && (
              <div className="flex items-start gap-2">
                <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  <strong className="text-zinc-200">* Unavailable in Database (reported as 0, never fabricated):</strong>{' '}
                  {unavailable.map((u) => u.label).join(', ')}.
                </span>
              </div>
            )}
            {unmappedProjects.length > 0 && (
              <div className="flex items-start gap-2">
                <Database className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
                <span>
                  <strong className="text-zinc-200">Other DB projects outside the 12-column template:</strong>{' '}
                  {unmappedProjects.map((p) => `${p.projectCode} (${fmtDaily(p.dailySum)})`).join(', ')}.
                </span>
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
