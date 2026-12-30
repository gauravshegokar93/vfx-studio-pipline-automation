"use client";

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Users,
  Layers,
  ArrowUpDown,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Search,
  X,
  HelpCircle,
  Loader2,
  ChevronRight,
  GitFork
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription
} from '@/components/ui/dialog';
import {
  dashboardService,
  DashboardFilterParams,
  DashboardDepartmentPerformance,
  DashboardArtistPerformance,
  DashboardPerformanceReconciliation,
  DashboardArtistShotItem
} from '@/services/dashboardService';

type ViewMode = 'department' | 'artist';
type SortKey = 'completedShots' | 'approvalRate' | 'internalKbs' | 'clientKbs';

interface DirectorPerformanceSectionProps {
  departments: DashboardDepartmentPerformance[];
  artists: DashboardArtistPerformance[];
  reconciliation?: DashboardPerformanceReconciliation;
  activeFilters: DashboardFilterParams;
  selectedStageId: string;
}

export function DirectorPerformanceSection({
  departments,
  artists,
  reconciliation,
  activeFilters,
  selectedStageId
}: DirectorPerformanceSectionProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('department');
  const [sortBy, setSortBy] = useState<SortKey>('completedShots');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [drillStageId, setDrillStageId] = useState<number | null>(null);
  const [artistSearch, setArtistSearch] = useState<string>('');

  // Artist shot-level modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [modalLoading, setModalLoading] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [selectedArtist, setSelectedArtist] = useState<{
    artistId: number;
    artistName: string;
    employeeCode: string;
    isActive: boolean;
    departmentName: string;
  } | null>(null);
  const [artistShots, setArtistShots] = useState<DashboardArtistShotItem[]>([]);

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(key);
      setSortDir('desc');
    }
  };

  const compareMetrics = (
    a: { totalCompletedShots: number; approvalRate: number | null; internalKbs: number; clientKbs: number },
    b: { totalCompletedShots: number; approvalRate: number | null; internalKbs: number; clientKbs: number }
  ) => {
    let valA = 0;
    let valB = 0;
    if (sortBy === 'completedShots') {
      valA = a.totalCompletedShots;
      valB = b.totalCompletedShots;
    } else if (sortBy === 'approvalRate') {
      valA = a.approvalRate ?? -1;
      valB = b.approvalRate ?? -1;
    } else if (sortBy === 'internalKbs') {
      valA = a.internalKbs;
      valB = b.internalKbs;
    } else if (sortBy === 'clientKbs') {
      valA = a.clientKbs;
      valB = b.clientKbs;
    }
    return sortDir === 'desc' ? valB - valA : valA - valB;
  };

  const sortedDepartments = useMemo(() => {
    return [...departments].sort(compareMetrics);
  }, [departments, sortBy, sortDir]);

  const filteredArtists = useMemo(() => {
    const q = artistSearch.trim().toLowerCase();
    return artists
      .filter((a) => {
        if (drillStageId !== null && a.stageId !== drillStageId) return false;
        if (q && !a.artistName.toLowerCase().includes(q) && !a.employeeCode.toLowerCase().includes(q) && !a.department.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      })
      .sort(compareMetrics);
  }, [artists, drillStageId, artistSearch, sortBy, sortDir]);

  const activeDrillDept = drillStageId !== null
    ? departments.find((d) => d.stageId === drillStageId) || null
    : null;

  const activeRecon = useMemo(() => {
    if (viewMode === 'artist' && activeDrillDept) {
      return {
        uniqueDeptApprovedShots: activeDrillDept.internalApprovedShots,
        artistApprovedContributions: activeDrillDept.artistApprovedContributions,
        sharedApprovedShots: activeDrillDept.sharedApprovedShots,
        extraSharedContributions: activeDrillDept.sharedExtraContributions,
        inactiveArtistCount: filteredArtists.filter((a) => !a.isActive).length,
        inactiveArtistApprovedContributions: filteredArtists
          .filter((a) => !a.isActive)
          .reduce((s, a) => s + a.internalApprovedShots, 0)
      };
    }
    if (reconciliation) return reconciliation;
    return {
      uniqueDeptApprovedShots: departments.reduce((s, d) => s + d.internalApprovedShots, 0),
      artistApprovedContributions: departments.reduce((s, d) => s + (d.artistApprovedContributions || 0), 0),
      sharedApprovedShots: departments.reduce((s, d) => s + (d.sharedApprovedShots || 0), 0),
      extraSharedContributions: departments.reduce((s, d) => s + (d.sharedExtraContributions || 0), 0),
      inactiveArtistCount: artists.filter((a) => !a.isActive).length,
      inactiveArtistApprovedContributions: artists.filter((a) => !a.isActive).reduce((s, a) => s + a.internalApprovedShots, 0)
    };
  }, [viewMode, activeDrillDept, reconciliation, departments, artists, filteredArtists]);

  const handleDepartmentRowClick = (dept: DashboardDepartmentPerformance) => {
    setDrillStageId(dept.stageId);
    setViewMode('artist');
  };

  const handleArtistRowClick = async (artist: DashboardArtistPerformance) => {
    setSelectedArtist({
      artistId: artist.artistId,
      artistName: artist.artistName,
      employeeCode: artist.employeeCode,
      isActive: artist.isActive,
      departmentName: artist.department
    });
    setModalOpen(true);
    setModalLoading(true);
    setModalError(null);
    setArtistShots([]);

    try {
      const res = await dashboardService.getArtistShotDrilldown(artist.artistId, activeFilters);
      setArtistShots(res.shots || []);
    } catch (err: any) {
      setModalError(err?.response?.data?.message || err?.message || 'Failed to load artist shot details');
    } finally {
      setModalLoading(false);
    }
  };

  const formatRate = (rate: number | null) => (rate === null || rate === undefined ? 'N/A' : `${rate.toFixed(1)}%`);

  return (
    <>
      <Card className="bg-card border-none shadow-2xl overflow-hidden">
        <CardHeader className="bg-sidebar-accent/25 border-b border-sidebar-border py-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <CardTitle className="text-white text-base font-bold uppercase tracking-wider font-headline">
                  SECTION D — ARTIST &amp; DEPARTMENT PERFORMANCE
                </CardTitle>
                <span
                  title="Unique Approved Shots counts distinct ShotID per department. Artist Approved Contributions counts completed assignment participation across artists (including inactive historical artists). Shared Shots counts multi-artist approved shots."
                  className="text-muted-foreground hover:text-white cursor-help"
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                </span>
              </div>
              <CardDescription className="text-xs mt-0.5">
                {viewMode === 'department'
                  ? 'Department rows separate Unique Approved Shots from Artist Contributions and Shared Shots. Click a department to inspect its artists.'
                  : 'Artist rows reflect individual assignment contributions (including inactive historical contributors). Click an artist row for shot details.'}
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {viewMode === 'artist' && activeDrillDept && selectedStageId === 'all' && (
                <Badge className="bg-crimson/20 text-crimson border border-crimson/30 text-xs px-2.5 py-1 flex items-center gap-1.5">
                  <span>Dept: {activeDrillDept.department}</span>
                  <button
                    type="button"
                    onClick={() => setDrillStageId(null)}
                    className="hover:text-white"
                    aria-label="Clear department drilldown"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </Badge>
              )}

              {viewMode === 'artist' && (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={artistSearch}
                    onChange={(e) => setArtistSearch(e.target.value)}
                    placeholder="Filter artist..."
                    className="bg-sidebar border border-sidebar-border rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-crimson w-40"
                  />
                </div>
              )}

              <div className="flex items-center gap-1 bg-sidebar border border-sidebar-border rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setViewMode('department');
                    setDrillStageId(null);
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                    viewMode === 'department'
                      ? 'bg-crimson text-white shadow'
                      : 'text-muted-foreground hover:text-white'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  Department View
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('artist')}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                    viewMode === 'artist'
                      ? 'bg-crimson text-white shadow'
                      : 'text-muted-foreground hover:text-white'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  Artist View
                </button>
              </div>
            </div>
          </div>

          {/* Explicit Attribution Reconciliation Strip */}
          <div className="mt-3 pt-3 border-t border-sidebar-border/60 flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px]">
            <div
              className="flex items-center gap-1.5"
              title="Distinct ShotIDs per department stage with an Approved TaskReview."
            >
              <span className="text-muted-foreground uppercase font-semibold">Unique Approved Shots:</span>
              <span className="font-mono font-bold text-emerald-400">{activeRecon.uniqueDeptApprovedShots}</span>
            </div>
            <div
              className="flex items-center gap-1.5"
              title="Total completed artist assignment participations (StatusID = 4) across approved shots."
            >
              <span className="text-muted-foreground uppercase font-semibold">Artist Contributions:</span>
              <span className="font-mono font-bold text-sky-400">{activeRecon.artistApprovedContributions}</span>
            </div>
            <div
              className="flex items-center gap-1.5"
              title="Shots completed by more than one artist in the same stage."
            >
              <GitFork className="w-3 h-3 text-purple-400" />
              <span className="text-muted-foreground uppercase font-semibold">Shared Shots:</span>
              <span className="font-mono font-bold text-purple-300">
                {activeRecon.sharedApprovedShots} (+{activeRecon.extraSharedContributions} multi-artist contribs)
              </span>
            </div>
            {activeRecon.inactiveArtistApprovedContributions > 0 && (
              <div
                className="flex items-center gap-1.5"
                title="Historical contributions from deactivated users preserved for full department reconciliation."
              >
                <span className="text-muted-foreground uppercase font-semibold">Inactive Artist Contribs:</span>
                <span className="font-mono font-bold text-amber-300">
                  {activeRecon.inactiveArtistApprovedContributions} ({activeRecon.inactiveArtistCount} artist{activeRecon.inactiveArtistCount === 1 ? '' : 's'})
                </span>
              </div>
            )}
          </div>
        </CardHeader>

        <CardContent className="p-0">
          <div className="overflow-x-auto max-h-[440px] overflow-y-auto custom-scrollbar">
            {viewMode === 'department' ? (
              <table className="w-full text-left font-mono">
                <thead className="bg-sidebar-accent/50 text-[11px] uppercase font-bold text-muted-foreground border-b border-sidebar-border font-sans sticky top-0 z-10">
                  <tr>
                    <th className="px-6 py-3">Department</th>
                    <th className="px-3 py-3 text-center" title="Distinct shots where all active tasks in this department are Completed.">
                      <button type="button" onClick={() => toggleSort('completedShots')} className="inline-flex items-center gap-1 hover:text-white">
                        Unique Completed <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="px-3 py-3 text-center" title="Distinct ShotIDs with an Approved TaskReview in this stage.">
                      Unique Approved
                    </th>
                    <th className="px-3 py-3 text-center" title="Total completed artist assignment contributions (StatusID=4) across approved shots in this stage.">
                      Artist Contribs
                    </th>
                    <th className="px-3 py-3 text-center" title="Approved shots completed by multiple artists in this stage.">
                      Shared Shots
                    </th>
                    <th className="px-3 py-3 text-center">
                      <button type="button" onClick={() => toggleSort('internalKbs')} className="inline-flex items-center gap-1 hover:text-white">
                        Internal KB <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="px-3 py-3 text-center" title="Client Approved state is not tracked separately in the current DB schema">
                      Client Approved
                    </th>
                    <th className="px-3 py-3 text-center">
                      <button type="button" onClick={() => toggleSort('clientKbs')} className="inline-flex items-center gap-1 hover:text-white">
                        Client KB <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="px-3 py-3 text-center">
                      <button type="button" onClick={() => toggleSort('approvalRate')} className="inline-flex items-center gap-1 hover:text-white">
                        Approval Rate <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="px-6 py-3 text-right">Quality Signal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-sidebar-border/60 text-xs">
                  {sortedDepartments.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="px-6 py-8 text-center text-muted-foreground font-sans">
                        No department performance records match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    sortedDepartments.map((dept) => (
                      <tr
                        key={dept.stageId}
                        onClick={() => handleDepartmentRowClick(dept)}
                        className="hover:bg-sidebar-accent/30 transition-colors cursor-pointer group"
                      >
                        <td className="px-6 py-3.5 font-sans">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-bold text-white group-hover:text-crimson transition-colors">
                              {dept.department}
                            </span>
                            <ChevronRight className="w-3.5 h-3.5 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
                          </div>
                        </td>
                        <td className="px-3 py-3.5 text-center text-white font-bold">{dept.totalCompletedShots}</td>
                        <td className="px-3 py-3.5 text-center text-emerald-400 font-bold">{dept.internalApprovedShots}</td>
                        <td className="px-3 py-3.5 text-center text-sky-400 font-bold">{dept.artistApprovedContributions}</td>
                        <td className="px-3 py-3.5 text-center text-purple-300">
                          {dept.sharedApprovedShots > 0 ? (
                            <span title={`${dept.sharedApprovedShots} shared shots (+${dept.sharedExtraContributions} multi-artist contributions)`}>
                              {dept.sharedApprovedShots} (+{dept.sharedExtraContributions})
                            </span>
                          ) : (
                            <span className="text-muted-foreground">0</span>
                          )}
                        </td>
                        <td className="px-3 py-3.5 text-center text-amber-400 font-semibold">{dept.internalKbs}</td>
                        <td className="px-3 py-3.5 text-center text-muted-foreground">
                          {dept.clientApprovedShots === null ? 'N/A' : dept.clientApprovedShots}
                        </td>
                        <td className="px-3 py-3.5 text-center text-rose-400 font-semibold">{dept.clientKbs}</td>
                        <td className="px-3 py-3.5 text-center font-bold text-white">{formatRate(dept.approvalRate)}</td>
                        <td className="px-6 py-3.5 text-right font-sans">
                          {dept.highKickback ? (
                            <Badge className="bg-amber-500/15 text-amber-300 border border-amber-500/40 text-[10px]">
                              <AlertTriangle className="w-3 h-3 mr-1" /> High Kickback ({dept.kickbackRate}%)
                            </Badge>
                          ) : dept.approvalRate === null ? (
                            <span className="text-[11px] text-muted-foreground">No Review Data</span>
                          ) : (
                            <Badge className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[10px]">
                              <CheckCircle2 className="w-3 h-3 mr-1" /> Healthy
                            </Badge>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-left font-mono">
                <thead className="bg-sidebar-accent/50 text-[11px] uppercase font-bold text-muted-foreground border-b border-sidebar-border font-sans sticky top-0 z-10">
                  <tr>
                    <th className="px-6 py-3">Artist</th>
                    <th className="px-3 py-3">Department</th>
                    <th className="px-3 py-3 text-center" title="Distinct shots where this artist completed their TaskAssignment (StatusID=4).">
                      <button type="button" onClick={() => toggleSort('completedShots')} className="inline-flex items-center gap-1 hover:text-white">
                        Completed Contribs <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="px-3 py-3 text-center" title="Artist-level completed assignment participation on internally approved shots.">
                      Approved Contribs
                    </th>
                    <th className="px-3 py-3 text-center" title="Approved shots shared with other artists.">
                      Shared Shots
                    </th>
                    <th className="px-3 py-3 text-center">
                      <button type="button" onClick={() => toggleSort('internalKbs')} className="inline-flex items-center gap-1 hover:text-white">
                        Internal KB <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="px-3 py-3 text-center">Client KB</th>
                    <th className="px-3 py-3 text-center">
                      <button type="button" onClick={() => toggleSort('approvalRate')} className="inline-flex items-center gap-1 hover:text-white">
                        Approval Rate <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="px-3 py-3 text-right">Assigned / Utilized Bid</th>
                    <th className="px-6 py-3 text-right">Quality Signal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-sidebar-border/60 text-xs">
                  {filteredArtists.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="px-6 py-8 text-center text-muted-foreground font-sans">
                        No artist performance records match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    filteredArtists.map((artist) => (
                      <tr
                        key={artist.artistId}
                        onClick={() => handleArtistRowClick(artist)}
                        className="hover:bg-sidebar-accent/30 transition-colors cursor-pointer group"
                      >
                        <td className="px-6 py-3 font-sans">
                          <div className="flex flex-col">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-bold text-white group-hover:text-crimson transition-colors">
                                {artist.artistName}
                              </span>
                              {!artist.isActive && (
                                <Badge className="bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[9px] px-1.5 py-0">
                                  Inactive
                                </Badge>
                              )}
                            </div>
                            <span className="text-[10px] text-muted-foreground font-mono">{artist.employeeCode}</span>
                          </div>
                        </td>
                        <td className="px-3 py-3 text-xs text-muted-foreground font-sans">{artist.department}</td>
                        <td className="px-3 py-3 text-center text-white font-bold">{artist.totalCompletedShots}</td>
                        <td className="px-3 py-3 text-center text-sky-400 font-bold">{artist.internalApprovedShots}</td>
                        <td className="px-3 py-3 text-center text-purple-300">
                          {artist.sharedApprovedShots > 0 ? artist.sharedApprovedShots : <span className="text-muted-foreground">0</span>}
                        </td>
                        <td className="px-3 py-3 text-center text-amber-400 font-semibold">{artist.internalKbs}</td>
                        <td className="px-3 py-3 text-center text-rose-400 font-semibold">{artist.clientKbs}</td>
                        <td className="px-3 py-3 text-center font-bold text-white">{formatRate(artist.approvalRate)}</td>
                        <td className="px-3 py-3 text-right text-[11px]">
                          <span className="text-yellow-400">{artist.assignedBid.toFixed(2)}</span>
                          <span className="text-muted-foreground mx-1">/</span>
                          <span className="text-emerald-400">{artist.utilizedBid.toFixed(2)}</span>
                        </td>
                        <td className="px-6 py-3 text-right font-sans">
                          {artist.highKickback ? (
                            <Badge className="bg-amber-500/15 text-amber-300 border border-amber-500/40 text-[10px]">
                              <AlertTriangle className="w-3 h-3 mr-1" /> High Kickback ({artist.kickbackRate}%)
                            </Badge>
                          ) : artist.approvalRate === null ? (
                            <span className="text-[11px] text-muted-foreground">No Review Data</span>
                          ) : (
                            <Badge className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[10px]">
                              Healthy
                            </Badge>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Artist Shot-Level Drilldown Modal */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-4xl bg-card border border-sidebar-border text-white">
          <DialogHeader>
            <DialogTitle className="text-lg font-headline text-white flex items-center gap-2">
              {selectedArtist?.artistName}
              <Badge variant="outline" className="text-[10px] border-sidebar-border text-muted-foreground font-mono">
                {selectedArtist?.employeeCode}
              </Badge>
              <Badge className="bg-sidebar-accent text-xs text-white">{selectedArtist?.departmentName}</Badge>
              {selectedArtist && !selectedArtist.isActive && (
                <Badge className="bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px]">
                  Inactive Historical Artist
                </Badge>
              )}
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Shot-level assignments matching active dashboard filters. Shared tasks note total collaborating artists. Click Open Task to inspect full history.
            </DialogDescription>
          </DialogHeader>

          {modalLoading && (
            <div className="flex items-center justify-center py-12 gap-2 text-xs text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-crimson" />
              Loading shot breakdown...
            </div>
          )}

          {modalError && (
            <div className="p-4 rounded-xl bg-red-950/30 border border-red-800/50 text-xs text-red-200">
              {modalError}
            </div>
          )}

          {!modalLoading && !modalError && (
            <div className="max-h-[420px] overflow-y-auto overflow-x-auto border border-sidebar-border rounded-xl custom-scrollbar">
              <table className="w-full text-left font-mono text-xs">
                <thead className="bg-sidebar-accent/60 text-[10px] uppercase text-muted-foreground font-sans sticky top-0">
                  <tr>
                    <th className="px-4 py-2.5">Shot / Task</th>
                    <th className="px-3 py-2.5">Project</th>
                    <th className="px-3 py-2.5">Dept</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5 text-center">Int Approved</th>
                    <th className="px-3 py-2.5 text-center">KBs (Int/Cli)</th>
                    <th className="px-3 py-2.5 text-right">Target / Util Bid</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-sidebar-border/60">
                  {artistShots.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-muted-foreground font-sans">
                        No shot assignments found for the selected filter criteria.
                      </td>
                    </tr>
                  ) : (
                    artistShots.map((shot) => (
                      <tr key={shot.taskId} className="hover:bg-sidebar-accent/25">
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-white">{shot.shotCode}</span>
                            {(shot.sharedArtistCount || 1) > 1 && (
                              <Badge className="bg-purple-500/20 text-purple-300 border border-purple-500/30 text-[9px] px-1.5 py-0 font-sans">
                                Shared ({shot.sharedArtistCount})
                              </Badge>
                            )}
                          </div>
                          <div className="text-[10px] text-muted-foreground">{shot.taskCode}</div>
                        </td>
                        <td className="px-3 py-2.5 text-muted-foreground font-sans">{shot.projectCode}</td>
                        <td className="px-3 py-2.5 text-muted-foreground font-sans">{shot.stageName}</td>
                        <td className="px-3 py-2.5 font-sans">
                          <Badge
                            className={`text-[10px] ${
                              shot.isCompleted
                                ? 'bg-emerald-500/20 text-emerald-400'
                                : 'bg-sidebar-accent text-white'
                            }`}
                          >
                            {shot.statusName}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          {shot.internalApproved ? (
                            <span className="text-emerald-400 font-bold">Yes</span>
                          ) : (
                            <span className="text-muted-foreground">-</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <span className={shot.internalKbs > 0 ? 'text-amber-400 font-bold' : 'text-muted-foreground'}>
                            {shot.internalKbs}
                          </span>
                          <span className="text-muted-foreground mx-0.5">/</span>
                          <span className={shot.clientKbs > 0 ? 'text-rose-400 font-bold' : 'text-muted-foreground'}>
                            {shot.clientKbs}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <span className="text-yellow-400">{shot.targetBid.toFixed(2)}</span>
                          <span className="text-muted-foreground mx-0.5">/</span>
                          <span className="text-emerald-400">{shot.utilizedBid.toFixed(2)}</span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-sans">
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-crimson hover:text-white" asChild>
                            <Link href={`/tasks/${shot.taskId}`}>
                              Open <ExternalLink className="w-3 h-3 ml-1" />
                            </Link>
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
