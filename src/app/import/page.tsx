"use client";

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { AppSidebar } from '@/components/layout/sidebar';
import { usePersistentPageState, useScrollRestoration } from '@/hooks/usePersistentPageState';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from '@/components/ui/table';
import { Upload, FileSpreadsheet, CheckCircle, AlertCircle, RefreshCw, Eye, Search, X, MoreVertical, Ban, ShieldAlert } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { formatDateLocal } from '@/lib/formatTime';
import { importService, ImportBatch, ImportRow, BatchCancellationPreview, EffectiveImportStatus } from '@/services/importService';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { cn } from '@/lib/utils';
import { formatComplexity, getComplexityBadgeClass } from '@/lib/complexity';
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

const CANCEL_IMPORT_ROLES = [
    'Super Admin',
    'Admin'
];

function getEffectiveStatus(batch: ImportBatch | null | undefined): EffectiveImportStatus {
    if (!batch) return 'STAGED';
    if (batch.EffectiveStatus) return batch.EffectiveStatus;
    const raw = String(batch.ImportStatus || '').toUpperCase();
    if (raw === 'CANCELLED') return 'CANCELLED';
    if (raw === 'APPROVED') return 'APPROVED';
    if (Number(batch.FailedRecords || 0) > 0) return 'VALIDATION_FAILED';
    return 'STAGED';
}

function getStatusBadgeClass(status: EffectiveImportStatus): string {
    switch (status) {
        case 'TASKS_CREATED':
            return 'bg-emerald-950/60 text-emerald-300 border-emerald-700/50';
        case 'APPROVED':
            return 'bg-blue-950/60 text-blue-300 border-blue-700/50';
        case 'PARTIALLY_CREATED':
            return 'bg-amber-950/60 text-amber-300 border-amber-700/50';
        case 'NEEDS_REVIEW':
            return 'bg-orange-950/60 text-orange-300 border-orange-700/50';
        case 'VALIDATION_FAILED':
            return 'bg-red-950/60 text-red-300 border-red-700/50';
        case 'CANCELLED':
            return 'bg-zinc-900 text-zinc-400 border-zinc-700 line-through';
        case 'STAGED':
        default:
            return 'bg-slate-900 text-slate-300 border-slate-700';
    }
}

