"use client";

import React, { useCallback, useEffect, useState } from 'react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useAuth } from '@/context/AuthContext';
import { useLuminaStore } from '@/lib/store';
import {
  Building2,
  Plus,
  Search,
  Edit3,
  History,
  CheckCircle2,
  XCircle,
  ShieldAlert,
  Loader2,
  ChevronDown,
  ChevronUp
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
  ClientDeliveryItem
} from '@/services/clientWorkflowService';
import { ClientStatusBadge, formatClientDate } from '@/components/client-workflow/SubmissionHistoryDialog';

export default function ClientsManagementPage() {
  const { role: authRole } = useAuth();
  const { currentUser } = useLuminaStore();
  const effectiveRole = (currentUser as any)?.roleName || (currentUser as any)?.role || authRole || '';
  const isSuperAdmin = effectiveRole === 'Super Admin';

  const [clients, setClients] = useState<ClientItem[]>([]);
  const [allProjects, setAllProjects] = useState<ClientProjectLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  // Form modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editingClient, setEditingClient] = useState<ClientItem | null>(null);
  const [clientName, setClientName] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [remarks, setRemarks] = useState('');
  const [showOptional, setShowOptional] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [selectedProjectIds, setSelectedProjectIds] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Submission history modal
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyClient, setHistoryClient] = useState<ClientItem | null>(null);
  const [historySubs, setHistorySubs] = useState<ClientDeliveryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const loadClients = useCallback(async () => {
    if (!isSuperAdmin) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const res = await clientWorkflowService.listClients({
        q: search.trim() || undefined,
        status: statusFilter !== 'all' ? statusFilter : undefined
      });
      setClients(res.clients || []);
      setAllProjects(res.projects || []);
    } catch (err: any) {
      setError(err?.response?.data?.message || err?.message || 'Failed to load clients.');
    } finally {
      setLoading(false);
    }
  }, [isSuperAdmin, search, statusFilter]);

  useEffect(() => {
    loadClients();
  }, [loadClients]);

  const openCreateModal = () => {
    setEditingClient(null);
    setClientName('');
    setContactPerson('');
    setEmail('');
    setPhone('');
    setRemarks('');
    setShowOptional(false);
    setIsActive(true);
    setSelectedProjectIds([]);
    setFormError(null);
    setFormOpen(true);
  };

  const openEditModal = (c: ClientItem) => {
    setEditingClient(c);
    setClientName(c.clientName);
    setContactPerson(c.contactPerson);
    setEmail(c.email);
    setPhone(c.phone);
    setRemarks(c.remarks);
    setShowOptional(Boolean(c.remarks));
    setIsActive(c.isActive);
    setSelectedProjectIds(c.projects.map((p) => p.projectId));
    setFormError(null);
    setFormOpen(true);
  };

  const toggleProject = (pid: number) => {
    setSelectedProjectIds((prev) =>
      prev.includes(pid) ? prev.filter((x) => x !== pid) : [...prev, pid]
    );
  };

  const handleSaveClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientName.trim()) {
      setFormError('Client Name is required.');
      return;
    }
    try {
      setSaving(true);
      setFormError(null);
      const payload = {
        clientName: clientName.trim(),
        contactPerson: contactPerson.trim(),
        email: email.trim(),
        phone: phone.trim(),
        remarks: remarks.trim(),
        isActive,
        projectIds: selectedProjectIds
      };
      if (editingClient) {
        await clientWorkflowService.updateClient(editingClient.clientId, payload);
      } else {
        await clientWorkflowService.createClient(payload);
      }
      setFormOpen(false);
      await loadClients();
    } catch (err: any) {
      setFormError(err?.response?.data?.message || err?.message || 'Failed to save client.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (c: ClientItem) => {
    try {
      await clientWorkflowService.updateClient(c.clientId, { isActive: !c.isActive });
      await loadClients();
    } catch (err: any) {
      setError(err?.response?.data?.message || err?.message || 'Failed to update client status.');
    }
  };

  const openClientHistory = async (c: ClientItem) => {
    setHistoryClient(c);
    setHistoryOpen(true);
    setHistoryLoading(true);
    try {
      const res = await clientWorkflowService.getClientDetails(c.clientId);
      setHistorySubs(res.submissions || []);
    } catch {
      setHistorySubs([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  if (!isSuperAdmin) {
    return (
      <DashboardLayout>
        <div className="p-8 flex flex-col items-center justify-center min-h-[60vh] text-center">
          <ShieldAlert className="w-12 h-12 text-crimson mb-3" />
          <h2 className="text-xl font-bold text-white">Super Admin Access Required</h2>
          <p className="text-xs text-muted-foreground mt-1 max-w-md">
            Clients management is restricted strictly to Super Admin users.
          </p>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="p-6 lg:p-8 space-y-5 pb-20 max-w-6xl">
        {/* Clean Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Building2 className="text-crimson w-4 h-4" />
              <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest">
                CLIENT WORKFLOW
              </span>
            </div>
            <h1 className="text-2xl font-headline text-white">Clients</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              Add clients and assign them to studio projects.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search clients..."
                className="bg-sidebar border border-sidebar-border rounded-lg pl-8 pr-3 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-crimson w-48"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              aria-label="Filter client status"
              className="bg-sidebar border border-sidebar-border rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-crimson"
            >
              <option value="all">All Status</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>

            <Button size="sm" onClick={openCreateModal} className="h-8 px-3 text-xs bg-crimson hover:bg-crimson/90 text-white font-semibold">
              <Plus className="w-3.5 h-3.5 mr-1" /> Add Client
            </Button>
          </div>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-red-950/30 border border-red-800/50 text-xs text-red-200">
            {error}
          </div>
        )}

        {/* Simple Clients Table */}
        <Card className="bg-card border border-sidebar-border/50 shadow-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-sidebar-accent/50 text-[11px] uppercase font-bold text-muted-foreground border-b border-sidebar-border">
                <tr>
                  <th className="px-5 py-3">Client Name</th>
                  <th className="px-4 py-3">Contact Person</th>
                  <th className="px-4 py-3">Email / Phone</th>
                  <th className="px-4 py-3">Projects</th>
                  <th className="px-4 py-3 text-center">Status</th>
                  <th className="px-5 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-sidebar-border/60">
                {loading && clients.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-10 text-center text-muted-foreground">
                      <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-crimson" />
                      Loading clients...
                    </td>
                  </tr>
                ) : clients.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-10 text-center text-muted-foreground">
                      No clients added yet. Click &quot;Add Client&quot; to create one.
                    </td>
                  </tr>
                ) : (
                  clients.map((c) => (
                    <tr key={c.clientId} className="hover:bg-sidebar-accent/25">
                      <td className="px-5 py-3.5 font-bold text-white text-sm">{c.clientName}</td>
                      <td className="px-4 py-3.5 text-white/90">{c.contactPerson || '-'}</td>
                      <td className="px-4 py-3.5 text-muted-foreground">
                        <div>{c.email || '-'}</div>
                        {c.phone && <div className="text-[11px]">{c.phone}</div>}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex flex-wrap gap-1">
                          {c.projects.length === 0 ? (
                            <span className="text-muted-foreground">None</span>
                          ) : (
                            c.projects.map((p) => (
                              <Badge key={p.projectId} variant="outline" className="text-[10px] border-sidebar-border text-white">
                                {p.projectCode}
                              </Badge>
                            ))
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <button
                          type="button"
                          onClick={() => handleToggleActive(c)}
                          title="Click to toggle Active / Inactive"
                        >
                          {c.isActive ? (
                            <Badge className="bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 text-[10px]">
                              <CheckCircle2 className="w-3 h-3 mr-1" /> Active
                            </Badge>
                          ) : (
                            <Badge className="bg-zinc-500/20 text-zinc-300 border border-zinc-500/30 text-[10px]">
                              <XCircle className="w-3 h-3 mr-1" /> Inactive
                            </Badge>
                          )}
                        </button>
                      </td>
                      <td className="px-5 py-3.5 text-right space-x-1 whitespace-nowrap">
                        <Button size="sm" variant="ghost" onClick={() => openEditModal(c)} className="h-7 px-2.5 text-xs text-white hover:text-crimson">
                          <Edit3 className="w-3.5 h-3.5 mr-1" /> Edit
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => openClientHistory(c)} className="h-7 px-2.5 text-xs text-sky-400 hover:text-white">
                          <History className="w-3.5 h-3.5 mr-1" /> History ({c.totalSubmissions})
                        </Button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>

        {/* Simple Create / Edit Client Modal */}
        <Dialog open={formOpen} onOpenChange={setFormOpen}>
          <DialogContent className="max-w-lg bg-card border border-sidebar-border text-white">
            <DialogHeader>
              <DialogTitle className="text-lg font-headline text-white">
                {editingClient ? `Edit Client` : 'Add Client'}
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                Enter client contact details and select assigned studio projects.
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleSaveClient} className="space-y-4 text-xs">
              {formError && (
                <div className="p-3 rounded-lg bg-red-950/40 border border-red-800/60 text-red-200">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-muted-foreground font-semibold block mb-1">Client Name *</label>
                  <input
                    type="text"
                    required
                    value={clientName}
                    onChange={(e) => setClientName(e.target.value)}
                    placeholder="e.g. Netflix VFX"
                    className="w-full bg-sidebar border border-sidebar-border rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                  />
                </div>
                <div>
                  <label className="text-muted-foreground font-semibold block mb-1">Contact Person</label>
                  <input
                    type="text"
                    value={contactPerson}
                    onChange={(e) => setContactPerson(e.target.value)}
                    placeholder="Producer / Coordinator"
                    className="w-full bg-sidebar border border-sidebar-border rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                  />
                </div>
                <div>
                  <label className="text-muted-foreground font-semibold block mb-1">Email</label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="contact@client.com"
                    className="w-full bg-sidebar border border-sidebar-border rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                  />
                </div>
                <div>
                  <label className="text-muted-foreground font-semibold block mb-1">Phone</label>
                  <input
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+91 ..."
                    className="w-full bg-sidebar border border-sidebar-border rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                  />
                </div>
              </div>

              <div>
                <label className="text-muted-foreground font-semibold block mb-1.5">Project Assignment</label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-36 overflow-y-auto p-2.5 bg-sidebar/60 border border-sidebar-border rounded-lg">
                  {allProjects.map((p) => {
                    const checked = selectedProjectIds.includes(p.projectId);
                    return (
                      <label
                        key={p.projectId}
                        className={`flex items-center gap-2 p-1.5 rounded cursor-pointer border text-[11px] ${
                          checked ? 'bg-crimson/15 border-crimson/50 text-white' : 'border-sidebar-border/50 text-muted-foreground'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleProject(p.projectId)}
                          className="accent-crimson"
                        />
                        <span className="font-semibold text-white truncate">{p.projectCode}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="accent-crimson"
                />
                <span>Active Client</span>
              </label>

              {/* Expandable Optional Details */}
              <div className="border-t border-sidebar-border/60 pt-2">
                <button
                  type="button"
                  onClick={() => setShowOptional((prev) => !prev)}
                  className="flex items-center gap-1.5 text-[11px] text-muted-foreground hover:text-white font-semibold"
                >
                  {showOptional ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  Optional Details (Remarks)
                </button>
                {showOptional && (
                  <div className="mt-2">
                    <textarea
                      rows={2}
                      value={remarks}
                      onChange={(e) => setRemarks(e.target.value)}
                      placeholder="Optional delivery notes or remarks..."
                      className="w-full bg-sidebar border border-sidebar-border rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-crimson"
                    />
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setFormOpen(false)} className="text-xs">
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={saving} className="bg-crimson hover:bg-crimson/90 text-white text-xs">
                  {saving ? 'Saving...' : editingClient ? 'Save Changes' : 'Create Client'}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        {/* Client Submission History Modal */}
        <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
          <DialogContent className="max-w-3xl bg-card border border-sidebar-border text-white max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="text-lg font-headline text-white">
                {historyClient?.clientName} — Submission History
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                Previous deliverables and client decisions for this client.
              </DialogDescription>
            </DialogHeader>
            {historyLoading ? (
              <div className="py-10 text-center text-xs text-muted-foreground">Loading submissions...</div>
            ) : (
              <div className="border border-sidebar-border rounded-xl overflow-x-auto">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="bg-sidebar-accent/50 text-[10px] uppercase text-muted-foreground font-sans">
                    <tr>
                      <th className="px-4 py-2.5">Shot</th>
                      <th className="px-3 py-2.5">Project</th>
                      <th className="px-3 py-2.5">Version</th>
                      <th className="px-3 py-2.5">Status</th>
                      <th className="px-3 py-2.5">Submitted Date</th>
                      <th className="px-4 py-2.5">Remarks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-sidebar-border/60">
                    {historySubs.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground font-sans">
                          No submissions sent to this client yet.
                        </td>
                      </tr>
                    ) : (
                      historySubs.map((s) => (
                        <tr key={s.submissionId}>
                          <td className="px-4 py-2.5 font-bold text-white">{s.shotCode}</td>
                          <td className="px-3 py-2.5 text-muted-foreground font-sans">{s.projectCode} ({s.stageName})</td>
                          <td className="px-3 py-2.5 text-white">{s.versionLabel}</td>
                          <td className="px-3 py-2.5 font-sans"><ClientStatusBadge status={s.clientStatus} /></td>
                          <td className="px-3 py-2.5 text-[11px] font-sans text-muted-foreground">{formatClientDate(s.sentDate)}</td>
                          <td className="px-4 py-2.5 text-[11px] font-sans text-white/90">{s.clientFeedback || s.remarks || '-'}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </DashboardLayout>
  );
}
