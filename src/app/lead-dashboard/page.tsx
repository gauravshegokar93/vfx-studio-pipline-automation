"use client";

import React, { useState, useEffect, useCallback } from 'react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useLuminaStore } from '@/lib/store';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Users, Clock, Zap, Film, AlertTriangle, ShieldCheck, RefreshCw, CheckCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { 
  Dialog, 
  DialogContent, 
  DialogHeader, 
  DialogTitle, 
  DialogTrigger,
  DialogFooter,
  DialogDescription
} from '@/components/ui/dialog';
import { toast } from '@/hooks/use-toast';
import { CreateTaskDialog } from '@/components/tasks/create-task-dialog';
import { taskService, TaskItem, UserItem } from '@/services/taskService';

export default function LeadDashboardPage() {
  const { currentUser } = useLuminaStore();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [users, setUsers] = useState<UserItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [selectedTask, setSelectedTask] = useState<TaskItem | null>(null);
  const [selectedArtist, setSelectedArtist] = useState<any | null>(null);
  const [assigning, setAssigning] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [allTasks, allUsers] = await Promise.all([
        taskService.getAllTasks(),
        taskService.getUsers()
      ]);
      setTasks(allTasks);
      setUsers(allUsers);
    } catch (err) {
      console.error('[LeadDashboardPage] Error loading data:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const activeLeads = users.filter(u => u.isActive && (u.roleName === 'Lead' || u.roleId === 4));
  const activeArtists = users.filter(u => u.isActive && (u.roleName === 'Artist' || u.roleId === 5));

  const unassignedCount = tasks.filter(t => !t.assignedArtistId && t.status === 'Unassigned').length;
  const assignedCount = tasks.filter(t => t.assignedArtistId || t.status === 'Assigned').length;

  const [adjustModalOpen, setAdjustModalOpen] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [targetBid, setTargetBid] = useState<number>(0);
  const [remarks, setRemarks] = useState<string>('');
  const [selectedAdjustUserId, setSelectedAdjustUserId] = useState<number | null>(null);
  const [adjustEligibleArtists, setAdjustEligibleArtists] = useState<any[]>([]);
  const [loadingAdjustArtists, setLoadingAdjustArtists] = useState(false);
  const [eligibleArtists, setEligibleArtists] = useState<any[]>([]);
  const [loadingEligible, setLoadingEligible] = useState(false);

  const handleOpenAssign = async (task: TaskItem) => {
    setSelectedTask(task);
    setSelectedArtist(null);
    setAssignModalOpen(true);
    setLoadingEligible(true);
    try {
      const eligible = await taskService.getEligibleArtists(task.taskId);
      // Filter out already assigned users
      const assignedIds = new Set();
      if (task.assignedArtistId) assignedIds.add(String(task.assignedArtistId));
      if (task.assignmentsJson) {
        try {
          const parsed = typeof task.assignmentsJson === 'string' ? JSON.parse(task.assignmentsJson) : task.assignmentsJson;
          if (Array.isArray(parsed)) parsed.forEach((a: any) => assignedIds.add(String(a.userId)));
        } catch {}
      }
      const filtered = eligible.filter((a: any) => !assignedIds.has(String(a.userId || a.id || a.UserId)));
      setEligibleArtists(filtered);
    } catch (err) {
      toast({ title: 'Error', description: 'Failed to load eligible users', variant: 'destructive' });
      setEligibleArtists([]);
    } finally {
      setLoadingEligible(false);
    }
  };

  const handleAssignArtist = async () => {
    if (!selectedTask || !selectedArtist) {
      toast({ title: 'Validation Error', description: 'Please select an assignee.', variant: 'destructive' });
      return;
    }

    setAssigning(true);
    const selectedUserId = selectedArtist.userId || selectedArtist.id || selectedArtist.UserId;
    const selectedName = selectedArtist.fullName || selectedArtist.FullName;
    const res = await taskService.assignTask({
      taskId: selectedTask.taskId,
      userId: parseInt(String(selectedUserId), 10),
      targetHours: selectedTask.estimatedHours || 0,
      remarks: 'Assigned via Lead Dashboard'
    });
    setAssigning(false);

    if (res.success) {
      toast({ title: 'Success', description: `${selectedTask.taskCode} assigned to ${selectedName}` });
      setAssignModalOpen(false);
      loadData();
    } else {
      toast({ title: 'Assignment Error', description: res.message, variant: 'destructive' });
    }
  };

  const handleOpenAdjustModal = async (task: TaskItem) => {
    setSelectedTask(task);
    setRemarks('');
    setAdjustModalOpen(true);
    setLoadingAdjustArtists(true);

    let assignedList: { userId: number; artistName: string; targetHours: number }[] = [];
    if (task.assignmentsJson) {
      try {
        const parsed = typeof task.assignmentsJson === 'string' ? JSON.parse(task.assignmentsJson) : task.assignmentsJson;
        if (Array.isArray(parsed)) {
          assignedList = parsed.map((a: any) => ({
            userId: Number(a.userId),
            artistName: a.artistName || 'Artist',
            targetHours: Number(a.targetHours) || 0
          }));
        }
      } catch (err) {}
    }
    if (assignedList.length === 0 && task.assignedArtistId) {
      assignedList = [{
        userId: Number(task.assignedArtistId),
        artistName: task.assignedArtist || 'Artist',
        targetHours: Number(task.targetHours) || 0
      }];
    }

    const defaultUserId = assignedList.length > 0 ? assignedList[0].userId : null;
    const defaultBid = assignedList.length > 0 ? (assignedList[0].targetHours / 8) : (task.targetBid || 0);

    setSelectedAdjustUserId(defaultUserId);
    setTargetBid(defaultBid);

    try {
      const eligible = await taskService.getEligibleArtists(task.taskId);
      setAdjustEligibleArtists(eligible || []);
      if (!defaultUserId && eligible && eligible.length > 0) {
        setSelectedAdjustUserId(eligible[0].userId || eligible[0].id);
      }
    } catch (err) {
      console.error('[handleOpenAdjustModal] Error fetching eligible artists:', err);
    } finally {
      setLoadingAdjustArtists(false);
    }
  };

  const handleExecuteAdjustTarget = async () => {
    if (!selectedTask) return;
    if (!selectedAdjustUserId) {
      toast({ title: 'Validation Error', description: 'Please select an artist to adjust or assign target.', variant: 'destructive' });
      return;
    }
    setAdjusting(true);
    try {
      await taskService.adjustTarget(selectedTask.taskId, {
        userId: selectedAdjustUserId,
        targetBid: targetBid,
        remarks: remarks
      });
      toast({ title: 'Assigned Bid Adjusted', description: `Assigned bid for ${selectedTask.taskCode} updated to ${targetBid.toFixed(2)} Bid.` });
      setAdjustModalOpen(false);
      loadData();
    } catch (err: any) {
      toast({ title: 'Update Failed', description: err.message, variant: 'destructive' });
    } finally {
      setAdjusting(false);
    }
  };

  return (
    <DashboardLayout>
      <div className="p-8 space-y-8 pb-20">
        <div className="flex justify-between items-end">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <Zap className="text-crimson w-5 h-5" />
              <span className="text-xs font-bold text-muted-foreground uppercase tracking-widest">Lead Assignment Center</span>
            </div>
            <h1 className="text-4xl font-headline text-white mb-2">Team Control Hub</h1>
            <p className="text-muted-foreground">Orchestrating artist allocation and technical QC for production groups.</p>
          </div>
          <div className="flex items-center gap-3">
            <Button variant="outline" size="sm" onClick={loadData} disabled={loading} className="gap-2 border-sidebar-border">
              <RefreshCw className={cn("w-4 h-4", loading && "animate-spin")} /> Refresh Hub
            </Button>
            <CreateTaskDialog />
          </div>
        </div>

        {/* Empty state banner if no active lead users in DB */}
        {activeLeads.length === 0 && (
          <Card className="bg-amber-500/10 border border-amber-500/20 p-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <AlertTriangle className="text-amber-400 w-5 h-5 shrink-0" />
              <p className="text-xs text-amber-200">
                Notice: There are currently zero users with the <strong>Lead</strong> role in database. Supervisors can delegate tasks directly from the Department Queue.
              </p>
            </div>
            <Badge variant="outline" className="border-amber-500/30 text-amber-400 text-[10px]">No Lead Users</Badge>
          </Card>
        )}

        <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
          <Card className="bg-card border-none p-6 shadow-xl relative overflow-hidden group">
            <p className="text-xs font-bold text-muted-foreground uppercase">Active Artists</p>
            <h3 className="text-3xl font-headline text-white mt-1">{activeArtists.length}</h3>
          </Card>
          <Card className="bg-card border-none p-6 shadow-xl relative overflow-hidden group">
            <p className="text-xs font-bold text-muted-foreground uppercase">Unassigned Tasks</p>
            <h3 className="text-3xl font-headline text-yellow-500 mt-1">{unassignedCount}</h3>
          </Card>
          <Card className="bg-card border-none p-6 shadow-xl relative overflow-hidden group">
            <p className="text-xs font-bold text-muted-foreground uppercase">Assigned Tasks</p>
            <h3 className="text-3xl font-headline text-green-400 mt-1">{assignedCount}</h3>
          </Card>
          <Card className="bg-card border-none p-6 shadow-xl relative overflow-hidden group">
            <p className="text-xs font-bold text-muted-foreground uppercase">Total Pipeline Bids</p>
            <h3 className="text-3xl font-headline text-blue-400 mt-1">{tasks.length}</h3>
          </Card>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-8">
          <div className="xl:col-span-2 space-y-8">
            <Card className="bg-card border-none shadow-2xl overflow-hidden">
              <CardHeader className="bg-sidebar-accent/30 border-b border-sidebar-border">
                <CardTitle className="text-white text-lg flex items-center gap-2 font-headline">
                  <Film className="text-crimson w-5 h-5" /> Pipeline Task Allocation Queue
                </CardTitle>
              </CardHeader>
              <Table>
                <TableHeader className="bg-sidebar-accent/50">
                  <TableRow className="border-sidebar-border h-14">
                    <TableHead className="pl-6">Shot / Task Code</TableHead>
                    <TableHead>Stage</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Assigned Artist</TableHead>
                    <TableHead className="pr-6 text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {tasks.slice(0, 15).map(task => (
                    <TableRow key={task.taskId} className="border-sidebar-border hover:bg-sidebar-accent/20 transition-colors h-16">
                      <TableCell className="pl-6">
                        <p className="font-bold text-white text-sm font-mono tracking-tighter">{task.taskCode}</p>
                        <p className="text-[10px] text-muted-foreground uppercase">{task.shotCode}</p>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-[10px] uppercase">{task.stageName || task.stage || 'General'}</Badge>
                      </TableCell>
                      <TableCell>
                        <Badge className={cn(
                          "text-[10px] uppercase font-bold",
                          task.status === 'Assigned' ? "bg-green-500/20 text-green-400" : "bg-sidebar-accent text-muted-foreground"
                        )}>{task.status}</Badge>
                      </TableCell>
                      <TableCell className="text-sm text-white font-medium">
                        {task.assignedArtist || <span className="text-yellow-500/80 text-xs italic">Unassigned</span>}
                      </TableCell>
                      <TableCell className="pr-6 text-right">
                        {!task.assignedArtistId ? (
                          <Button size="sm" variant="outline" className="hover:text-crimson border-sidebar-border" onClick={() => handleOpenAssign(task)}>
                            Allocate
                          </Button>
                        ) : (
                          <Button size="sm" variant="outline" className="hover:bg-yellow-500 hover:text-white transition-all text-[10px] h-7 border-sidebar-border" onClick={() => handleOpenAdjustModal(task)}>
                            Adjust Assigned Bid
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                  {tasks.length === 0 && !loading && (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center py-12 text-muted-foreground italic text-xs">
                        No tasks currently in pipeline database.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </Card>
          </div>

          <div className="space-y-6">
            <Card className="bg-card border-none shadow-2xl p-6">
              <CardHeader className="p-0 mb-6">
                <CardTitle className="text-xs font-bold text-muted-foreground uppercase tracking-widest flex items-center justify-between">
                  Artist Roster ({activeArtists.length}) <Users className="w-4 h-4" />
                </CardTitle>
              </CardHeader>
              <div className="space-y-4 max-h-[350px] overflow-y-auto pr-2 custom-scrollbar">
                {activeArtists.map((artist) => (
                  <div key={artist.userId || artist.id} className="p-3 bg-sidebar-accent/30 rounded-xl border border-sidebar-border flex items-center justify-between">
                    <div>
                      <p className="text-sm font-bold text-white">{artist.fullName}</p>
                      <p className="text-[10px] text-muted-foreground">{artist.employeeCode} • {artist.departmentName || 'Artist'}</p>
                    </div>
                    <Badge variant="outline" className="text-[9px] uppercase border-green-500/30 text-green-400">Ready</Badge>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        </div>

        {/* Allocate Dialog */}
        <Dialog open={assignModalOpen} onOpenChange={setAssignModalOpen}>
          <DialogContent className="bg-sidebar border-sidebar-border text-white max-w-md">
            <DialogHeader>
              <DialogTitle className="font-headline">Assign Task: {selectedTask?.taskCode}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4 py-3">
              <p className="text-xs text-muted-foreground">Select an active user to assign this task:</p>
              {loadingEligible ? (
                <div className="text-center py-4 text-muted-foreground text-xs">Loading eligible assignees...</div>
              ) : eligibleArtists.length === 0 ? (
                <div className="text-center py-4 text-muted-foreground text-xs font-bold border border-sidebar-border rounded-xl bg-sidebar-accent/20">
                  No eligible active users available for this task.
                </div>
              ) : (
                <div className="space-y-2 max-h-[200px] overflow-y-auto">
                  {eligibleArtists.map(artist => {
                    const artistId = artist.userId || artist.id || artist.UserId;
                    const isSelected = !!selectedArtist && (
                      String(selectedArtist.userId || selectedArtist.id || selectedArtist.UserId) === String(artistId)
                    );
                    return (
                      <div
                        key={artistId}
                        className={cn(
                          "p-3 rounded-xl border cursor-pointer flex justify-between items-center text-xs transition-all",
                          isSelected ? "bg-emerald-500/10 border-emerald-500 ring-1 ring-emerald-500 text-white" : "bg-sidebar-accent/30 border-sidebar-border hover:border-emerald-500/50"
                        )}
                        onClick={() => setSelectedArtist(artist)}
                      >
                        <span>
                          <span className="font-bold">{artist.FullName || artist.fullName}</span>
                          <span className="text-muted-foreground ml-1">({artist.RoleName || artist.roleName || 'User'} • {artist.DepartmentName || artist.departmentName || 'General'})</span>
                        </span>
                        <div className="flex items-center gap-2">
                          {isSelected && <span className="text-emerald-500 font-bold text-[10px] uppercase">Selected</span>}
                          {isSelected ? (
                            <CheckCircle className="w-5 h-5 text-emerald-500" />
                          ) : (
                            <div className="w-5 h-5 rounded-full border border-sidebar-border" />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setAssignModalOpen(false)}>Cancel</Button>
              <Button className="bg-crimson text-white font-bold" onClick={handleAssignArtist} disabled={assigning}>
                {assigning ? 'Assigning...' : 'Assign'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Adjust Target Modal */}
        <Dialog open={adjustModalOpen} onOpenChange={setAdjustModalOpen}>
          <DialogContent className="bg-sidebar border-sidebar-border text-white max-w-lg">
            <DialogHeader>
              <DialogTitle className="text-2xl font-headline flex items-center gap-3">
                <Clock className="text-yellow-400" /> Adjust Assigned Bid: {selectedTask?.taskCode}
              </DialogTitle>
              <DialogDescription className="hidden">Form to adjust assigned bid.</DialogDescription>
            </DialogHeader>

            {(() => {
              const assignedArtistsList: { userId: number; artistName: string; targetHours: number }[] = (() => {
                if (selectedTask?.assignmentsJson) {
                  try {
                    const parsed = typeof selectedTask.assignmentsJson === 'string' ? JSON.parse(selectedTask.assignmentsJson) : selectedTask.assignmentsJson;
                    if (Array.isArray(parsed)) return parsed.map((a: any) => ({
                      userId: Number(a.userId),
                      artistName: a.artistName || 'Artist',
                      targetHours: Number(a.targetHours) || 0
                    }));
                  } catch (err) {}
                }
                if (selectedTask?.assignedArtistId) {
                  return [{
                    userId: Number(selectedTask.assignedArtistId),
                    artistName: selectedTask.assignedArtist || 'Artist',
                    targetHours: Number(selectedTask.targetHours) || 0
                  }];
                }
                return [];
              })();

              const otherEligibleArtists = adjustEligibleArtists.filter(
                (ea: any) => !assignedArtistsList.some(aa => aa.userId === Number(ea.userId || ea.id))
              );

              const estBid = selectedTask?.estimatedBid !== undefined && selectedTask?.estimatedBid !== null
                ? selectedTask.estimatedBid
                : (selectedTask?.estimatedHours ? selectedTask.estimatedHours / 8 : 0);

              const otherTargetHours = assignedArtistsList
                .filter(a => a.userId !== selectedAdjustUserId)
                .reduce((sum, a) => sum + a.targetHours, 0);

              const otherTargetBid = otherTargetHours / 8;
              const maxAllowedBid = Math.max(0, estBid - otherTargetBid);
              const isOverAllocated = targetBid > maxAllowedBid + 0.001;
              const isSelectedArtistAssigned = assignedArtistsList.some(a => a.userId === selectedAdjustUserId);

              const totalAssignedBid = assignedArtistsList.reduce((sum, a) => sum + a.targetHours, 0) / 8;
              const availableRemainingBid = Math.max(0, estBid - totalAssignedBid);

              return (
                <div className="space-y-6 py-4">
                  {/* Context Stats */}
                  <div className="grid grid-cols-2 gap-4">
                    <div className="bg-sidebar-accent/50 p-4 rounded-xl border border-sidebar-border">
                      <p className="text-muted-foreground uppercase font-bold text-[10px]">Assigned Artist(s)</p>
                      <div className="text-white font-bold text-sm flex flex-col gap-1 mt-1">
                        {assignedArtistsList.length > 0 ? (
                          assignedArtistsList.map((a, i) => (
                            <div key={i} className="flex items-center gap-2">
                              <Users className="w-4 h-4 text-blue-400 shrink-0" />
                              <span>{a.artistName} <span className="text-muted-foreground text-[10px] font-normal ml-1">({(a.targetHours / 8).toFixed(2)} Bid)</span></span>
                            </div>
                          ))
                        ) : (
                          <span className="text-muted-foreground font-normal italic">Unassigned</span>
                        )}
                      </div>
                    </div>
                    <div className="bg-sidebar-accent/50 p-4 rounded-xl border border-sidebar-border">
                      <p className="text-muted-foreground uppercase font-bold text-[10px]">Original Bid</p>
                      <p className="text-white font-mono font-bold text-sm mt-1">{estBid.toFixed(2)} Bid</p>
                    </div>
                    <div className="bg-sidebar-accent/50 p-4 rounded-xl border border-sidebar-border">
                      <p className="text-muted-foreground uppercase font-bold text-[10px]">Total Assigned Bid</p>
                      <p className="text-blue-400 font-mono font-bold text-sm mt-1">{totalAssignedBid.toFixed(2)} Bid</p>
                    </div>
                    <div className="bg-sidebar-accent/50 p-4 rounded-xl border border-sidebar-border">
                      <p className="text-muted-foreground uppercase font-bold text-[10px]">Available Unassigned</p>
                      <p className="text-emerald-400 font-mono font-bold text-sm mt-1">{availableRemainingBid.toFixed(2)} Bid</p>
                    </div>
                  </div>

                  {/* Artist Selection */}
                  <div className="space-y-2">
                    <p className="text-xs uppercase font-bold text-muted-foreground">Select Artist to Adjust / Assign Bid</p>
                    {loadingAdjustArtists ? (
                      <div className="text-xs text-muted-foreground flex items-center gap-2 p-2">
                        <RefreshCw className="w-3 h-3 animate-spin text-yellow-400" /> Loading available artists...
                      </div>
                    ) : (
                      <select
                        value={selectedAdjustUserId || ''}
                        onChange={(e) => {
                          const uid = Number(e.target.value);
                          setSelectedAdjustUserId(uid);
                          const existing = assignedArtistsList.find(a => a.userId === uid);
                          if (existing) {
                            setTargetBid(existing.targetHours / 8);
                          } else {
                            const allAssignedHours = assignedArtistsList.reduce((sum, a) => sum + a.targetHours, 0);
                            const availableForNew = Math.max(0, estBid - (allAssignedHours / 8));
                            setTargetBid(availableForNew);
                          }
                        }}
                        className="w-full bg-sidebar-accent/60 border border-sidebar-border text-white text-sm p-3 rounded-xl focus:outline-none focus:ring-1 focus:ring-yellow-400"
                      >
                        <option value="" disabled>-- Select Artist --</option>
                        {assignedArtistsList.length > 0 && (
                          <optgroup label="Currently Assigned Artists">
                            {assignedArtistsList.map(a => (
                              <option key={`assigned-${a.userId}`} value={a.userId}>
                                {a.artistName} (Current: {(a.targetHours / 8).toFixed(2)} Bid)
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {otherEligibleArtists.length > 0 && (
                          <optgroup label="Other Eligible Artists (Assign Remaining Bid)">
                            {otherEligibleArtists.map(ea => (
                              <option key={`eligible-${ea.userId || ea.id}`} value={ea.userId || ea.id}>
                                {ea.fullName || ea.name} ({ea.roleName || ea.role || 'Artist'}) - {ea.departmentName || 'Dept'}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    )}
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1">
                      <span>{isSelectedArtistAssigned ? 'Adjusting existing artist allocation' : 'Creating new allocation for artist'}</span>
                      <span className="font-mono text-yellow-400 font-semibold">Max Available: {maxAllowedBid.toFixed(2)} Bid</span>
                    </div>
                  </div>

                  {/* Warning Area */}
                  {isOverAllocated && (
                    <div className="bg-red-500/10 border border-red-500/30 p-3 rounded-lg flex items-center gap-3">
                      <AlertTriangle className="w-5 h-5 text-red-500 shrink-0" />
                      <p className="text-xs text-red-400 font-medium">
                        Allocation exceeds available capacity. Maximum allowed for this artist is {maxAllowedBid.toFixed(2)} Bid.
                      </p>
                    </div>
                  )}

                  {/* Input */}
                  <div className="space-y-3">
                    <p className="text-xs uppercase font-bold text-muted-foreground">Assigned Bid for Selected Artist</p>
                    <div className="relative">
                      <input 
                        type="number" 
                        step="0.01" 
                        min="0.01"
                        value={targetBid} 
                        onChange={(e) => setTargetBid(parseFloat(e.target.value) || 0)}
                        className="bg-sidebar-accent/40 border-sidebar-border text-white text-lg font-mono py-6 pl-4 font-bold rounded-xl w-full focus:outline-none focus:ring-1 focus:ring-crimson"
                      />
                      <div className="absolute right-4 top-1/2 -translate-y-1/2 text-xs font-bold text-muted-foreground uppercase">Bid ({(targetBid * 8).toFixed(1)} Hours)</div>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <p className="text-xs uppercase font-bold text-muted-foreground">Remarks (Optional)</p>
                    <textarea 
                      value={remarks}
                      onChange={(e) => setRemarks(e.target.value)}
                      className="w-full bg-sidebar-accent/40 border-sidebar-border text-white text-sm p-3 rounded-xl min-h-[80px] focus:outline-none focus:ring-1 focus:ring-crimson resize-none"
                      placeholder="Reason for adjustment..."
                    />
                  </div>

                  <DialogFooter className="border-t border-sidebar-border pt-4 gap-2">
                    <Button variant="ghost" onClick={() => setAdjustModalOpen(false)} className="text-muted-foreground hover:text-white">Cancel</Button>
                    <Button
                      onClick={handleExecuteAdjustTarget}
                      disabled={adjusting || !selectedAdjustUserId || targetBid <= 0 || isOverAllocated}
                      className="bg-yellow-500 hover:bg-yellow-600 text-black font-bold px-8"
                    >
                      {adjusting ? <RefreshCw className="w-4 h-4 mr-2 animate-spin" /> : <Clock className="w-4 h-4 mr-2" />}
                      Save Adjustment
                    </Button>
                  </DialogFooter>
                </div>
              );
            })()}
          </DialogContent>
        </Dialog>
      </div>
    </DashboardLayout>
  );
}