export default function BidSheetImportPage() {
    const { toast } = useToast();
    const { role: authRole } = useAuth();
    const { currentUser } = useLuminaStore();
    const currentRole = currentUser?.roleName || currentUser?.role || authRole;
    const canEdit = Boolean(currentRole && BID_SHEET_EDIT_ROLES.includes(currentRole as string));
    const canCancelImport = Boolean(
        (currentRole && CANCEL_IMPORT_ROLES.includes(currentRole as string)) ||
        currentUser?.permissions?.includes('import.cancel')
    );

    const [file, setFile] = useState<File | null>(null);
    const [isUploading, setIsUploading] = useState(false);
    const [batches, setBatches] = useState<ImportBatch[]>([]);
    const {
        state: importPageState,
        updateFields: updateImportPageState,
        hydrated,
    } = usePersistentPageState({
        pageKey: '/import',
        urlKeys: ['selectedBatchId', 'filter'],
        defaults: {
            recentSearch: '',
            filter: 'ALL' as 'ALL' | 'VALID' | 'INVALID',
            selectedBatchId: '',
        },
    });
    const recentSearch = importPageState.recentSearch;
    const filter = importPageState.filter;
    const setRecentSearch = (val: string) => updateImportPageState({ recentSearch: val });
    const setFilter = (val: 'ALL' | 'VALID' | 'INVALID') => updateImportPageState({ filter: val });
    const [selectedBatch, setSelectedBatch] = useState<ImportBatch | null>(null);
    const [rows, setRows] = useState<ImportRow[]>([]);
    const tableContainerRef = useRef<HTMLDivElement | null>(null);
    const [editingRow, setEditingRow] = useState<number | null>(null);
    const [editData, setEditData] = useState<Partial<ImportRow>>({});
    const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
    const [cancelPreviewLoading, setCancelPreviewLoading] = useState(false);
    const [cancelPreview, setCancelPreview] = useState<BatchCancellationPreview | null>(null);
    const [cancelReason, setCancelReason] = useState('');
    const [isCancelling, setIsCancelling] = useState(false);

    useEffect(() => {
        if (!hydrated) return;
        loadBatches();
    }, [hydrated]);

    const loadBatches = async () => {
        try {
            const data = await importService.getBatches();
            setBatches(data);
            if (importPageState.selectedBatchId && !selectedBatch) {
                const match = data.find((b) => String(b.ImportBatchID) === String(importPageState.selectedBatchId));
                if (match) {
                    setSelectedBatch(match);
                    loadRows(match.ImportBatchID);
                }
            }
        } catch (error: any) {
            toast({ title: 'Error loading batches', description: error.message, variant: 'destructive' });
        }
    };

    useScrollRestoration({
        pageKey: '/import',
        isReady: hydrated && batches.length >= 0,
        tableRef: tableContainerRef,
    });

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
        updateImportPageState({ selectedBatchId: String(batch.ImportBatchID) });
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
            const errorMsg = error.response?.data?.message || error.message || 'Approval failed';
            toast({ title: 'Approval failed', description: errorMsg, variant: 'destructive' });
        }
    };

    const handleCreateTasks = async () => {
        if (!selectedBatch) return;
        setIsCreatingTasks(true);
        try {
            const res = await importService.createTasks(selectedBatch.ImportBatchID);
            setTaskSummary(res.data);
            const existingCount = res.data.tasksExisting ?? res.data.tasksUpdated ?? 0;
            toast({ 
                title: 'Tasks Created Successfully', 
                description: `Created ${res.data.tasksCreated} new tasks. ${existingCount} existing tasks updated.`
            });
            const freshBatches = await importService.getBatches();
            setBatches(freshBatches);
            const updated = freshBatches.find(b => b.ImportBatchID === selectedBatch.ImportBatchID);
            if (updated) setSelectedBatch(updated);
        } catch (error: any) {
            const errorMsg = error.response?.data?.message || error.message || 'Failed to create production tasks';
            toast({ title: 'Task creation failed', description: errorMsg, variant: 'destructive' });
        } finally {
            setIsCreatingTasks(false);
        }
    };

    const openCancelDialog = async (batch: ImportBatch) => {
        if (!canCancelImport) return;
        setCancelReason('');
        setCancelPreview(null);
        setCancelDialogOpen(true);
        setCancelPreviewLoading(true);
        try {
            const preview = await importService.getCancellationPreview(batch.ImportBatchID);
            setCancelPreview(preview);
        } catch (error: any) {
            const msg = error.response?.data?.message || error.message || 'Unable to verify batch cancellation eligibility';
            toast({ title: 'Cancellation check failed', description: msg, variant: 'destructive' });
            setCancelDialogOpen(false);
        } finally {
            setCancelPreviewLoading(false);
        }
    };

    const confirmCancelImport = async () => {
        if (!cancelPreview || !cancelPreview.isCancellable) return;
        const cleanReason = cancelReason.trim();
        if (!cleanReason) {
            toast({ title: 'Reason required', description: 'Please enter a cancellation reason.', variant: 'destructive' });
            return;
        }
        setIsCancelling(true);
        try {
            const res = await importService.cancelBatch(cancelPreview.importBatchId, cleanReason);
            toast({
                title: res.alreadyCancelled ? 'Batch Already Cancelled' : 'Import Batch Cancelled',
                description: res.message
            });
            setCancelDialogOpen(false);
            setCancelReason('');
            const freshBatches = await importService.getBatches();
            setBatches(freshBatches);
            if (selectedBatch?.ImportBatchID === cancelPreview.importBatchId) {
                const updated = freshBatches.find(b => b.ImportBatchID === cancelPreview.importBatchId);
                if (updated) setSelectedBatch(updated);
            }
        } catch (error: any) {
            const msg = error.response?.data?.message || error.message || 'Failed to cancel import batch';
            toast({ title: 'Cancellation blocked', description: msg, variant: 'destructive' });
            if (error.response?.data?.details) {
                try {
                    const refreshed = await importService.getCancellationPreview(cancelPreview.importBatchId);
                    setCancelPreview(refreshed);
                } catch {}
            }
        } finally {
            setIsCancelling(false);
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
            const errorMsg = error.response?.data?.message || error.message || 'Revalidation failed';
            toast({ title: 'Revalidation failed', description: errorMsg, variant: 'destructive' });
        }
    };

    const filteredRows = rows.filter(r => filter === 'ALL' || r.ValidationStatus === filter);

    const recentImports = useMemo(() => {
        const query = recentSearch.trim().toLowerCase();
        return [...batches]
            .sort((a, b) => {
                const timeA = a.StartedOn ? new Date(a.StartedOn).getTime() : 0;
                const timeB = b.StartedOn ? new Date(b.StartedOn).getTime() : 0;
                const safeA = Number.isFinite(timeA) ? timeA : 0;
                const safeB = Number.isFinite(timeB) ? timeB : 0;
                if (safeB !== safeA) return safeB - safeA;
                return (b.ImportBatchID || 0) - (a.ImportBatchID || 0);
            })
            .filter((batch) => !query || (batch.BatchName || '').toLowerCase().includes(query));
    }, [batches, recentSearch]);



    return (
        <div className="flex h-screen bg-background text-foreground overflow-hidden">
            <AppSidebar />
            <main data-app-scroll-container="main" className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden p-8">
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
                        <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="flex items-center gap-2">
                                <CardTitle>Recent Imports</CardTitle>
                                <Badge variant="outline" className="border-sidebar-border text-xs text-muted-foreground font-mono">
                                    {recentImports.length}
                                </Badge>
                            </div>
                            <div className="relative w-full sm:w-64">
                                <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <Input
                                    type="text"
                                    value={recentSearch}
                                    onChange={(e) => setRecentSearch(e.target.value)}
                                    placeholder="Search Excel filename..."
                                    aria-label="Search recent imports"
                                    data-testid="recent-imports-search"
                                    className="h-8 pl-8 pr-7 text-xs bg-sidebar border-sidebar-border"
                                />
                                {recentSearch && (
                                    <button
                                        type="button"
                                        onClick={() => setRecentSearch('')}
                                        aria-label="Clear import search"
                                        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-white"
                                    >
                                        <X className="w-3.5 h-3.5" />
                                    </button>
                                )}
                            </div>
                        </CardHeader>
                        <CardContent>
                            <div
                                data-testid="recent-imports-list"
                                className="max-h-[210px] overflow-y-auto rounded-md border border-sidebar-border/60 divide-y divide-sidebar-border/40 bg-sidebar/30"
                            >
                                {batches.length === 0 ? (
                                    <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                                        No recent bid sheet imports found.
                                    </div>
                                ) : recentImports.length === 0 ? (
                                    <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                                        No imported files match &quot;{recentSearch.trim()}&quot;.
                                    </div>
                                ) : (
                                    recentImports.map((batch) => {
                                        const isSelected = selectedBatch?.ImportBatchID === batch.ImportBatchID;
                                        const effStatus = getEffectiveStatus(batch);
                                        const isEligibleToCancel = Boolean(canCancelImport && batch.IsCancellable);
                                        const showInvestigate = Boolean(
                                            canCancelImport &&
                                            !batch.IsCancellable &&
                                            (effStatus === 'TASKS_CREATED' || effStatus === 'PARTIALLY_CREATED' || effStatus === 'NEEDS_REVIEW')
                                        );
                                        return (
                                            <div
                                                key={batch.ImportBatchID}
                                                data-testid={`recent-import-row-${batch.ImportBatchID}`}
                                                className={cn(
                                                    "w-full flex items-center justify-between gap-2 px-3.5 py-2 transition-colors",
                                                    isSelected
                                                        ? "bg-crimson/15 border-l-2 border-l-crimson text-white"
                                                        : "hover:bg-sidebar-accent/60 text-zinc-200"
                                                )}
                                            >
                                                <button
                                                    type="button"
                                                    onClick={() => { selectBatch(batch); setTaskSummary(null); }}
                                                    className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                                                >
                                                    <FileSpreadsheet
                                                        className={cn(
                                                            "h-4 w-4 shrink-0",
                                                            effStatus === 'CANCELLED'
                                                                ? "text-zinc-500"
                                                                : isSelected
                                                                ? "text-crimson"
                                                                : "text-emerald-400"
                                                        )}
                                                    />
                                                    <span
                                                        className={cn(
                                                            "min-w-0 flex-1 truncate text-sm font-medium",
                                                            effStatus === 'CANCELLED' && "line-through text-zinc-400"
                                                        )}
                                                        title={batch.BatchName}
                                                    >
                                                        {batch.BatchName}
                                                    </span>
                                                </button>

                                                <div className="flex items-center gap-2 shrink-0">
                                                    <Badge
                                                        variant="outline"
                                                        className={cn("text-[10px] font-bold px-1.5 py-0", getStatusBadgeClass(effStatus))}
                                                        data-testid={`batch-status-${batch.ImportBatchID}`}
                                                    >
                                                        {effStatus}
                                                    </Badge>
                                                    <span className="text-xs font-mono tabular-nums text-muted-foreground">
                                                        {formatDateLocal(batch.StartedOn)}
                                                    </span>

                                                    <DropdownMenu>
                                                        <DropdownMenuTrigger asChild>
                                                            <Button
                                                                type="button"
                                                                variant="ghost"
                                                                size="icon"
                                                                className="h-7 w-7 text-muted-foreground hover:text-white"
                                                                aria-label={`Actions for ${batch.BatchName}`}
                                                                data-testid={`batch-actions-btn-${batch.ImportBatchID}`}
                                                            >
                                                                <MoreVertical className="h-3.5 w-3.5" />
                                                            </Button>
                                                        </DropdownMenuTrigger>
                                                        <DropdownMenuContent align="end" className="bg-card border-sidebar-border text-xs">
                                                            <DropdownMenuItem
                                                                onClick={() => { selectBatch(batch); setTaskSummary(null); }}
                                                                className="gap-2 cursor-pointer"
                                                            >
                                                                <Eye className="h-3.5 w-3.5" />
                                                                View Details
                                                            </DropdownMenuItem>
                                                            {isEligibleToCancel && (
                                                                <DropdownMenuItem
                                                                    onClick={() => openCancelDialog(batch)}
                                                                    className="gap-2 cursor-pointer text-red-400 focus:text-red-300"
                                                                    data-testid={`cancel-import-action-${batch.ImportBatchID}`}
                                                                >
                                                                    <Ban className="h-3.5 w-3.5" />
                                                                    Cancel Import
                                                                </DropdownMenuItem>
                                                            )}
                                                            {showInvestigate && (
                                                                <DropdownMenuItem
                                                                    onClick={() => openCancelDialog(batch)}
                                                                    className="gap-2 cursor-pointer text-amber-300 focus:text-amber-200"
                                                                    data-testid={`investigate-reversal-action-${batch.ImportBatchID}`}
                                                                >
                                                                    <ShieldAlert className="h-3.5 w-3.5" />
                                                                    Reversal Investigation
                                                                </DropdownMenuItem>
                                                            )}
                                                        </DropdownMenuContent>
                                                    </DropdownMenu>
                                                </div>
                                            </div>
                                        );
                                    })
                                )}
                            </div>
                        </CardContent>
                    </Card>
                </div>

                {selectedBatch && (() => {
                    const selectedEffStatus = getEffectiveStatus(selectedBatch);
                    const isCancelledBatch = selectedEffStatus === 'CANCELLED';
                    return (
                    <div className="space-y-6">
                        {isCancelledBatch && (
                            <Alert className="border-zinc-700 bg-zinc-900/70 text-zinc-200">
                                <Ban className="h-4 w-4 text-red-400" />
                                <AlertTitle className="font-bold">Import Batch Cancelled</AlertTitle>
                                <AlertDescription className="text-xs text-zinc-300 mt-1 space-y-1">
                                    <div>
                                        This batch has been permanently cancelled and excluded from production queues. Original import rows and audit records are preserved.
                                    </div>
                                    {selectedBatch.CancellationAudit && (
                                        <div className="text-zinc-400">
                                            Cancelled by <strong>{selectedBatch.CancellationAudit.cancelledByName || 'Admin'}</strong>
                                            {selectedBatch.CancellationAudit.cancelledAt ? ` on ${formatDateLocal(selectedBatch.CancellationAudit.cancelledAt)}` : ''}
                                            {selectedBatch.CancellationAudit.reason ? ` — Reason: "${selectedBatch.CancellationAudit.reason}"` : ''}
                                        </div>
                                    )}
                                </AlertDescription>
                            </Alert>
                        )}

                        {!isCancelledBatch && (selectedEffStatus === 'TASKS_CREATED' || selectedEffStatus === 'PARTIALLY_CREATED' || selectedEffStatus === 'NEEDS_REVIEW') && (
                            <Alert className="border-amber-700/50 bg-amber-950/30 text-amber-200">
                                <ShieldAlert className="h-4 w-4 text-amber-400" />
                                <AlertTitle className="font-bold">
                                    {selectedEffStatus === 'PARTIALLY_CREATED'
                                        ? 'Partially Created Production Tasks'
                                        : selectedEffStatus === 'NEEDS_REVIEW'
                                        ? 'Historical Ownership Requires Manual Review'
                                        : 'Production Tasks Already Created'}
                                </AlertTitle>
                                <AlertDescription className="text-xs text-amber-200/80 mt-1 flex flex-wrap items-center justify-between gap-2">
                                    <span>
                                        Created Tasks: <strong>{selectedBatch.CreatedTaskCount ?? 0}</strong> | Uncreated Tasks:{' '}
                                        <strong>{selectedBatch.UncreatedTaskCount ?? 0}</strong>. Direct cancellation is blocked to protect live tasks, assignments, and TimeLogs.
                                    </span>
                                    {canCancelImport && (
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            onClick={() => openCancelDialog(selectedBatch)}
                                            className="h-7 text-xs border-amber-600/60 bg-amber-950/50 hover:bg-amber-900/60 text-amber-100"
                                        >
                                            Open Reversal Investigation
                                        </Button>
                                    )}
                                </AlertDescription>
                            </Alert>
                        )}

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
                                <CardContent className="pt-6 flex items-center justify-between gap-2">
                                    <div>
                                        <Badge variant="outline" className={cn("text-sm font-bold px-2.5 py-0.5", getStatusBadgeClass(selectedEffStatus))}>
                                            {selectedEffStatus}
                                        </Badge>
                                        <p className="text-xs text-muted-foreground mt-1.5">
                                            Status {typeof selectedBatch.CreatedTaskCount === 'number' ? `(${selectedBatch.CreatedTaskCount} tasks)` : ''}
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap gap-2 justify-end">
                                        {!isCancelledBatch && (
                                            <Button onClick={revalidate} variant="outline" size="sm">
                                                <RefreshCw className="mr-2 h-4 w-4" /> Revalidate
                                            </Button>
                                        )}
                                        {!isCancelledBatch && selectedBatch.ImportStatus !== 'APPROVED' && selectedBatch.FailedRecords === 0 && (
                                            <Button onClick={handleApprove} variant="default" size="sm">
                                                Approve Batch
                                            </Button>
                                        )}
                                        {!isCancelledBatch && selectedBatch.ImportStatus === 'APPROVED' && (
                                            <Button onClick={handleCreateTasks} disabled={isCreatingTasks} variant="default" size="sm">
                                                {isCreatingTasks ? <RefreshCw className="mr-2 h-4 w-4 animate-spin" /> : null}
                                                Create Production Tasks
                                            </Button>
                                        )}
                                        {canCancelImport && selectedBatch.IsCancellable && (
                                            <Button
                                                type="button"
                                                variant="destructive"
                                                size="sm"
                                                onClick={() => openCancelDialog(selectedBatch)}
                                                data-testid="selected-batch-cancel-btn"
                                            >
                                                <Ban className="mr-1.5 h-3.5 w-3.5" />
                                                Cancel Import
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
                                <Table
                                    containerRef={tableContainerRef}
                                    dataTableScrollId="import-preview-table"
                                    containerClassName="max-h-[64vh]"
                                >
                                    <TableHeader sticky className="bg-[#1b1e25] border-b border-sidebar-border">
                                        <TableRow className="hover:bg-transparent">
                                            <TableHead className="sticky left-0 z-30 bg-[#1b1e25] border-r border-[#262932]">Row</TableHead>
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
                                            <TableHead className="sticky right-0 z-30 bg-[#1b1e25] border-l border-[#262932]">Actions</TableHead>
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
                                                            <TableCell>
                                                                <Input
                                                                    list="import-complexity-options"
                                                                    placeholder="Not Set"
                                                                    value={editData.Complexity || ''}
                                                                    onChange={e => setEditData({...editData, Complexity: e.target.value})}
                                                                    className="w-24"
                                                                />
                                                                <datalist id="import-complexity-options">
                                                                    <option value="Easy" />
                                                                    <option value="Medium" />
                                                                    <option value="Hard" />
                                                                </datalist>
                                                            </TableCell>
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
                                                                <Badge variant="outline" className={cn(
                                                                    "uppercase text-[10px] font-bold",
                                                                    getComplexityBadgeClass(row.Complexity)
                                                                )}>
                                                                    {formatComplexity(row.Complexity)}
                                                                </Badge>
                                                            </TableCell>
                                                            <TableCell>{row.RotoBid}</TableCell>
                                                            <TableCell>{row.PaintBid}</TableCell>
                                                            <TableCell>{row.CompBid}</TableCell>
                                                            <TableCell>{row.CGBid}</TableCell>
                                                            <TableCell className="font-bold">{row.TotalBid}</TableCell>
                                                            <TableCell>{row.ETA}</TableCell>
                                                            <TableCell>{row.Status}</TableCell>
                                                            <TableCell>
                                                                {canEdit && selectedEffStatus !== 'CANCELLED' ? (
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
                            </CardContent>
                        </Card>
                    </div>
                    );
                })()}

                {/* Safe Cancel / Reversal Investigation Confirmation Dialog */}
                <Dialog open={cancelDialogOpen} onOpenChange={setCancelDialogOpen}>
                    <DialogContent className="max-w-2xl bg-card border-sidebar-border text-white">
                        <DialogHeader>
                            <DialogTitle className="flex items-center gap-2">
                                {cancelPreview?.isCancellable ? (
                                    <Ban className="h-5 w-5 text-red-400" />
                                ) : (
                                    <ShieldAlert className="h-5 w-5 text-amber-400" />
                                )}
                                {cancelPreview?.isCancellable
                                    ? 'Confirm Safe Import Cancellation'
                                    : 'Controlled Reversal Investigation'}
                            </DialogTitle>
                            <DialogDescription className="text-xs text-muted-foreground">
                                {cancelPreview?.isCancellable
                                    ? 'Cancelling marks this batch as CANCELLED, preserves all import rows and audit logs, and blocks future approval or task creation.'
                                    : 'Direct cancellation is blocked because production tasks exist or task ownership requires manual review.'}
                            </DialogDescription>
                        </DialogHeader>

                        {cancelPreviewLoading ? (
                            <div className="py-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                                <RefreshCw className="h-4 w-4 animate-spin" />
                                Verifying batch status and production task ownership...
                            </div>
                        ) : cancelPreview ? (
                            <div className="space-y-4 text-xs">
                                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 rounded-md border border-sidebar-border bg-sidebar/40 p-3">
                                    <div className="col-span-2 sm:col-span-3">
                                        <span className="text-muted-foreground block">Original Excel Filename</span>
                                        <span className="font-semibold text-white break-all">{cancelPreview.fileName}</span>
                                    </div>
                                    <div>
                                        <span className="text-muted-foreground block">Batch ID</span>
                                        <span className="font-mono font-semibold text-white">
                                            #{cancelPreview.importBatchId} ({cancelPreview.batchNo})
                                        </span>
                                    </div>
                                    <div>
                                        <span className="text-muted-foreground block">Import Status</span>
                                        <Badge variant="outline" className={cn("mt-0.5 text-[10px] font-bold", getStatusBadgeClass(cancelPreview.effectiveStatus))}>
                                            {cancelPreview.effectiveStatus}
                                        </Badge>
                                    </div>
                                    <div>
                                        <span className="text-muted-foreground block">Created Task Count</span>
                                        <span className="font-mono font-bold text-white">
                                            {cancelPreview.createdTaskCount}
                                            {cancelPreview.expectedTaskCount > 0 ? ` / ${cancelPreview.expectedTaskCount}` : ''}
                                        </span>
                                    </div>
                                    <div>
                                        <span className="text-muted-foreground block">Total Rows</span>
                                        <span className="font-mono font-semibold text-white">{cancelPreview.totalRows}</span>
                                    </div>
                                    <div>
                                        <span className="text-muted-foreground block">Valid Rows</span>
                                        <span className="font-mono font-semibold text-emerald-400">{cancelPreview.validRows}</span>
                                    </div>
                                    <div>
                                        <span className="text-muted-foreground block">Invalid Rows</span>
                                        <span className="font-mono font-semibold text-red-400">{cancelPreview.invalidRows}</span>
                                    </div>
                                </div>

                                {!cancelPreview.isCancellable ? (
                                    <div className="space-y-3">
                                        <Alert className="border-amber-700/60 bg-amber-950/40 text-amber-200">
                                            <ShieldAlert className="h-4 w-4 text-amber-400" />
                                            <AlertTitle className="text-xs font-bold">Automatic Cancellation Blocked</AlertTitle>
                                            <AlertDescription className="text-xs mt-1 space-y-1">
                                                <div>{cancelPreview.blockReason || cancelPreview.ownershipReason}</div>
                                                <div>
                                                    Created Tasks: <strong>{cancelPreview.createdTaskCount}</strong> | Uncreated Tasks:{' '}
                                                    <strong>{cancelPreview.uncreatedTaskCount}</strong> | Ownership Check:{' '}
                                                    <span className="font-mono">{cancelPreview.ownershipMode}</span>
                                                </div>
                                            </AlertDescription>
                                        </Alert>

                                        {cancelPreview.linkedTasks && cancelPreview.linkedTasks.length > 0 && (
                                            <div className="max-h-48 overflow-y-auto rounded border border-sidebar-border/70">
                                                <Table>
                                                    <TableHeader>
                                                        <TableRow className="bg-sidebar">
                                                            <TableHead className="text-[11px]">Task Code</TableHead>
                                                            <TableHead className="text-[11px]">Stage</TableHead>
                                                            <TableHead className="text-[11px] text-right">Assignments</TableHead>
                                                            <TableHead className="text-[11px] text-right">Logged Hrs</TableHead>
                                                            <TableHead className="text-[11px]">Ownership</TableHead>
                                                        </TableRow>
                                                    </TableHeader>
                                                    <TableBody>
                                                        {cancelPreview.linkedTasks.map((t) => (
                                                            <TableRow key={t.taskId}>
                                                                <TableCell className="font-mono text-[11px]">{t.taskCode}</TableCell>
                                                                <TableCell className="text-[11px]">{t.stageName}</TableCell>
                                                                <TableCell className="text-[11px] text-right font-mono">{t.assignmentCount}</TableCell>
                                                                <TableCell className="text-[11px] text-right font-mono">{Number(t.loggedHours || 0).toFixed(2)}</TableCell>
                                                                <TableCell className="text-[10px] text-muted-foreground">{t.ownershipSource || 'TaskMaster'}</TableCell>
                                                            </TableRow>
                                                        ))}
                                                    </TableBody>
                                                </Table>
                                            </div>
                                        )}
                                    </div>
                                ) : (
                                    <div className="space-y-1.5">
                                        <label htmlFor="cancel-reason-input" className="text-xs font-semibold text-zinc-200 block">
                                            Cancellation Reason <span className="text-red-400">*</span>
                                        </label>
                                        <Textarea
                                            id="cancel-reason-input"
                                            value={cancelReason}
                                            onChange={(e) => setCancelReason(e.target.value)}
                                            placeholder="Explain why this import batch is being cancelled (e.g., wrong Excel sheet uploaded, duplicate package)..."
                                            rows={3}
                                            className="bg-sidebar border-sidebar-border text-xs text-white"
                                            data-testid="cancel-reason-textarea"
                                        />
                                    </div>
                                )}
                            </div>
                        ) : null}

                        <DialogFooter>
                            <Button
                                type="button"
                                variant="outline"
                                onClick={() => setCancelDialogOpen(false)}
                                disabled={isCancelling}
                            >
                                Close
                            </Button>
                            {cancelPreview?.isCancellable && (
                                <Button
                                    type="button"
                                    variant="destructive"
                                    onClick={confirmCancelImport}
                                    disabled={isCancelling || cancelReason.trim().length === 0}
                                    data-testid="confirm-cancel-import-btn"
                                >
                                    {isCancelling ? <RefreshCw className="mr-2 h-3.5 w-3.5 animate-spin" /> : <Ban className="mr-2 h-3.5 w-3.5" />}
                                    Confirm Cancel Import
                                </Button>
                            )}
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </main>
        </div>
    );
}
