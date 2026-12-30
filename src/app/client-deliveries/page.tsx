"use client";

import React, { useCallback, useEffect, useState } from 'react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useAuth } from '@/context/AuthContext';
import { useLuminaStore } from '@/lib/store';
import {
  Send,
  History,
  CheckCircle2,
  Search,
  ShieldAlert,
  Loader2,
  RotateCcw,
  Link2
} from 'lucide-react';
import { Card } from '@/components/ui/card';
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
  clientWorkflowService,
  ClientItem,
  ClientProjectLink,
  EligibleShotItem,
  ClientDeliveryItem
} from '@/services/clientWorkflowService';
import {
  SubmissionHistoryDialog,
  ClientStatusBadge,
  formatClientDate
} from '@/components/client-workflow/SubmissionHistoryDialog';

export default function ClientDeliveriesPage() {
  const { role: authRole } = useAuth();
  const { currentUser } = useLuminaStore();
  const effectiveRole = (currentUser as any)?.roleName || (currentUser as any)?.role || authRole || '';
  const isSuperAdmin = effectiveRole === 'Super Admin';

  const [activeTab, setActiveTab] = useState<'send' | 'history'>('send');
  const [clients, setClients] = useState<ClientItem[]>([]);
  const [projects, setProjects] = useState<ClientProjectLink[]>([]);

  // Send to Client flow state
  const [selectedClientId, setSelectedClientId] = useState<string>('');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [shotSearch, setShotSearch] = useState<string>('');
  const [eligibleShots, setEligibleShots] = useState<EligibleShotItem[]>([]);
  const [selectedShots, setSelectedShots] = useState<Record<number, { selected: boolean; versionLabel: string }>>({});
  const [deliveryReference, setDeliveryReference] = useState<string>('');
  const [confirmOpen, setConfirmOpen] = useState<boolean>(false);
  const [loadingShots, setLoadingShots] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  // Delivery History tab state
  const [histClientId, setHistClientId] = useState<string>('all');
  const [histProjectId, setHistProjectId] = useState<string>('all');
  const [histSearch, setHistSearch] = useState<string>('');
  const [deliveries, setDeliveries] = useState<ClientDeliveryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);

  // History modal
  const [historySubId, setHistorySubId] = useState<number | null>(null);
  const [historyModalOpen, setHistoryModalOpen] = useState<boolean>(false);

  const loadLookups = useCallback(async () => {
    if (!isSuperAdmin) return;
    try {
      const res = await clientWorkflowService.listClients({ status: 'active' });
      const cList = res.clients || [];
      setClients(cList);
      setProjects(res.projects || []);
      if (!selectedClientId && cList.length === 1) {
        setSelectedClientId(String(cList[0].clientId));
      }
    } catch {
      // handled in UI
    }
  }, [isSuperAdmin, selectedClientId]);

  const loadEligible = useCallback(async () => {
    if (!isSuperAdmin) {
      setLoadingShots(false);
      return;
    }
    try {
      setLoadingShots(true);
      const res = await clientWorkflowService.getEligibleShots({
        projectId: projectFilter,
        q: shotSearch.trim() || undefined
      });
      // Focus strictly on eligible internally approved shots
      const list = (res.shots || []).filter((s) => s.isEligible);
      setEligibleShots(list);
      setSelectedShots((prev) => {
        const next: Record<number, { selected: boolean; versionLabel: string }> = {};
        for (const s of list) {
          next[s.taskId] = {
            selected: Boolean(prev[s.taskId]?.selected),
            versionLabel: prev[s.taskId]?.versionLabel || s.suggestedVersion
          };
        }
        return next;
      });
    } catch (err: any) {
      setBanner({ type: 'error', msg: err?.response?.data?.message || err?.message || 'Failed to load approved shots.' });
    } finally {
      setLoadingShots(false);
    }
  }, [isSuperAdmin, projectFilter, shotSearch]);

  const loadDeliveries = useCallback(async () => {
    if (!isSuperAdmin) return;
    try {
      setLoadingHistory(true);
      const res = await clientWorkflowService.listDeliveries({
        clientId: histClientId,
        projectId: histProjectId,
        q: histSearch.trim() || undefined
      });
      setDeliveries(res.submissions || []);
    } catch {
      setDeliveries([]);
    } finally {
      setLoadingHistory(false);
    }
  }, [isSuperAdmin, histClientId, histProjectId, histSearch]);

  useEffect(() => {
    loadLookups();
  }, [loadLookups]);

  useEffect(() => {
    loadEligible();
  }, [loadEligible]);

  useEffect(() => {
    if (activeTab === 'history') {
      loadDeliveries();
    }
  }, [activeTab, loadDeliveries]);

  const selectedItems = eligibleShots.filter((s) => selectedShots[s.taskId]?.selected);
  const selectedClient = clients.find((c) => String(c.clientId) === selectedClientId) || null;

  const toggleShot = (shot: EligibleShotItem) => {
    setSelectedShots((prev) => ({
      ...prev,
      [shot.taskId]: {
        selected: !prev[shot.taskId]?.selected,
        versionLabel: prev[shot.taskId]?.versionLabel || shot.suggestedVersion
      }
    }));
  };

  const toggleAll = () => {
    const allChecked = eligibleShots.length > 0 && selectedItems.length === eligibleShots.length;
    setSelectedShots((prev) => {
      const next = { ...prev };
      for (const s of eligibleShots) {
        next[s.taskId] = {
          selected: !allChecked,
          versionLabel: prev[s.taskId]?.versionLabel || s.suggestedVersion
        };
      }
      return next;
    });
  };

  const handleVersionChange = (taskId: number, val: string) => {
    setSelectedShots((prev) => ({
      ...prev,
      [taskId]: {
        selected: prev[taskId]?.selected || false,
        versionLabel: val
      }
    }));
  };

  const handleOpenConfirm = () => {
    if (!selectedClientId) {
      setBanner({ type: 'error', msg: 'Please select a Client first.' });
      return;
    }
    if (selectedItems.length === 0) {
      setBanner({ type: 'error', msg: 'Select at least one shot to send to client.' });
      return;
    }
    setBanner(null);
    setConfirmOpen(true);
  };

  const handleConfirmSend = async () => {
    if (!selectedClientId || selectedItems.length === 0) return;
    try {
      setSubmitting(true);
      setBanner(null);
      const res = await clientWorkflowService.createDeliveries({
        clientId: parseInt(selectedClientId, 10),
        projectId: projectFilter !== 'all' ? projectFilter : undefined,
        deliveryReference: deliveryReference.trim() || undefined,
        items: selectedItems.map((s) => ({
          shotId: s.shotId,
          taskId: s.taskId,
          stageId: s.stageId,
          versionLabel: (selectedShots[s.taskId]?.versionLabel || s.suggestedVersion).trim()
        }))
      });
      setConfirmOpen(false);
      setBanner({ type: 'success', msg: res.message || `${selectedItems.length} shot(s) sent to client.` });
      setDeliveryReference('');
      await Promise.all([loadEligible(), loadDeliveries()]);
    } catch (err: any) {
      setConfirmOpen(false);
      setBanner({
        type: 'error',
        msg: err?.response?.data?.message || err?.message || 'Failed to send shots to client.'
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (!isSuperAdmin) {
    return (
      <DashboardLayout>
        <div className="p-8 flex flex-col items-center justify-center min-h-[60vh] text-center">
          <ShieldAlert className="w-12 h-12 text-crimson mb-3" />
          <h2 className="text-xl font-bold text-white">Super Admin Access Required</h2>
          <p className="text-xs text-muted-foreground mt-1 max-w-md">
            Client Deliveries is restricted strictly to Super Admin users.
          </p>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="p-6 lg:p-8 space-y-5 pb-20 max-w-6xl">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Send className="text-crimson w-4 h-4" />
              <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest">
                CLIENT WORKFLOW
              </span>
            </div>
            <h1 className="text-2xl font-headline text-white">Client Deliveries</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              Select a client, project, and internally approved shots to send.
            </p>
          </div>

          <div className="flex items-center gap-1 bg-sidebar border border-sidebar-border rounded-lg p-1 self-start">
            <button
              type="button"
              onClick={() => setActiveTab('send')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                activeTab === 'send' ? 'bg-crimson text-white' : 'text-muted-foreground hover:text-white'
              }`}
            >
              Send Shots ({eligibleShots.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                activeTab === 'history' ? 'bg-crimson text-white' : 'text-muted-foreground hover:text-white'
              }`}
            >
              Delivery History
            </button>
          </div>
        </div>

        {activeTab === 'send' ? (
          <>
            {/* Straightforward Step Bar */}
            <Card className="bg-card border border-sidebar-border/60 p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div>
                  <label className="text-[10px] font-bold text-muted-foreground uppercase block mb-1">1. Client *</label>
                  <select
                    value={selectedClientId}
                    onChange={(e) => setSelectedClientId(e.target.value)}
                    aria-label="Select Client"
                    className="w-full bg-sidebar border border-sidebar-border rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                  >
                    <option value="">Select Client...</option>
                    {clients.map((c) => (
                      <option key={c.clientId} value={String(c.clientId)}>
                        {c.clientName}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-bold text-muted-foreground uppercase block mb-1">2. Project</label>
                  <select
                    value={projectFilter}
                    onChange={(e) => setProjectFilter(e.target.value)}
                    aria-label="Select Project"
                    className="w-full bg-sidebar border border-sidebar-border rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                  >
                    <option value="all">All Projects</option>
                    {projects.map((p) => (
                      <option key={p.projectId} value={String(p.projectId)}>
                        {p.projectName} ({p.projectCode})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-bold text-muted-foreground uppercase block mb-1">3. Delivery Link</label>
                  <div className="relative">
                    <Link2 className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={deliveryReference}
                      onChange={(e) => setDeliveryReference(e.target.value)}
                      placeholder="Storage path or link"
                      className="w-full bg-sidebar border border-sidebar-border rounded-lg pl-8 pr-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[10px] font-bold text-muted-foreground uppercase block mb-1">Search Shot</label>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={shotSearch}
                      onChange={(e) => setShotSearch(e.target.value)}
                      placeholder="Filter shot..."
                      className="w-full bg-sidebar border border-sidebar-border rounded-lg pl-8 pr-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-sidebar-border/60 text-xs">
                <span className="text-muted-foreground">
                  Selected Shots: <strong className="text-white font-mono">{selectedItems.length}</strong> of {eligibleShots.length} internally approved shots
                </span>
                <Button
                  type="button"
                  size="sm"
                  disabled={submitting || selectedItems.length === 0 || !selectedClientId}
                  onClick={handleOpenConfirm}
                  className="h-8 px-4 bg-crimson hover:bg-crimson/90 text-white text-xs font-bold"
                >
                  <Send className="w-3.5 h-3.5 mr-1.5" />
                  Send to Client ({selectedItems.length})
                </Button>
              </div>
            </Card>

            {banner && (
              <div
                className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                  banner.type === 'success'
                    ? 'bg-emerald-950/30 border-emerald-700/50 text-emerald-200'
                    : 'bg-red-950/30 border-red-800/50 text-red-200'
                }`}
              >
                {banner.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-crimson shrink-0" />
                )}
                <span>{banner.msg}</span>
              </div>
            )}

            {/* Eligible Approved Shots Table */}
            <Card className="bg-card border border-sidebar-border/50 shadow-xl overflow-hidden">
              <div className="overflow-x-auto max-h-[520px] overflow-y-auto custom-scrollbar">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="bg-sidebar-accent/50 text-[10px] uppercase font-bold text-muted-foreground border-b border-sidebar-border font-sans sticky top-0 z-10">
                    <tr>
                      <th className="px-4 py-3 w-10">
                        <input
                          type="checkbox"
                          checked={eligibleShots.length > 0 && selectedItems.length === eligibleShots.length}
                          onChange={toggleAll}
                          className="accent-crimson"
                          title="Select all shots"
                        />
                      </th>
                      <th className="px-3 py-3">Shot</th>
                      <th className="px-3 py-3">Project</th>
                      <th className="px-3 py-3">Department</th>
                      <th className="px-3 py-3">Approved Date</th>
                      <th className="px-3 py-3 w-28">Version</th>
                      <th className="px-4 py-3 text-right">History</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-sidebar-border/60">
                    {loadingShots && eligibleShots.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-5 py-10 text-center text-muted-foreground font-sans">
                          <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-crimson" />
                          Loading eligible approved shots...
                        </td>
                      </tr>
                    ) : eligibleShots.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-5 py-10 text-center text-muted-foreground font-sans">
                          No internally approved shots ready for delivery.
                        </td>
                      </tr>
                    ) : (
                      eligibleShots.map((shot) => {
                        const rowSel = selectedShots[shot.taskId];
                        return (
                          <tr key={shot.taskId} className="hover:bg-sidebar-accent/25">
                            <td className="px-4 py-3">
                              <input
                                type="checkbox"
                                checked={Boolean(rowSel?.selected)}
                                onChange={() => toggleShot(shot)}
                                className="accent-crimson"
                              />
                            </td>
                            <td className="px-3 py-3">
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-white">{shot.shotCode}</span>
                                {shot.isResubmission && (
                                  <Badge className="bg-purple-500/20 text-purple-300 border border-purple-500/30 text-[9px] font-sans">
                                    <RotateCcw className="w-2.5 h-2.5 mr-1" /> Resubmission
                                  </Badge>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-3 font-sans text-white/90">{shot.projectCode}</td>
                            <td className="px-3 py-3 font-sans text-muted-foreground">{shot.stageName}</td>
                            <td className="px-3 py-3 font-sans text-[11px] text-emerald-400">
                              {formatClientDate(shot.latestApprovalDate)}
                            </td>
                            <td className="px-3 py-3">
                              <input
                                type="text"
                                value={rowSel?.versionLabel ?? shot.suggestedVersion}
                                onChange={(e) => handleVersionChange(shot.taskId, e.target.value)}
                                className="w-20 bg-sidebar border border-sidebar-border rounded px-2 py-1 text-xs text-white"
                              />
                            </td>
                            <td className="px-4 py-3 text-right font-sans">
                              {shot.latestSubmissionId ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => {
                                    setHistorySubId(shot.latestSubmissionId);
                                    setHistoryModalOpen(true);
                                  }}
                                  className="h-7 px-2 text-xs text-sky-400 hover:text-white"
                                >
                                  <History className="w-3.5 h-3.5 mr-1" /> ({shot.totalSubmittedVersions})
                                </Button>
                              ) : (
                                <span className="text-[11px] text-muted-foreground">-</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          </>
        ) : (
          /* Delivery History Tab */
          <>
            <Card className="bg-card border border-sidebar-border/60 p-3.5">
              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                <select
                  value={histClientId}
                  onChange={(e) => setHistClientId(e.target.value)}
                  className="bg-sidebar border border-sidebar-border rounded-lg px-2.5 py-1.5 text-white"
                >
                  <option value="all">All Clients</option>
                  {clients.map((c) => (
                    <option key={c.clientId} value={String(c.clientId)}>{c.clientName}</option>
                  ))}
                </select>
                <select
                  value={histProjectId}
                  onChange={(e) => setHistProjectId(e.target.value)}
                  className="bg-sidebar border border-sidebar-border rounded-lg px-2.5 py-1.5 text-white"
                >
                  <option value="all">All Projects</option>
                  {projects.map((p) => (
                    <option key={p.projectId} value={String(p.projectId)}>{p.projectCode}</option>
                  ))}
                </select>
                <input
                  type="text"
                  value={histSearch}
                  onChange={(e) => setHistSearch(e.target.value)}
                  placeholder="Search shot / version..."
                  className="bg-sidebar border border-sidebar-border rounded-lg px-3 py-1.5 text-white w-48"
                />
              </div>
            </Card>

            <Card className="bg-card border border-sidebar-border/50 shadow-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="bg-sidebar-accent/50 text-[10px] uppercase font-bold text-muted-foreground border-b border-sidebar-border font-sans">
                    <tr>
                      <th className="px-4 py-3">Shot</th>
                      <th className="px-3 py-3">Project</th>
                      <th className="px-3 py-3">Client</th>
                      <th className="px-3 py-3">Version</th>
                      <th className="px-3 py-3">Submitted Date</th>
                      <th className="px-3 py-3">Status</th>
                      <th className="px-3 py-3">Delivery Link</th>
                      <th className="px-4 py-3 text-right">History</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-sidebar-border/60">
                    {loadingHistory ? (
                      <tr>
                        <td colSpan={8} className="px-5 py-8 text-center text-muted-foreground font-sans">Loading history...</td>
                      </tr>
                    ) : deliveries.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-5 py-8 text-center text-muted-foreground font-sans">No deliveries found.</td>
                      </tr>
                    ) : (
                      deliveries.map((d) => (
                        <tr key={d.submissionId} className="hover:bg-sidebar-accent/25">
                          <td className="px-4 py-3 font-bold text-white">{d.shotCode}</td>
                          <td className="px-3 py-3 font-sans text-white/90">{d.projectCode} ({d.stageName})</td>
                          <td className="px-3 py-3 font-sans text-white/90">{d.clientName}</td>
                          <td className="px-3 py-3 font-bold text-sky-300">{d.versionLabel}</td>
                          <td className="px-3 py-3 font-sans text-[11px] text-muted-foreground">{formatClientDate(d.sentDate)}</td>
                          <td className="px-3 py-3 font-sans"><ClientStatusBadge status={d.clientStatus} /></td>
                          <td className="px-3 py-3 text-[11px] text-sky-300 max-w-[180px] truncate" title={d.deliveryReference}>
                            {d.deliveryReference || '-'}
                          </td>
                          <td className="px-4 py-3 text-right font-sans">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setHistorySubId(d.submissionId);
                                setHistoryModalOpen(true);
                              }}
                              className="h-7 px-2 text-xs text-sky-400 hover:text-white"
                            >
                              <History className="w-3.5 h-3.5 mr-1" /> Timeline
                            </Button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          </>
        )}

        {/* Confirmation Dialog before Submission */}
        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <DialogContent className="max-w-md bg-card border border-sidebar-border text-white">
            <DialogHeader>
              <DialogTitle className="text-lg font-headline text-white">Confirm Client Delivery</DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                Verify client and shot versions before sending.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-lg bg-sidebar-accent/30 border border-sidebar-border/60 space-y-1">
                <div><span className="text-muted-foreground">Client:</span> <strong className="text-white">{selectedClient?.clientName}</strong></div>
                <div><span className="text-muted-foreground">Selected Shots:</span> <strong className="text-white">{selectedItems.length}</strong></div>
                {deliveryReference && (
                  <div className="truncate"><span className="text-muted-foreground">Delivery Link:</span> <span className="text-sky-300">{deliveryReference}</span></div>
                )}
              </div>
              <div className="max-h-40 overflow-y-auto border border-sidebar-border/60 rounded-lg divide-y divide-sidebar-border/40 font-mono text-[11px]">
                {selectedItems.map((s) => (
                  <div key={s.taskId} className="px-3 py-1.5 flex justify-between">
                    <span className="text-white">{s.shotCode}</span>
                    <span className="text-sky-300 font-bold">{selectedShots[s.taskId]?.versionLabel || s.suggestedVersion}</span>
                  </div>
                ))}
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmOpen(false)} className="text-xs">
                  Cancel
                </Button>
                <Button type="button" size="sm" disabled={submitting} onClick={handleConfirmSend} className="bg-crimson hover:bg-crimson/90 text-white text-xs font-bold">
                  {submitting ? 'Sending...' : 'Confirm & Send to Client'}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        <SubmissionHistoryDialog
          submissionId={historySubId}
          open={historyModalOpen}
          onOpenChange={setHistoryModalOpen}
        />
      </div>
    </DashboardLayout>
  );
}
