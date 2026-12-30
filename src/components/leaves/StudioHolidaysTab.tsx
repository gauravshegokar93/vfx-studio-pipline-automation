"use client";

import React, { useState } from 'react';
import {
  Sparkles,
  Plus,
  Edit3,
  XCircle,
  History,
  CheckCircle2,
  Users,
  Calendar,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { leaveService } from '@/services/leaveService';
import type { HolidayAuditEntry, LeaveDayPortion, StudioHoliday, WeeklyOffPolicyRow } from '@/lib/types';

interface StudioHolidaysTabProps {
  holidays: StudioHoliday[];
  activeEmployeeCount: number;
  canManageHolidays: boolean;
  holidayTypes?: string[];
  weeklyOffPolicy?: WeeklyOffPolicyRow[];
  loading: boolean;
  onRefresh: () => Promise<void> | void;
}

const DEFAULT_HOLIDAY_TYPES = [
  'Studio Holiday',
  'Festival Holiday',
  'National Holiday',
  'Restricted Holiday',
  'Half-Day Event',
];

export function StudioHolidaysTab({
  holidays,
  activeEmployeeCount,
  canManageHolidays,
  holidayTypes,
  weeklyOffPolicy,
  loading,
  onRefresh,
}: StudioHolidaysTabProps) {
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [yearFilter, setYearFilter] = useState<string>('ALL');

  // Create / Edit modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editingHoliday, setEditingHoliday] = useState<StudioHoliday | null>(null);
  const [name, setName] = useState('');
  const [holidayType, setHolidayType] = useState('Studio Holiday');
  const [description, setDescription] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [dayPortion, setDayPortion] = useState<LeaveDayPortion>('FULL_DAY');
  const [publishNow, setPublishNow] = useState(true);
  const [editRemarks, setEditRemarks] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Weekly Off Policy modal state
  const [policyOpen, setPolicyOpen] = useState(false);
  const [selectedOffDays, setSelectedOffDays] = useState<number[]>([0]);
  const [policySaving, setPolicySaving] = useState(false);

  // Cancel modal state
  const [cancelTarget, setCancelTarget] = useState<StudioHoliday | null>(null);
  const [cancelRemarks, setCancelRemarks] = useState('');
  const [cancelling, setCancelling] = useState(false);

  // Audit history modal state
  const [auditTarget, setAuditTarget] = useState<StudioHoliday | null>(null);
  const [auditItems, setAuditItems] = useState<HolidayAuditEntry[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);

  const availableYears = Array.from(
    new Set(holidays.map((h) => h.startDate.slice(0, 4)).filter(Boolean))
  ).sort();

  const visibleHolidays = holidays.filter((h) => {
    const matchStatus = statusFilter === 'ALL' ? true : h.status === statusFilter;
    const matchYear = yearFilter === 'ALL' ? true : h.startDate.startsWith(yearFilter);
    return matchStatus && matchYear;
  });

  const openCreateModal = () => {
    setEditingHoliday(null);
    setName('');
    setHolidayType('Studio Holiday');
    setDescription('');
    setStartDate('');
    setEndDate('');
    setDayPortion('FULL_DAY');
    setPublishNow(true);
    setEditRemarks('');
    setFormOpen(true);
  };

  const openEditModal = (h: StudioHoliday) => {
    setEditingHoliday(h);
    setName(h.name);
    setHolidayType(h.holidayType || 'Studio Holiday');
    setDescription(h.description || '');
    setStartDate(h.startDate);
    setEndDate(h.endDate);
    setDayPortion(h.dayPortion);
    setPublishNow(h.status === 'Published');
    setEditRemarks('');
    setFormOpen(true);
  };

  const openPolicyModal = () => {
    const currentOffs = (weeklyOffPolicy || []).filter((r) => r.isWeeklyOff).map((r) => r.dayOfWeek);
    setSelectedOffDays(currentOffs.length > 0 ? currentOffs : [0]);
    setPolicyOpen(true);
  };

  const handleSavePolicy = async () => {
    setPolicySaving(true);
    try {
      await leaveService.updateWeeklyOffPolicy({ weeklyOffDays: selectedOffDays, policyLabel: 'Weekly Off' });
      toast({ title: 'Weekly Off Policy Saved', description: 'Calendar and working-day calculations updated.' });
      setPolicyOpen(false);
      await onRefresh();
    } catch (err: any) {
      toast({
        title: 'Policy Update Failed',
        description: err?.response?.data?.message || err?.message || 'Unable to save policy',
        variant: 'destructive',
      });
    } finally {
      setPolicySaving(false);
    }
  };

  const handlePortionChange = (val: LeaveDayPortion) => {
    setDayPortion(val);
    if ((val === 'FIRST_HALF' || val === 'SECOND_HALF') && startDate) {
      setEndDate(startDate);
    }
  };

  const handleStartDateChange = (val: string) => {
    setStartDate(val);
    if (dayPortion === 'FIRST_HALF' || dayPortion === 'SECOND_HALF' || !endDate || endDate < val) {
      setEndDate(val);
    }
  };

  const handleSaveHoliday = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !startDate) {
      toast({ title: 'Missing Fields', description: 'Holiday name and start date are required.', variant: 'destructive' });
      return;
    }
    const finalEnd = dayPortion === 'FULL_DAY' ? endDate || startDate : startDate;
    setSubmitting(true);
    try {
      if (editingHoliday) {
        await leaveService.updateStudioHoliday(editingHoliday.id, {
          name: name.trim(),
          holidayType,
          description: description.trim() || undefined,
          startDate,
          endDate: finalEnd,
          dayPortion,
          publish: publishNow,
          remarks: editRemarks.trim() || 'Holiday updated',
        });
        toast({ title: 'Holiday Updated', description: `${name.trim()} updated successfully.` });
      } else {
        await leaveService.createStudioHoliday({
          name: name.trim(),
          holidayType,
          description: description.trim() || undefined,
          startDate,
          endDate: finalEnd,
          dayPortion,
          publish: publishNow,
        });
        toast({
          title: publishNow ? 'Studio Holiday Published' : 'Draft Holiday Saved',
          description: `${name.trim()} saved.`,
        });
      }
      setFormOpen(false);
      await onRefresh();
    } catch (err: any) {
      toast({
        title: 'Holiday Save Failed',
        description: err?.response?.data?.message || err?.message || 'Unable to save studio holiday',
        variant: 'destructive',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmCancel = async () => {
    if (!cancelTarget) return;
    if (!cancelRemarks.trim()) {
      toast({ title: 'Remarks Required', description: 'Cancellation remarks are mandatory for holiday audit trail.', variant: 'destructive' });
      return;
    }
    setCancelling(true);
    try {
      await leaveService.cancelStudioHoliday(cancelTarget.id, cancelRemarks.trim());
      toast({ title: 'Holiday Cancelled', description: `${cancelTarget.name} marked as Cancelled.` });
      setCancelTarget(null);
      setCancelRemarks('');
      await onRefresh();
    } catch (err: any) {
      toast({
        title: 'Cancellation Failed',
        description: err?.response?.data?.message || err?.message || 'Unable to cancel holiday',
        variant: 'destructive',
      });
    } finally {
      setCancelling(false);
    }
  };

  const openAuditModal = async (h: StudioHoliday) => {
    setAuditTarget(h);
    setAuditLoading(true);
    setAuditItems([]);
    try {
      const res = await leaveService.getHolidayAudit(h.id);
      setAuditItems(res.items || []);
    } catch (err: any) {
      toast({
        title: 'Failed to Load Audit History',
        description: err?.response?.data?.message || err?.message || 'Unable to load audit log',
        variant: 'destructive',
      });
    } finally {
      setAuditLoading(false);
    }
  };

  return (
    <Card className="bg-card border border-sidebar-border p-4 md:p-5 space-y-4">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-sky-400" /> Studio-Wide Holiday Calendar
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Published holidays automatically exclude studio off-days from leave duration &amp; monthly resource availability ({activeEmployeeCount} active employees).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canManageHolidays && (
            <>
              <Select value={yearFilter} onValueChange={setYearFilter}>
                <SelectTrigger className="w-[120px] h-9 bg-black/40 border-sidebar-border text-xs">
                  <SelectValue placeholder="All Years" />
                </SelectTrigger>
                <SelectContent className="bg-card border-sidebar-border text-white">
                  <SelectItem value="ALL">All Years</SelectItem>
                  {availableYears.map((yr) => (
                    <SelectItem key={yr} value={yr}>{yr}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="w-[140px] h-9 bg-black/40 border-sidebar-border text-xs">
                  <SelectValue placeholder="All Statuses" />
                </SelectTrigger>
                <SelectContent className="bg-card border-sidebar-border text-white">
                  <SelectItem value="ALL">All Statuses</SelectItem>
                  <SelectItem value="Published">Published</SelectItem>
                  <SelectItem value="Draft">Draft</SelectItem>
                  <SelectItem value="Cancelled">Cancelled</SelectItem>
                </SelectContent>
              </Select>
              <Button size="sm" variant="outline" onClick={openPolicyModal} className="border-violet-500/40 text-violet-200 hover:bg-violet-500/15 h-9 text-xs">
                Weekly Off Policy
              </Button>
              <Button size="sm" onClick={openCreateModal} className="bg-sky-600 hover:bg-sky-700 text-white gap-1.5 h-9">
                <Plus className="w-4 h-4" /> Declare Holiday
              </Button>
            </>
          )}
        </div>
      </div>

      {loading ? (
        <div className="py-12 text-center text-sm text-muted-foreground">Loading studio holidays...</div>
      ) : visibleHolidays.length === 0 ? (
        <div className="py-12 text-center border border-dashed border-sidebar-border rounded-lg text-sm text-muted-foreground">
          No studio holidays match the current filter.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="border-sidebar-border hover:bg-transparent">
                <TableHead className="text-xs">Holiday Name</TableHead>
                <TableHead className="text-xs">Date(s)</TableHead>
                <TableHead className="text-xs">Portion</TableHead>
                <TableHead className="text-xs text-right">Days</TableHead>
                <TableHead className="text-xs text-right">Capacity Impact</TableHead>
                <TableHead className="text-xs">Status</TableHead>
                {canManageHolidays && <TableHead className="text-xs text-right">HR Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleHolidays.map((h) => (
                <TableRow key={h.id} className="border-sidebar-border/70">
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-white text-sm">{h.name}</span>
                      <Badge variant="outline" className="text-[10px] border-sidebar-border text-zinc-300">
                        {h.holidayType || 'Studio Holiday'}
                      </Badge>
                    </div>
                    {h.description && <p className="text-xs text-muted-foreground">{h.description}</p>}
                    {h.status === 'Cancelled' && h.cancelRemarks && (
                      <p className="text-[11px] text-red-300/80 mt-0.5">Cancelled note: {h.cancelRemarks}</p>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs text-zinc-200 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5 text-sky-400" />
                      {h.startDate === h.endDate ? h.startDate : `${h.startDate} → ${h.endDate}`}
                    </span>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className="text-[11px] border-sky-500/40 text-sky-200 bg-sky-500/10">
                      {h.dayPortionLabel}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs font-bold text-white">
                    {h.holidayDays.toFixed(1)}d
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs text-muted-foreground">
                    {h.status === 'Published' ? (
                      <span className="inline-flex items-center gap-1 text-sky-300">
                        <Users className="w-3 h-3" /> {h.capacityImpactPersonDays?.toFixed(1)} emp-days
                      </span>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={cn(
                        'text-[10px] font-semibold',
                        h.status === 'Published' && 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
                        h.status === 'Draft' && 'bg-purple-500/15 text-purple-300 border-purple-500/40',
                        h.status === 'Cancelled' && 'bg-zinc-700/40 text-zinc-400 border-zinc-600/40'
                      )}
                    >
                      {h.status}
                    </Badge>
                  </TableCell>
                  {canManageHolidays && (
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {h.status !== 'Cancelled' && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => openEditModal(h)}
                            className="h-7 px-2 text-xs border-sidebar-border gap-1"
                          >
                            <Edit3 className="w-3 h-3" /> Edit
                          </Button>
                        )}
                        {h.status !== 'Cancelled' && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setCancelTarget(h);
                              setCancelRemarks('');
                            }}
                            className="h-7 px-2 text-xs border-red-500/40 text-red-300 hover:bg-red-500/15 gap-1"
                          >
                            <XCircle className="w-3 h-3" /> Cancel
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => openAuditModal(h)}
                          className="h-7 px-2 text-xs text-muted-foreground hover:text-white gap-1"
                        >
                          <History className="w-3 h-3" /> Audit
                        </Button>
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Create / Edit Holiday Dialog */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="bg-card border-sidebar-border text-white max-w-md">
          <DialogHeader>
            <DialogTitle>{editingHoliday ? 'Edit Studio Holiday' : 'Declare Studio Holiday'}</DialogTitle>
            <DialogDescription>
              Published holidays apply across all eligible employees and automatically exclude holiday time from working-day &amp; leave totals.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveHoliday} className="space-y-4">
            <div className="space-y-1.5">
              <Label>Holiday Name *</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Diwali Holiday / Studio Maintenance Half-Day"
                className="bg-black/40 border-sidebar-border"
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Holiday Type *</Label>
                <Select value={holidayType} onValueChange={setHolidayType}>
                  <SelectTrigger className="bg-black/40 border-sidebar-border">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-card border-sidebar-border text-white">
                    {(holidayTypes && holidayTypes.length > 0 ? holidayTypes : DEFAULT_HOLIDAY_TYPES).map((ht) => (
                      <SelectItem key={ht} value={ht}>{ht}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Holiday Portion *</Label>
                <Select value={dayPortion} onValueChange={(v) => handlePortionChange(v as LeaveDayPortion)}>
                  <SelectTrigger className="bg-black/40 border-sidebar-border">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-card border-sidebar-border text-white">
                    <SelectItem value="FULL_DAY">Full Day</SelectItem>
                    <SelectItem value="FIRST_HALF">1st Half Holiday (Morning)</SelectItem>
                    <SelectItem value="SECOND_HALF">2nd Half Holiday (Afternoon)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Start Date *</Label>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => handleStartDateChange(e.target.value)}
                  className="bg-black/40 border-sidebar-border"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label>End Date *</Label>
                <Input
                  type="date"
                  value={dayPortion === 'FULL_DAY' ? endDate : startDate}
                  min={startDate || undefined}
                  disabled={dayPortion !== 'FULL_DAY'}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="bg-black/40 border-sidebar-border disabled:opacity-60"
                  required
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Description / Notice</Label>
              <Textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional studio-wide holiday message..."
                className="bg-black/40 border-sidebar-border"
              />
            </div>

            {editingHoliday && (
              <div className="space-y-1.5">
                <Label>Update Remarks (Audit Trail)</Label>
                <Input
                  value={editRemarks}
                  onChange={(e) => setEditRemarks(e.target.value)}
                  placeholder="Reason for schedule update"
                  className="bg-black/40 border-sidebar-border"
                />
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={publishNow}
                onChange={(e) => setPublishNow(e.target.checked)}
                className="rounded border-sidebar-border bg-black/40 accent-sky-500"
              />
              Publish immediately (visible studio-wide and deducted from capacity)
            </label>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setFormOpen(false)} className="border-sidebar-border">
                Cancel
              </Button>
              <Button type="submit" disabled={submitting} className="bg-sky-600 hover:bg-sky-700 text-white gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                {submitting ? 'Saving...' : editingHoliday ? 'Update Holiday' : publishNow ? 'Publish Holiday' : 'Save Draft'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Configurable Weekly-Off Policy Modal */}
      <Dialog open={policyOpen} onOpenChange={setPolicyOpen}>
        <DialogContent className="bg-card border-sidebar-border text-white max-w-md">
          <DialogHeader>
            <DialogTitle>Studio Weekly-Off Policy</DialogTitle>
            <DialogDescription>
              Configure default non-working weekly off days. Sunday is active by default; changes apply dynamically across holiday calendars and availability calculations.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-2">
            {(weeklyOffPolicy && weeklyOffPolicy.length > 0
              ? weeklyOffPolicy
              : [
                  { dayOfWeek: 0, dayName: 'Sunday', isWeeklyOff: true, policyLabel: 'Weekly Off' },
                  { dayOfWeek: 1, dayName: 'Monday', isWeeklyOff: false, policyLabel: 'Working Day' },
                  { dayOfWeek: 2, dayName: 'Tuesday', isWeeklyOff: false, policyLabel: 'Working Day' },
                  { dayOfWeek: 3, dayName: 'Wednesday', isWeeklyOff: false, policyLabel: 'Working Day' },
                  { dayOfWeek: 4, dayName: 'Thursday', isWeeklyOff: false, policyLabel: 'Working Day' },
                  { dayOfWeek: 5, dayName: 'Friday', isWeeklyOff: false, policyLabel: 'Working Day' },
                  { dayOfWeek: 6, dayName: 'Saturday', isWeeklyOff: false, policyLabel: 'Working Day' },
                ]
            ).map((d) => {
              const checked = selectedOffDays.includes(d.dayOfWeek);
              return (
                <label
                  key={d.dayOfWeek}
                  className={cn(
                    'flex items-center gap-2 rounded border px-3 py-2 text-xs cursor-pointer',
                    checked ? 'border-violet-500/50 bg-violet-500/15 text-violet-100' : 'border-sidebar-border bg-black/30 text-zinc-300'
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => {
                      if (e.target.checked) setSelectedOffDays((prev) => Array.from(new Set([...prev, d.dayOfWeek])));
                      else setSelectedOffDays((prev) => prev.filter((x) => x !== d.dayOfWeek));
                    }}
                    className="accent-violet-500"
                  />
                  <span className="font-medium">{d.dayName}</span>
                </label>
              );
            })}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPolicyOpen(false)} className="border-sidebar-border">
              Cancel
            </Button>
            <Button disabled={policySaving} onClick={handleSavePolicy} className="bg-violet-600 hover:bg-violet-700 text-white">
              {policySaving ? 'Saving...' : 'Save Weekly Off Policy'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cancel Holiday Modal */}
      <Dialog open={Boolean(cancelTarget)} onOpenChange={(o) => !o && setCancelTarget(null)}>
        <DialogContent className="bg-card border-sidebar-border text-white max-w-md">
          <DialogHeader>
            <DialogTitle className="text-red-300">Cancel Studio Holiday</DialogTitle>
            <DialogDescription>
              Cancel <strong>{cancelTarget?.name}</strong>. Previous history is preserved in audit logs and studio working capacity will restore for those dates.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label>Mandatory Cancellation Remarks *</Label>
            <Textarea
              rows={3}
              value={cancelRemarks}
              onChange={(e) => setCancelRemarks(e.target.value)}
              placeholder="Explain why this studio holiday is being cancelled..."
              className="bg-black/40 border-sidebar-border"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelTarget(null)} className="border-sidebar-border">
              Keep Holiday
            </Button>
            <Button
              disabled={cancelling}
              onClick={handleConfirmCancel}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {cancelling ? 'Cancelling...' : 'Confirm Cancellation'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Holiday Audit History Modal */}
      <Dialog open={Boolean(auditTarget)} onOpenChange={(o) => !o && setAuditTarget(null)}>
        <DialogContent className="bg-card border-sidebar-border text-white max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <History className="w-4 h-4 text-sky-400" />
              Audit History — {auditTarget?.name}
            </DialogTitle>
            <DialogDescription>
              Immutable HR audit trail of holiday creation, edits, publication, and cancellation.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 max-h-[55vh] overflow-y-auto">
            {auditLoading ? (
              <p className="text-xs text-muted-foreground py-6 text-center">Loading audit entries...</p>
            ) : auditItems.length === 0 ? (
              <p className="text-xs text-muted-foreground py-6 text-center">No audit entries recorded.</p>
            ) : (
              auditItems.map((a) => (
                <div key={a.AuditId} className="rounded border border-sidebar-border bg-black/30 p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant="outline" className="text-[10px] border-sky-500/40 text-sky-200">
                      {a.ActionType}
                    </Badge>
                    <span className="text-[11px] font-mono text-muted-foreground">
                      {String(a.CreatedDate || '').slice(0, 19).replace('T', ' ')}
                    </span>
                  </div>
                  <p className="text-xs text-white">Actor: {a.ActorName || 'System'}</p>
                  {a.Remarks && <p className="text-xs text-zinc-300">Remarks: {a.Remarks}</p>}
                </div>
              ))
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAuditTarget(null)} className="border-sidebar-border">
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
