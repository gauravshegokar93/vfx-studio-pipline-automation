"use client";

import React, { useState, useEffect } from 'react';
import { AppSidebar } from '@/components/layout/sidebar';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from '@/components/ui/table';
import { Upload, FileSpreadsheet, CheckCircle, AlertCircle, RefreshCw, Eye } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { formatDateLocal } from '@/lib/formatTime';
import { importService, ImportBatch, ImportRow } from '@/services/importService';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { useAuth } from '@/context/AuthContext';
import { useLuminaStore } from '@/lib/store';

const BID_SHEET_EDIT_ROLES = [
    'Super Admin',
    'Admin',
    'Production Head',
    'Project Manager',
    'Team Lead',
    'Lead'
];

export default function BidSheetImportPage() {
    const { toast } = useToast();
    const { role: authRole } = useAuth();
    const { currentUser } = useLuminaStore();
    const currentRole = currentUser?.roleName || currentUser?.role || authRole;
    const canEdit = Boolean(currentRole && BID_SHEET_EDIT_ROLES.includes(currentRole as string));

    const [file, setFile] = useState<File | null>(null);
    const [isUploading, setIsUploading] = useState(false);
    const [batches, setBatches] = useState<ImportBatch[]>([]);
    const [selectedBatch, setSelectedBatch] = useState<ImportBatch | null>(null);
    const [rows, setRows] = useState<ImportRow[]>([]);
    const [filter, setFilter] = useState<'ALL' | 'VALID' | 'INVALID'>('ALL');
    const [editingRow, setEditingRow] = useState<number | null>(null);
    const [editData, setEditData] = useState<Partial<ImportRow>>({});

    useEffect(() => {
        loadBatches();
    }, []);

    const loadBatches = async () => {
        try {
            const data = await importService.getBatches();
            setBatches(data);
        } catch (error: any) {
            toast({ title: 'Error loading batches', description: error.message, variant: 'destructive' });
        }
    };

    const loadRows = async (batchId: number) => {
        try {
            const data = await importService.getBatchRows(batchId);
            setRows(data);
        } catch (error: any) {
            toast({ title: 'Error loading rows', description: error.message, variant: 'destructive' });
        }
    };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files[0]) {
            setFile(e.target.files[0]);
        }
    };

    const handleUpload = async () => {
        if (!file) return;
        setIsUploading(true);
        try {
            const data = await importService.uploadExcel(file);
            const totalRecords = data?.TotalRecords ?? data?.data?.TotalRecords ?? 0;
            const batchId = data?.ImportBatchID ?? data?.data?.ImportBatchID;

            toast({ title: 'Upload successful', description: `Imported ${totalRecords} records.` });
            setFile(null);
            loadBatches();
            if (batchId) {
                const batch = await importService.getBatches().then(res => res.find(b => b.ImportBatchID === batchId));
                if (batch) selectBatch(batch);
            }
        } catch (error: any) {
            const errorMsg = error.response?.data?.message || error.message || 'An error occurred during upload';
            toast({ title: 'Upload failed', description: errorMsg, variant: 'destructive' });
        } finally {
            setIsUploading(false);
        }
    };

    const [isCreatingTasks, setIsCreatingTasks] = useState(false);
    const [taskSummary, setTaskSummary] = useState<any | null>(null);
    const [batchSummary, setBatchSummary] = useState<any | null>(null);

    const selectBatch = async (batch: ImportBatch) => {
        setSelectedBatch(batch);
        loadRows(batch.ImportBatchID);
        try {
            const summary = await importService.getBatchSummary(batch.ImportBatchID);
            setBatchSummary(summary);
        } catch (err) {
            setBatchSummary(null);
        }
    };

    const handleApprove = async () => {
        if (!selectedBatch) return;
        try {
            await importService.approveBatch(selectedBatch.ImportBatchID);
            toast({ title: 'Batch Approved successfully!' });
            loadBatches();
            const updated = await importService.getBatches().then(res => res.find(b => b.ImportBatchID === selectedBatch.ImportBatchID));
            if (updated) setSelectedBatch(updated);
        } catch (error: any) {
            toast({ title: 'Approval failed', description: error.message, variant: 'destructive' });
        }
    };

    const handleCreateTasks = async () => {
        if (!selectedBatch) return;
        setIsCreatingTasks(true);
        try {
            const res = await importService.createTasks(selectedBatch.ImportBatchID);
            setTaskSummary(res.data);
            toast({ 
                title: 'Tasks Created Successfully', 
                description: `Created ${res.data.tasksCreated} new tasks. ${res.data.tasksExisting} tasks already existed.`
            });
        } catch (error: any) {
            toast({ title: 'Task creation failed', description: error.message, variant: 'destructive' });
        } finally {
            setIsCreatingTasks(false);
        }
    };

    const startEditing = (row: ImportRow) => {
        if (!canEdit) return;
        setEditingRow(row.BatchRowID);
        setEditData({ ...row });
    };

    const handleBidChange = (field: 'RotoBid' | 'PaintBid' | 'CompBid' | 'CGBid', val: number) => {
        const next = { ...editData, [field]: val };
        const roto = field === 'RotoBid' ? val : (Number(next.RotoBid) || 0);
        const paint = field === 'PaintBid' ? val : (Number(next.PaintBid) || 0);
        const comp = field === 'CompBid' ? val : (Number(next.CompBid) || 0);
        const cg = field === 'CGBid' ? val : (Number(next.CGBid) || 0);
        next.TotalBid = roto + paint + comp + cg;
        setEditData(next);
    };

    const handleFrameChange = (field: 'HeadIn' | 'TailOut', val: number) => {
        const next = { ...editData, [field]: val };
        const h = field === 'HeadIn' ? val : next.HeadIn;
        const t = field === 'TailOut' ? val : next.TailOut;
        if (h !== undefined && t !== undefined && !isNaN(h) && !isNaN(t)) {
            next.FrameRange = String(t - h + 1);
        }
        setEditData(next);
    };

    const saveEdit = async () => {
        if (!editingRow || !canEdit) return;
        try {
            await importService.updateRow(editingRow, editData);
            setEditingRow(null);
            if (selectedBatch) {
                await loadRows(selectedBatch.ImportBatchID);
                try {
                    const summary = await importService.getBatchSummary(selectedBatch.ImportBatchID);
                    setBatchSummary(summary);
                } catch (e) {}
            }
            toast({ title: 'Shot and tasks synchronized successfully' });
        } catch (error: any) {
            const errorMessage = error.response?.data?.message || error.message || 'Failed to update row';
            toast({ title: 'Failed to update row', description: errorMessage, variant: 'destructive' });
        }
    };

    const revalidate = async () => {
        if (!selectedBatch) return;
        try {
            await importService.revalidateBatch(selectedBatch.ImportBatchID);
            loadBatches();
            loadRows(selectedBatch.ImportBatchID);
            const batch = await importService.getBatches().then(res => res.find(b => b.ImportBatchID === selectedBatch.ImportBatchID));
            if (batch) setSelectedBatch(batch);
            toast({ title: 'Revalidation complete' });
        } catch (error: any) {
            toast({ title: 'Revalidation failed', description: error.message, variant: 'destructive' });
        }
    };

    const filteredRows = rows.filter(r => filter === 'ALL' || r.ValidationStatus === filter);



    return (
        <div className="flex h-screen bg-background text-foreground">
            <AppSidebar />
            <main className="flex-1 overflow-auto p-8">
                <div className="flex justify-between items-center mb-8">
                    <div>
                        <h1 className="text-3xl font-headline tracking-tight">Bid Sheet Import</h1>
                        <p className="text-muted-foreground mt-1">Upload and validate client bid sheets before production.</p>
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
                    <Card>
                        <CardHeader>
                            <CardTitle>Upload Excel</CardTitle>
                        </CardHeader>
                        <CardContent>
                            <div className="flex flex-col gap-4">
                                <Input type="file" accept=".xlsx, .xls" onChange={handleFileChange} />
                                <Button onClick={handleUpload} disabled={!file || isUploading} className="w-full">
                                    {isUploading ? <RefreshCw className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
                                    Upload Bid Sheet
                                </Button>
                            </div>
                        </CardContent>
                    </Card>

                    <Card className="md:col-span-2">
                        <CardHeader>
                            <CardTitle>Recent Imports</CardTitle>
                        </CardHeader>
                        <CardContent>
                            <div className="flex gap-2 overflow-x-auto pb-2">
                                {batches.map(batch => (
                                    <Button 
                                        key={batch.ImportBatchID} 
                                        variant={selectedBatch?.ImportBatchID === batch.ImportBatchID ? "default" : "outline"}
                                        onClick={() => { selectBatch(batch); setTaskSummary(null); }}
                                        className="whitespace-nowrap"
                                    >
                                        <FileSpreadsheet className="mr-2 h-4 w-4" />
                                        {batch.BatchName} 
                                        <Badge variant="secondary" className="ml-2">{formatDateLocal(batch.StartedOn)}</Badge>
                                    </Button>
                                ))}
                            </div>
                        </CardContent>
                    </Card>
                </div>

                {selectedBatch && (
                    <div className="space-y-6">
                        <div className="grid grid-cols-4 gap-4">
                            <Card>
                                <CardContent className="pt-6">
                                    <div className="text-2xl font-bold">{selectedBatch.TotalRecords}</div>
                                    <p className="text-sm text-muted-foreground">Total Rows</p>
                                </CardContent>
                            </Card>
                            <Card>
                                <CardContent className="pt-6">
                                    <div className="text-2xl font-bold text-green-500">{selectedBatch.SuccessRecords}</div>
                                    <p className="text-sm text-muted-foreground">Valid Rows</p>
                                </CardContent>
                            </Card>
                            <Card>
                                <CardContent className="pt-6">
                                    <div className="text-2xl font-bold text-red-500">{selectedBatch.FailedRecords}</div>
                                    <p className="text-sm text-muted-foreground">Invalid Rows</p>
                                </CardContent>
                            </Card>
                            <Card>
                                <CardContent className="pt-6 flex items-center justify-between">
                                    <div>
                                        <div className="text-2xl font-bold">{selectedBatch.ImportStatus}</div>
                                        <p className="text-sm text-muted-foreground">Status</p>
                                    </div>
                                    <div className="flex gap-2">
                                        <Button onClick={revalidate} variant="outline" size="sm">
                                            <RefreshCw className="mr-2 h-4 w-4" /> Revalidate
                                        </Button>
                                        {selectedBatch.ImportStatus !== 'APPROVED' && selectedBatch.FailedRecords === 0 && (
                                            <Button onClick={handleApprove} variant="default" size="sm">
                                                Approve Batch
                                            </Button>
                                        )}
                                        {(selectedBatch.ImportStatus === 'APPROVED' || selectedBatch.ImportStatus === 'COMPLETED') && (
                                            <Button onClick={handleCreateTasks} disabled={isCreatingTasks} variant="default" size="sm">
                                                {isCreatingTasks ? <RefreshCw className="mr-2 h-4 w-4 animate-spin" /> : null}
                                                Create Production Tasks
                                            </Button>
                                        )}
                                    </div>
                                </CardContent>
                            </Card>
                        </div>

                        {batchSummary && (
                            <Card className="border-blue-500/30 bg-blue-500/5">
                                <CardHeader className="py-3 flex flex-row items-center justify-between">
                                    <CardTitle className="text-lg font-semibold flex items-center gap-2">
                                        <FileSpreadsheet className="h-5 w-5 text-blue-500" /> Excel Bid Sheet Summary — {batchSummary.projectName}
                                    </CardTitle>
                                    <div className="text-xs text-muted-foreground">
                                        Reel(s): <span className="font-bold text-foreground">{batchSummary.reels.join(', ') || 'N/A'}</span>
                                        {batchSummary.earliestETA && (
                                            <span className="ml-3">ETA Range: <span className="font-bold text-foreground">{batchSummary.earliestETA} to {batchSummary.latestETA || batchSummary.earliestETA}</span></span>
                                        )}
                                    </div>
                                </CardHeader>
                                <CardContent className="grid grid-cols-2 md:grid-cols-6 gap-4 text-center">
                                    <div className="bg-background p-3 rounded-md border">
                                        <div className="text-xl font-bold">{batchSummary.totalShots}</div>
                                        <div className="text-xs text-muted-foreground">Total Shots</div>
                                    </div>
                                    <div className="bg-background p-3 rounded-md border">
                                        <div className="text-xl font-bold text-indigo-500">{batchSummary.rotoHours}</div>
                                        <div className="text-xs text-muted-foreground">Roto Bid</div>
                                    </div>
                                    <div className="bg-background p-3 rounded-md border">
                                        <div className="text-xl font-bold text-cyan-500">{batchSummary.paintHours}</div>
                                        <div className="text-xs text-muted-foreground">Paint Bid</div>
                                    </div>
                                    <div className="bg-background p-3 rounded-md border">
                                        <div className="text-xl font-bold text-emerald-500">{batchSummary.compHours}</div>
                                        <div className="text-xs text-muted-foreground">Comp Bid</div>
                                    </div>
                                    <div className="bg-background p-3 rounded-md border">
                                        <div className="text-xl font-bold text-amber-500">{batchSummary.cgHours}</div>
                                        <div className="text-xs text-muted-foreground">CG Bid</div>
                                    </div>
                                    <div className="bg-background p-3 rounded-md border">
                                        <div className="text-xl font-bold text-primary">{batchSummary.totalHours}</div>
                                        <div className="text-xs text-muted-foreground">Total Bid</div>
                                    </div>
                                </CardContent>
                            </Card>
                        )}

                        {taskSummary && (

                            <Card className="border-primary/50 bg-primary/5">
                                <CardHeader className="py-3">
                                    <CardTitle className="text-lg font-semibold flex items-center gap-2">
                                        <CheckCircle className="h-5 w-5 text-green-500" /> Task Generation Summary
                                    </CardTitle>
                                </CardHeader>
                                <CardContent className="grid grid-cols-2 md:grid-cols-6 gap-4 text-center">
                                    <div className="bg-background p-3 rounded-md border">
                                        <div className="text-xl font-bold">{taskSummary.totalShots}</div>
                                        <div className="text-xs text-muted-foreground">Total Shots</div>
                                    </div>
                                    <div className="bg-background p-3 rounded-md border">
                                        <div className="text-xl font-bold text-blue-500">{taskSummary.tasksToCreate}</div>
                                        <div className="text-xs text-muted-foreground">Tasks to Create</div>
                                    </div>
                                    <div className="bg-background p-3 rounded-md border">
                                        <div className="text-xl font-bold text-amber-500">{taskSummary.tasksExisting}</div>
                                        <div className="text-xs text-muted-foreground">Already Existing</div>
                                    </div>
                                    <div className="bg-background p-3 rounded-md border">
                                        <div className="text-xl font-bold text-green-500">{taskSummary.tasksCreated}</div>
                                        <div className="text-xs text-muted-foreground">Tasks Created</div>
                                    </div>
                                    <div className="bg-background p-3 rounded-md border">
                                        <div className="text-xl font-bold text-muted-foreground">{taskSummary.skippedDepartments}</div>
                                        <div className="text-xs text-muted-foreground">Skipped Depts</div>
                                    </div>
                                    <div className="bg-background p-3 rounded-md border">
                                        <div className="text-xl font-bold text-red-500">{taskSummary.errors ? taskSummary.errors.length : 0}</div>
                                        <div className="text-xs text-muted-foreground">Errors</div>
                                    </div>
                                </CardContent>
                            </Card>
                        )}


                        <Card>
                            <CardHeader className="flex flex-row items-center justify-between py-4">
                                <CardTitle>Import Details</CardTitle>
                                <Select value={filter} onValueChange={(val: any) => setFilter(val)}>
                                    <SelectTrigger className="w-[180px]">
                                        <SelectValue placeholder="Filter Status" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="ALL">All Rows</SelectItem>
                                        <SelectItem value="VALID">Valid Only</SelectItem>
                                        <SelectItem value="INVALID">Invalid Only</SelectItem>
                                    </SelectContent>
                                </Select>
                            </CardHeader>
                            <CardContent className="p-0">
                                <div className="overflow-x-auto">
                                    <Table>
                                        <TableHeader>
                                            <TableRow>
                                                <TableHead>Row</TableHead>
                                                <TableHead>Validation</TableHead>
                                                <TableHead>Project</TableHead>
                                                <TableHead>Reel</TableHead>
                                                <TableHead>Shot</TableHead>
                                                <TableHead>Batch</TableHead>
                                                <TableHead>Department</TableHead>
                                                <TableHead>HeadIn</TableHead>
                                                <TableHead>TailOut</TableHead>
                                                <TableHead>Frame Range</TableHead>
                                                <TableHead>SOW</TableHead>
                                                <TableHead>Notes</TableHead>
                                                <TableHead>Vendor</TableHead>
                                                <TableHead>Complexity</TableHead>
                                                <TableHead>Roto</TableHead>
                                                <TableHead>Paint</TableHead>
                                                <TableHead>Comp</TableHead>
                                                <TableHead>CG</TableHead>
                                                <TableHead>Total</TableHead>
                                                <TableHead>ETA</TableHead>
                                                <TableHead>Status</TableHead>
                                                <TableHead>Actions</TableHead>
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {filteredRows.map(row => (
                                                <TableRow key={row.BatchRowID} className={row.ValidationStatus === 'INVALID' ? 'bg-red-500/5' : ''}>
                                                    <TableCell>{row.RowNumber}</TableCell>
                                                    <TableCell>
                                                        {row.ValidationStatus === 'VALID' ? (
                                                            <CheckCircle className="text-green-500 h-5 w-5" />
                                                        ) : (
                                                            <div className="flex items-center text-red-500" title={row.ValidationMessage}>
                                                                <AlertCircle className="h-5 w-5 mr-1" />
                                                                <span className="text-xs truncate max-w-[120px]">{row.ValidationMessage}</span>
                                                            </div>
                                                        )}
                                                    </TableCell>
                                                    {editingRow === row.BatchRowID ? (
                                                        <>
                                                            <TableCell><Input value={editData.Project || ''} onChange={e => setEditData({...editData, Project: e.target.value})} className="w-20" /></TableCell>
                                                            <TableCell><Input value={editData.Episode || ''} onChange={e => setEditData({...editData, Episode: e.target.value})} className="w-20" /></TableCell>
                                                            <TableCell><Input value={editData.ShotName || ''} onChange={e => setEditData({...editData, ShotName: e.target.value})} className="w-28" /></TableCell>
                                                            <TableCell><Input value={editData.Batch || ''} onChange={e => setEditData({...editData, Batch: e.target.value})} className="w-20" /></TableCell>
                                                            <TableCell><Input value={editData.Department || ''} onChange={e => setEditData({...editData, Department: e.target.value})} className="w-20" /></TableCell>
                                                            <TableCell><Input type="number" value={editData.HeadIn ?? 0} onChange={e => handleFrameChange('HeadIn', parseInt(e.target.value) || 0)} className="w-16" /></TableCell>
                                                            <TableCell><Input type="number" value={editData.TailOut ?? 0} onChange={e => handleFrameChange('TailOut', parseInt(e.target.value) || 0)} className="w-16" /></TableCell>
                                                            <TableCell><Input value={editData.FrameRange || ''} onChange={e => setEditData({...editData, FrameRange: e.target.value})} className="w-16" /></TableCell>
                                                            <TableCell><Input value={editData.SOW || ''} onChange={e => setEditData({...editData, SOW: e.target.value})} className="w-28" /></TableCell>
                                                            <TableCell><Input value={editData.Notes || ''} onChange={e => setEditData({...editData, Notes: e.target.value})} className="w-28" /></TableCell>
                                                            <TableCell><Input value={editData.Vendor || ''} onChange={e => setEditData({...editData, Vendor: e.target.value})} className="w-20" /></TableCell>
                                                            <TableCell><Input value={editData.Complexity || ''} onChange={e => setEditData({...editData, Complexity: e.target.value})} className="w-20" /></TableCell>
                                                            <TableCell><Input type="number" step="0.1" value={editData.RotoBid ?? 0} onChange={e => handleBidChange('RotoBid', parseFloat(e.target.value) || 0)} className="w-16" /></TableCell>
                                                            <TableCell><Input type="number" step="0.1" value={editData.PaintBid ?? 0} onChange={e => handleBidChange('PaintBid', parseFloat(e.target.value) || 0)} className="w-16" /></TableCell>
                                                            <TableCell><Input type="number" step="0.1" value={editData.CompBid ?? 0} onChange={e => handleBidChange('CompBid', parseFloat(e.target.value) || 0)} className="w-16" /></TableCell>
                                                            <TableCell><Input type="number" step="0.1" value={editData.CGBid ?? 0} onChange={e => handleBidChange('CGBid', parseFloat(e.target.value) || 0)} className="w-16" /></TableCell>
                                                            <TableCell><Input type="number" step="0.1" value={editData.TotalBid ?? 0} onChange={e => setEditData({...editData, TotalBid: parseFloat(e.target.value) || 0})} className="w-16" /></TableCell>
                                                            <TableCell><Input value={editData.ETA || ''} onChange={e => setEditData({...editData, ETA: e.target.value})} className="w-24" /></TableCell>
                                                            <TableCell><Input value={editData.Status || ''} onChange={e => setEditData({...editData, Status: e.target.value})} className="w-20" /></TableCell>
                                                            <TableCell>
                                                                <Button size="sm" onClick={saveEdit}>Save</Button>
                                                            </TableCell>
                                                        </>
                                                    ) : (
                                                        <>
                                                            <TableCell>{row.Project}</TableCell>
                                                            <TableCell>{row.Episode}</TableCell>
                                                            <TableCell className="font-mono text-xs">{row.ShotName || row.ClientShotName}</TableCell>
                                                            <TableCell>{row.Batch}</TableCell>
                                                            <TableCell>{row.Department}</TableCell>
                                                            <TableCell>{row.HeadIn}</TableCell>
                                                            <TableCell>{row.TailOut}</TableCell>
                                                            <TableCell>{row.FrameRange}</TableCell>
                                                            <TableCell className="max-w-[200px] truncate" title={row.SOW}>{row.SOW}</TableCell>
                                                            <TableCell className="max-w-[200px] truncate" title={row.Notes}>{row.Notes || '-'}</TableCell>
                                                            <TableCell>{row.Vendor}</TableCell>
                                                            <TableCell>
                                                                {row.Complexity ? (
                                                                    <Badge variant="outline" className={cn(
                                                                        "uppercase text-[10px] font-bold",
                                                                        row.Complexity === 'Hard' ? "text-red-400 border-red-400/30 bg-red-400/10" :
                                                                        row.Complexity === 'Mid' ? "text-yellow-400 border-yellow-400/30 bg-yellow-400/10" :
                                                                        "text-green-400 border-green-400/30 bg-green-400/10"
                                                                    )}>
                                                                        {row.Complexity}
                                                                    </Badge>
                                                                ) : '-'}
                                                            </TableCell>
                                                            <TableCell>{row.RotoBid}</TableCell>
                                                            <TableCell>{row.PaintBid}</TableCell>
                                                            <TableCell>{row.CompBid}</TableCell>
                                                            <TableCell>{row.CGBid}</TableCell>
                                                            <TableCell className="font-bold">{row.TotalBid}</TableCell>
                                                            <TableCell>{row.ETA}</TableCell>
                                                            <TableCell>{row.Status}</TableCell>
                                                            <TableCell>
                                                                {canEdit ? (
                                                                    <Button size="sm" variant="ghost" onClick={() => startEditing(row)}>
                                                                        Edit
                                                                    </Button>
                                                                ) : null}
                                                            </TableCell>
                                                        </>
                                                    )}
                                                </TableRow>
                                            ))}
                                            {filteredRows.length === 0 && (
                                                <TableRow>
                                                    <TableCell colSpan={22} className="text-center py-8 text-muted-foreground">
                                                        No rows match the current filter.
                                                    </TableCell>
                                                </TableRow>
                                            )}
                                        </TableBody>
                                    </Table>
                                </div>
                            </CardContent>
                        </Card>
                    </div>
                )}
            </main>
        </div>
    );
}
