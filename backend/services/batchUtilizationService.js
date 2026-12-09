const { sql, config } = require('../config/db');
const {
  BID_HOURS,
  createTimedRequest,
  round2,
  calcPctOrNull,
  TIMELOG_HOURS_SQL
} = require('../utils/resourceReportHelper');
const {
  effectiveTaskStatusIdSql,
  TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL
} = require('../utils/taskStatusHelper');

const EFF_TASK_STATUS_SQL = effectiveTaskStatusIdSql('t', 'ta_agg');

/**
 * REPORT 6: Batch-wise Utilization Report
 * Authoritative mapping discovered in VFX_ERP:
 *   ImportBatch (ImportBatchID, BatchNo, BatchName, ImportStatus)
 *   ImportBatchRow (BatchRowID, ImportBatchID, ShotName, ClientShotName, Episode, Batch)
 * Joined deterministically via OUTER APPLY (SELECT TOP 1 ...) per Shot+Project+Sequence so each shot/task maps to at most one batch row without duplicating bids.
 */
async function getBatchUtilizationReport({ filters, scope, pagination }) {
  const pool = await sql.connect(config);

  const effStageId = scope.scopeLevel === 'studio' ? (filters.stageId || scope.stageId) : scope.stageId;
  const effArtistId = scope.scopeLevel === 'self' ? scope.artistId : filters.artistId;

  const taskWhere = [
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)'
  ];

  const req = createTimedRequest(pool);
  if (filters.projectId) {
    req.input('ProjectId', sql.BigInt, filters.projectId);
    taskWhere.push('pm.ProjectId = @ProjectId');
  }
  if (filters.importBatchId) {
    req.input('ImportBatchId', sql.BigInt, filters.importBatchId);
    taskWhere.push('ibr_m.ImportBatchID = @ImportBatchId');
  }
  if (filters.batch) {
    req.input('BatchCode', sql.NVarChar, filters.batch);
    taskWhere.push('LTRIM(RTRIM(ISNULL(ibr_m.Batch, \'\'))) = @BatchCode');
  }
  if (effStageId) {
    req.input('StageId', sql.BigInt, effStageId);
    taskWhere.push('t.WorkflowStageID = @StageId');
  }
  if (effArtistId) {
    req.input('ArtistId', sql.BigInt, effArtistId);
    taskWhere.push(`(
      EXISTS (SELECT 1 FROM TaskAssignment ta_f WHERE ta_f.TaskID = t.TaskID AND ta_f.UserID = @ArtistId)
      OR EXISTS (SELECT 1 FROM TimeLog tl_f WHERE tl_f.TaskID = t.TaskID AND tl_f.UserID = @ArtistId)
    )`);
  }
  if (filters.leadId) {
    req.input('LeadId', sql.BigInt, filters.leadId);
    taskWhere.push(`EXISTS (SELECT 1 FROM TaskAssignment ta_l WHERE ta_l.TaskID = t.TaskID AND ta_l.AssignedBy = @LeadId)`);
  }
  if (filters.statusId) {
    req.input('StatusId', sql.BigInt, filters.statusId);
    taskWhere.push(`(${EFF_TASK_STATUS_SQL}) = @StatusId`);
  }
  if (filters.hasDateFilter) {
    req.input('StartDate', sql.Date, filters.startDate);
    req.input('EndDate', sql.Date, filters.endDate);
    taskWhere.push(`(
      EXISTS (SELECT 1 FROM TimeLog tl_d WHERE tl_d.TaskID = t.TaskID AND tl_d.WorkDate BETWEEN @StartDate AND @EndDate)
      OR EXISTS (SELECT 1 FROM TaskAssignment ta_d WHERE ta_d.TaskID = t.TaskID AND CAST(ta_d.AssignedDate AS DATE) BETWEEN @StartDate AND @EndDate)
    )`);
  }
  if (filters.search) {
    req.input('Search', sql.NVarChar, `%${filters.search}%`);
    taskWhere.push(`(
      ibr_m.BatchName LIKE @Search
      OR ibr_m.BatchNo LIKE @Search
      OR ibr_m.Batch LIKE @Search
      OR pm.ProjectCode LIKE @Search
      OR pm.ProjectName LIKE @Search
    )`);
  }

  const assignArtistFilter = effArtistId ? 'AND ta.UserID = @ArtistId' : '';
  const assignDateFilter = filters.hasDateFilter ? 'AND CAST(ta.AssignedDate AS DATE) BETWEEN @StartDate AND @EndDate' : '';
  const timeArtistFilter = effArtistId ? 'AND tl.UserID = @ArtistId' : '';
  const timeDateFilter = filters.hasDateFilter ? 'AND tl.WorkDate BETWEEN @StartDate AND @EndDate' : '';

  const res = await req.query(`
    SELECT
      ISNULL(ibr_m.ImportBatchID, 0) AS importBatchId,
      ISNULL(ibr_m.BatchNo, 'UNBATCHED') AS batchNo,
      ISNULL(ibr_m.BatchName, 'Unmatched / Manual Shot') AS batchName,
      NULLIF(LTRIM(RTRIM(ibr_m.Batch)), '') AS batchCode,
      pm.ProjectId AS projectId,
      pm.ProjectCode AS projectCode,
      pm.ProjectName AS projectName,
      t.TaskID AS taskId,
      sm.ShotId AS shotId,
      t.WorkflowStageID AS stageId,
      ISNULL(wsm.StageName, 'General') AS departmentName,
      (${EFF_TASK_STATUS_SQL}) AS effectiveStatusId,
      ISNULL(t.EstimatedHours, 0) / ${BID_HOURS} AS estimatedBid,
      ISNULL(ta_scoped.ScopedTargetHours, 0) / ${BID_HOURS} AS assignedBid,
      ISNULL(tl_scoped.ScopedWorkedHours, 0) / ${BID_HOURS} AS utilizedBid,
      ISNULL(ta_agg.ArtistNames, 'Unassigned') AS assignedArtists,
      ISNULL(ibr_m.CreatedDate, t.CreatedDate) AS batchCreatedDate
    FROM TaskMaster t
    INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    INNER JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    INNER JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
    INNER JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
    LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
    OUTER APPLY (
      SELECT TOP 1
        ib.ImportBatchID,
        ib.BatchNo,
        ib.BatchName,
        ib.CreatedDate,
        ibr.Batch
      FROM ImportBatchRow ibr
      INNER JOIN ImportBatch ib ON ib.ImportBatchID = ibr.ImportBatchID
      WHERE ib.ProjectID = pm.ProjectId
        AND ib.ImportStatus = 'APPROVED'
        AND (ibr.ShotName = sm.ShotCode OR ibr.ClientShotName = sm.ShotCode)
      ORDER BY
        CASE WHEN (ibr.Episode = seq.SequenceCode OR ibr.Episode = rm.ReelName) THEN 0 ELSE 1 END ASC,
        ibr.CreatedDate DESC,
        ibr.BatchRowID DESC
    ) ibr_m
    LEFT JOIN (
      SELECT
        ta.TaskID,
        ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL},
        STRING_AGG(u.FullName, ', ') WITHIN GROUP (ORDER BY u.FullName) AS ArtistNames
      FROM TaskAssignment ta
      JOIN UserMaster u ON ta.UserID = u.UserId
      GROUP BY ta.TaskID
    ) ta_agg ON t.TaskID = ta_agg.TaskID
    LEFT JOIN (
      SELECT TaskID, SUM(ISNULL(TargetHours, 0)) AS ScopedTargetHours
      FROM TaskAssignment ta
      WHERE 1=1 ${assignArtistFilter} ${assignDateFilter}
      GROUP BY TaskID
    ) ta_scoped ON t.TaskID = ta_scoped.TaskID
    LEFT JOIN (
      SELECT TaskID, SUM(${TIMELOG_HOURS_SQL('tl')}) AS ScopedWorkedHours
      FROM TimeLog tl
      WHERE 1=1 ${timeArtistFilter} ${timeDateFilter}
      GROUP BY TaskID
    ) tl_scoped ON t.TaskID = tl_scoped.TaskID
    WHERE ${taskWhere.join(' AND ')}
    ORDER BY batchCreatedDate DESC, pm.ProjectCode ASC, sm.ShotId ASC
  `);

  // Aggregate Task-level rows into Batch groups without duplicating Shots or Bids
  const batchMap = new Map();
  for (const r of res.recordset || []) {
    const key = `${r.importBatchId}|${r.batchCode || ''}`;
    if (!batchMap.has(key)) {
      batchMap.set(key, {
        importBatchId: Number(r.importBatchId),
        batchNo: r.batchNo,
        batchName: r.batchName,
        batchCode: r.batchCode,
        projectId: Number(r.projectId),
        projectCode: r.projectCode,
        projectName: r.projectName,
        batchCreatedDate: r.batchCreatedDate,
        departments: new Set(),
        artists: new Set(),
        shotIds: new Set(),
        totalTasks: 0,
        completedTasks: 0,
        reworkTasks: 0,
        reviewTasks: 0,
        inProgressTasks: 0,
        estimatedBid: 0,
        assignedBid: 0,
        utilizedBid: 0
      });
    }

    const b = batchMap.get(key);
    b.departments.add(r.departmentName);
    if (r.assignedArtists && r.assignedArtists !== 'Unassigned') {
      r.assignedArtists.split(',').map((s) => s.trim()).filter(Boolean).forEach((n) => b.artists.add(n));
    }
    b.shotIds.add(Number(r.shotId));
    b.totalTasks += 1;
    const effStatus = r.effectiveStatusId ? Number(r.effectiveStatusId) : null;
    if (effStatus === 4) b.completedTasks += 1;
    else if (effStatus === 5) b.reworkTasks += 1;
    else if (effStatus === 3) b.reviewTasks += 1;
    else if (effStatus === 2) b.inProgressTasks += 1;

    b.estimatedBid = round2(b.estimatedBid + round2(r.estimatedBid));
    b.assignedBid = round2(b.assignedBid + round2(r.assignedBid));
    b.utilizedBid = round2(b.utilizedBid + round2(r.utilizedBid));
  }

  const batches = Array.from(batchMap.values()).map((b) => {
    const remainingBid = round2(b.assignedBid - b.utilizedBid);
    const completionPct = calcPctOrNull(b.completedTasks, b.totalTasks);
    let completionStatus = 'Not Started';
    if (b.totalTasks > 0 && b.completedTasks === b.totalTasks) completionStatus = 'Completed';
    else if (b.reworkTasks > 0) completionStatus = 'Rework Active';
    else if (b.reviewTasks > 0 && b.inProgressTasks === 0) completionStatus = 'In Review';
    else if (b.inProgressTasks > 0 || b.completedTasks > 0) completionStatus = 'In Progress';

    return {
      importBatchId: b.importBatchId,
      batchId: b.importBatchId,
      batchNo: b.batchNo,
      batchName: b.batchName,
      batchCode: b.batchCode,
      projectId: b.projectId,
      projectCode: b.projectCode,
      projectName: b.projectName,
      department: Array.from(b.departments).join(', '),
      artist: b.artists.size > 0 ? Array.from(b.artists).join(', ') : 'Unassigned',
      totalShots: b.shotIds.size,
      totalTasks: b.totalTasks,
      completedTasks: b.completedTasks,
      estimatedBid: b.estimatedBid,
      assignedBid: b.assignedBid,
      utilizedBid: b.utilizedBid,
      remainingBid,
      utilizationPct: calcPctOrNull(b.utilizedBid, b.assignedBid),
      completionPct,
      completionStatus,
      isOverUtilized: remainingBid < 0,
      createdDate: b.batchCreatedDate
    };
  });

  const grandAssigned = round2(batches.reduce((s, b) => s + b.assignedBid, 0));
  const grandUtilized = round2(batches.reduce((s, b) => s + b.utilizedBid, 0));
  const grandEstimated = round2(batches.reduce((s, b) => s + b.estimatedBid, 0));

  const { page, pageSize, offset } = pagination;
  const totalRecords = batches.length;
  const pagedItems = batches.slice(offset, offset + pageSize);

  return {
    success: true,
    reportType: 'batch-utilization',
    scope: scope.scopeLevel,
    batchSourceNote: 'Derived from existing ImportBatch + ImportBatchRow.Batch mapped deterministically at Shot+Project grain (no schema modification).',
    pagination: {
      page,
      pageSize,
      totalRecords,
      totalPages: Math.max(1, Math.ceil(totalRecords / pageSize))
    },
    grandTotal: {
      totalBatches: batches.length,
      totalShots: batches.reduce((s, b) => s + b.totalShots, 0),
      totalTasks: batches.reduce((s, b) => s + b.totalTasks, 0),
      completedTasks: batches.reduce((s, b) => s + b.completedTasks, 0),
      estimatedBid: grandEstimated,
      assignedBid: grandAssigned,
      utilizedBid: grandUtilized,
      remainingBid: round2(grandAssigned - grandUtilized),
      utilizationPct: calcPctOrNull(grandUtilized, grandAssigned)
    },
    items: pagedItems
  };
}

module.exports = {
  getBatchUtilizationReport
};
