"use client";

import React, { useCallback, useEffect, useState } from 'react';
import {
  analyticsService,
  ReviewPerformanceResponse,
} from '@/services/analyticsService';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  ShieldCheck,
  AlertTriangle,
  Users,
  UserCheck,
  Send,
  RefreshCw,
  Loader2,
  TrendingUp,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';

interface ReviewPerformanceSectionProps {
  defaultProjectId?: string;
  defaultStageId?: string;
  defaultArtistId?: string;
  defaultDateRange?: string;
  defaultStartDate?: string;
  defaultEndDate?: string;
}

export function ReviewPerformanceSection({
  defaultProjectId = 'all',
  defaultStageId = 'all',
  defaultArtistId = 'all',
  defaultDateRange = 'all',
  defaultStartDate = '',
  defaultEndDate = '',
}: ReviewPerformanceSectionProps) {
  const [projectId, setProjectId] = useState(defaultProjectId);
  const [stageId, setStageId] = useState(defaultStageId);
  const [artistId, setArtistId] = useState(defaultArtistId);
  const [leadId, setLeadId] = useState('all');
  const [supervisorId, setSupervisorId] = useState('all');
  const [dateRange, setDateRange] = useState(defaultDateRange);
  const [startDate, setStartDate] = useState(defaultStartDate);
  const [endDate, setEndDate] = useState(defaultEndDate);

  const [data, setData] = useState<ReviewPerformanceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [expandedLeadId, setExpandedLeadId] = useState<number | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    const res = await analyticsService.getReviewPerformanceAnalytics({
      projectId,
      stageId,
      artistId,
      leadId,
      supervisorId,
      dateRange,
      ...(dateRange === 'custom' ? { startDate, endDate } : {}),
    });
    setData(res);
    setLoading(false);
  }, [projectId, stageId, artistId, leadId, supervisorId, dateRange, startDate, endDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  return (
    <section className="space-y-6 pt-4 border-t border-sidebar-border/60" data-testid="review-kb-performance-section">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-crimson" />
            <h2 className="text-2xl font-headline font-bold text-white">
              Review &amp; KB Performance Analytics
            </h2>
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Artist Internal/Client KB rates, Team Lead KB issuance, Supervisor/QC outcomes, and historical trend.
          </p>
        </div>

        <Button
          size="sm"
          variant="outline"
          onClick={loadData}
          disabled={loading}
          className="bg-card border-sidebar-border text-xs text-white"
        >
          <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Performance
        </Button>
      </div>

      {/* Filters */}
      <Card className="bg-card border-sidebar-border">
        <CardContent className="p-4 flex flex-wrap gap-3 items-end text-xs">
          <div>
            <div className="text-[10px] uppercase font-bold text-muted-foreground mb-1">Project</div>
            <select
              aria-label="Performance Project Filter"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="bg-sidebar border border-sidebar-border rounded px-2.5 py-1.5 text-white"
            >
              <option value="all">All Projects</option>
              {(data?.lookups?.projects || []).map((p) => (
                <option key={p.projectId} value={String(p.projectId)}>
                  {p.projectName}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="text-[10px] uppercase font-bold text-muted-foreground mb-1">Department</div>
            <select
              aria-label="Performance Department Filter"
              value={stageId}
              onChange={(e) => setStageId(e.target.value)}
              className="bg-sidebar border border-sidebar-border rounded px-2.5 py-1.5 text-white"
            >
              <option value="all">All Departments</option>
              {(data?.lookups?.stages || []).map((s) => (
                <option key={s.stageId} value={String(s.stageId)}>
                  {s.stageName}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="text-[10px] uppercase font-bold text-muted-foreground mb-1">Artist</div>
            <select
              aria-label="Performance Artist Filter"
              value={artistId}
              onChange={(e) => setArtistId(e.target.value)}
              className="bg-sidebar border border-sidebar-border rounded px-2.5 py-1.5 text-white"
            >
              <option value="all">All Artists</option>
              {(data?.lookups?.artists || []).map((a) => (
                <option key={a.userId} value={String(a.userId)}>
                  {a.fullName}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="text-[10px] uppercase font-bold text-muted-foreground mb-1">Team Lead</div>
            <select
              aria-label="Performance Lead Filter"
              value={leadId}
              onChange={(e) => setLeadId(e.target.value)}
              className="bg-sidebar border border-sidebar-border rounded px-2.5 py-1.5 text-white"
            >
              <option value="all">All Leads</option>
              {(data?.lookups?.leads || []).map((l) => (
                <option key={l.userId} value={String(l.userId)}>
                  {l.fullName}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="text-[10px] uppercase font-bold text-muted-foreground mb-1">Supervisor / QC</div>
            <select
              aria-label="Performance Supervisor Filter"
              value={supervisorId}
              onChange={(e) => setSupervisorId(e.target.value)}
              className="bg-sidebar border border-sidebar-border rounded px-2.5 py-1.5 text-white"
            >
              <option value="all">All Supervisors / QC</option>
              {(data?.lookups?.supervisors || []).map((s) => (
                <option key={s.userId} value={String(s.userId)}>
                  {s.fullName}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="text-[10px] uppercase font-bold text-muted-foreground mb-1">Date Window</div>
            <select
              aria-label="Performance Date Range Filter"
              value={dateRange}
              onChange={(e) => setDateRange(e.target.value)}
              className="bg-sidebar border border-sidebar-border rounded px-2.5 py-1.5 text-white"
            >
              <option value="all">All Time</option>
              <option value="today">Today (IST)</option>
              <option value="this_week">This Week (IST)</option>
              <option value="this_month">This Month (IST)</option>
              <option value="custom">Custom</option>
            </select>
          </div>

          {dateRange === 'custom' && (
            <>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="bg-sidebar border border-sidebar-border rounded px-2.5 py-1.5 text-white"
              />
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="bg-sidebar border border-sidebar-border rounded px-2.5 py-1.5 text-white"
              />
            </>
          )}
        </CardContent>
      </Card>

      {loading && !data ? (
        <div className="flex items-center justify-center py-12 text-muted-foreground">
          <Loader2 className="w-5 h-5 animate-spin mr-2 text-crimson" /> Loading KB analytics...
        </div>
      ) : data ? (
        <div className="space-y-6">
          {/* Production / Client Delivery Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Card className="bg-card border-sidebar-border p-4">
              <div className="text-[10px] uppercase text-muted-foreground font-bold">Client Sent</div>
              <div className="text-2xl font-headline font-bold text-white mt-1">
                {data.clientMetrics.clientSubmissions}
              </div>
            </Card>
            <Card className="bg-card border-sidebar-border p-4">
              <div className="text-[10px] uppercase text-muted-foreground font-bold">Pending Client Response</div>
              <div className="text-2xl font-headline font-bold text-cyan-400 mt-1">
                {data.clientMetrics.pendingClientResponses}
              </div>
            </Card>
            <Card className="bg-card border-sidebar-border p-4">
              <div className="text-[10px] uppercase text-muted-foreground font-bold">Client KB Events</div>
              <div className="text-2xl font-headline font-bold text-red-400 mt-1">
                {data.clientMetrics.clientKbEvents}
              </div>
            </Card>
            <Card className="bg-card border-sidebar-border p-4">
              <div className="text-[10px] uppercase text-muted-foreground font-bold">Final Approvals</div>
              <div className="text-2xl font-headline font-bold text-teal-400 mt-1">
                {data.clientMetrics.finalApprovals}
              </div>
            </Card>
          </div>

          {/* Trend Chart */}
          {data.trend.length > 0 && (
            <Card className="bg-card border-sidebar-border">
              <CardHeader>
                <CardTitle className="text-white text-base flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-emerald-400" />
                  KB Trend Over Time
                </CardTitle>
                <CardDescription>
                  Monthly Lead KB, Supervisor KB, Legacy Internal KB, and Client KB rounds.
                </CardDescription>
              </CardHeader>
              <CardContent className="h-[260px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.trend}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#27272a" vertical={false} />
                    <XAxis dataKey="period" stroke="#71717a" tick={{ fill: '#71717a', fontSize: 11 }} />
                    <YAxis stroke="#71717a" tick={{ fill: '#71717a', fontSize: 11 }} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#18181b', borderColor: '#27272a', borderRadius: '8px', color: '#fff' }}
                    />
                    <Legend />
                    <Bar dataKey="leadKbCount" name="Lead KB" stackId="kb" fill="#f97316" />
                    <Bar dataKey="supKbCount" name="Sup KB" stackId="kb" fill="#f43f5e" />
                    <Bar dataKey="legacyInternalKbCount" name="Legacy Internal" stackId="kb" fill="#eab308" />
                    <Bar dataKey="clientKbCount" name="Client KB" stackId="kb" fill="#dc2626" />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          )}

          {/* Artist Performance Matrix */}
          <Card className="bg-card border-sidebar-border overflow-hidden">
            <CardHeader>
              <CardTitle className="text-white text-base flex items-center gap-2">
                <Users className="w-4 h-4 text-blue-400" />
                Artist KB &amp; Submission Performance ({data.artists.length})
              </CardTitle>
              <CardDescription>
                Shows raw counts alongside normalized rates with sample sizes so small samples never mislead.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-sidebar border-b border-sidebar-border text-muted-foreground uppercase text-[10px] font-bold">
                    <th className="p-3">Artist</th>
                    <th className="p-3">Dept</th>
                    <th className="p-3 text-right">Assigned</th>
                    <th className="p-3 text-right">Submitted</th>
                    <th className="p-3 text-right">Lead KB</th>
                    <th className="p-3 text-right">Sup KB</th>
                    <th className="p-3 text-right">Legacy Int.</th>
                    <th className="p-3 text-right">Total Int. KB</th>
                    <th className="p-3 text-right">Client KB</th>
                    <th className="p-3 text-right">Int. KB Rate</th>
                    <th className="p-3 text-right">Client KB Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-sidebar-border/50">
                  {data.artists.map((a) => (
                    <tr key={a.artistId} className="hover:bg-sidebar-accent/30">
                      <td className="p-3 font-semibold text-white">
                        {a.artistName}
                        {a.employeeCode && a.employeeCode !== '-' ? (
                          <span className="ml-1.5 text-[10px] text-muted-foreground font-mono">
                            ({a.employeeCode})
                          </span>
                        ) : null}
                      </td>
                      <td className="p-3 text-muted-foreground">{a.departmentName || '-'}</td>
                      <td className="p-3 text-right font-mono">{a.totalAssignedTasks}</td>
                      <td className="p-3 text-right font-mono">{a.totalSubmittedTasks}</td>
                      <td className="p-3 text-right font-mono text-orange-300">{a.leadKbReceived}</td>
                      <td className="p-3 text-right font-mono text-rose-300">{a.supKbReceived}</td>
                      <td className="p-3 text-right font-mono text-amber-300">{a.legacyInternalKbReceived}</td>
                      <td className="p-3 text-right font-mono font-bold text-white">{a.internalKbReceived}</td>
                      <td className="p-3 text-right font-mono text-red-400 font-bold">{a.clientKbReceived}</td>
                      <td className="p-3 text-right font-mono">
                        {a.rateDenominator > 0 ? `${a.internalKbRate}% (n=${a.rateDenominator})` : '—'}
                      </td>
                      <td className="p-3 text-right font-mono text-red-300">
                        {a.rateDenominator > 0 ? `${a.clientKbRate}%` : '—'}
                      </td>
                    </tr>
                  ))}
                  {data.artists.length === 0 && (
                    <tr>
                      <td colSpan={11} className="p-6 text-center text-muted-foreground">
                        No artist KB metrics match the selected filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>

          {/* Lead & Supervisor Tables */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card className="bg-card border-sidebar-border overflow-hidden">
              <CardHeader>
                <CardTitle className="text-white text-base flex items-center gap-2">
                  <UserCheck className="w-4 h-4 text-amber-400" />
                  Lead Review &amp; Lead KB Metrics ({data.leads.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-sidebar border-b border-sidebar-border text-muted-foreground uppercase text-[10px] font-bold">
                      <th className="p-3">Team Lead</th>
                      <th className="p-3 text-right">Reviewed</th>
                      <th className="p-3 text-right">Lead KB</th>
                      <th className="p-3 text-right">Approved → Sup</th>
                      <th className="p-3 text-right">Repeated Rnds</th>
                      <th className="p-3 text-right">Lead KB %</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-sidebar-border/50">
                    {data.leads.map((l) => (
                      <React.Fragment key={l.leadId}>
                        <tr
                          onClick={() => setExpandedLeadId(expandedLeadId === l.leadId ? null : l.leadId)}
                          className="hover:bg-sidebar-accent/30 cursor-pointer"
                        >
                          <td className="p-3 font-semibold text-white">
                            {l.leadName}
                            {l.departmentName ? (
                              <span className="block text-[10px] text-muted-foreground">{l.departmentName}</span>
                            ) : null}
                          </td>
                          <td className="p-3 text-right font-mono">{l.totalReviews}</td>
                          <td className="p-3 text-right font-mono text-orange-300 font-bold">{l.leadKbIssued}</td>
                          <td className="p-3 text-right font-mono text-emerald-300">{l.leadApprovalsToSup}</td>
                          <td className="p-3 text-right font-mono text-amber-300">{l.repeatedKbRounds}</td>
                          <td className="p-3 text-right font-mono">
                            {l.totalReviews > 0 ? `${l.leadKbRate}%` : '—'}
                          </td>
                        </tr>
                        {expandedLeadId === l.leadId && l.breakdown && l.breakdown.length > 0 && (
                          <tr className="bg-sidebar/60">
                            <td colSpan={6} className="p-3 text-[11px] space-y-1">
                              <div className="font-bold text-muted-foreground uppercase text-[10px]">
                                Project / Department Breakdown:
                              </div>
                              {l.breakdown.map((b, i) => (
                                <div key={i} className="flex justify-between font-mono text-slate-200">
                                  <span>{b.projectCode} • {b.departmentName}</span>
                                  <span>Reviewed: {b.totalReviews} | Lead KB: {b.leadKbIssued} | Approved: {b.leadApprovalsToSup}</span>
                                </div>
                              ))}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    ))}
                    {data.leads.length === 0 && (
                      <tr>
                        <td colSpan={6} className="p-6 text-center text-muted-foreground">
                          No Lead review events match the selected filters.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </CardContent>
            </Card>

            <Card className="bg-card border-sidebar-border overflow-hidden">
              <CardHeader>
                <CardTitle className="text-white text-base flex items-center gap-2">
                  <Send className="w-4 h-4 text-violet-400" />
                  Supervisor / QC Review Metrics ({data.supervisors.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-sidebar border-b border-sidebar-border text-muted-foreground uppercase text-[10px] font-bold">
                      <th className="p-3">Supervisor / QC</th>
                      <th className="p-3">Role</th>
                      <th className="p-3 text-right">Reviewed</th>
                      <th className="p-3 text-right">Sup KB Issued</th>
                      <th className="p-3 text-right">Internal OK</th>
                      <th className="p-3 text-right">Sup KB %</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-sidebar-border/50">
                    {data.supervisors.map((s) => (
                      <tr key={s.supervisorId} className="hover:bg-sidebar-accent/30">
                        <td className="p-3 font-semibold text-white">{s.supervisorName}</td>
                        <td className="p-3 text-muted-foreground">{s.roleName || '-'}</td>
                        <td className="p-3 text-right font-mono">{s.totalReviews}</td>
                        <td className="p-3 text-right font-mono text-rose-300 font-bold">{s.supKbIssued}</td>
                        <td className="p-3 text-right font-mono text-emerald-300">{s.internalApprovals}</td>
                        <td className="p-3 text-right font-mono">
                          {s.totalReviews > 0 ? `${s.supKbRate}%` : '—'}
                        </td>
                      </tr>
                    ))}
                    {data.supervisors.length === 0 && (
                      <tr>
                        <td colSpan={6} className="p-6 text-center text-muted-foreground">
                          No Supervisor/QC review events match the selected filters.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          </div>

          {/* Event Drill-down Table */}
          <Card className="bg-card border-sidebar-border overflow-hidden">
            <CardHeader>
              <CardTitle className="text-white text-base flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-orange-400" />
                Recent KB Event Audit Drill-Down ({data.events.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0 bg-sidebar z-10">
                  <tr className="border-b border-sidebar-border text-muted-foreground uppercase text-[10px] font-bold">
                    <th className="p-3">Source</th>
                    <th className="p-3">Shot / Task</th>
                    <th className="p-3">Artist</th>
                    <th className="p-3">Issued By</th>
                    <th className="p-3">Round</th>
                    <th className="p-3">Reason / Remarks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-sidebar-border/50">
                  {data.events.slice(0, 50).map((ev) => (
                    <tr key={ev.reworkId} className="hover:bg-sidebar-accent/30">
                      <td className="p-3">
                        <Badge variant="outline" className="text-[10px]">
                          {ev.kbSource}
                        </Badge>
                      </td>
                      <td className="p-3 font-mono text-white">
                        {ev.shotCode} <span className="text-muted-foreground">({ev.taskCode})</span>
                      </td>
                      <td className="p-3">{ev.artistName || '-'}</td>
                      <td className="p-3 text-muted-foreground">{ev.reviewerName || '-'}</td>
                      <td className="p-3 font-mono">#{ev.reworkRound}</td>
                      <td className="p-3 text-slate-200 max-w-md truncate" title={`${ev.reason || ''} ${ev.reviewerRemarks || ''}`}>
                        {ev.reason || '-'} {ev.reviewerRemarks ? `— ${ev.reviewerRemarks}` : ''}
                      </td>
                    </tr>
                  ))}
                  {data.events.length === 0 && (
                    <tr>
                      <td colSpan={6} className="p-6 text-center text-muted-foreground">
                        No KB correction events found for the selected filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      ) : null}
    </section>
  );
}
