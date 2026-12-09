const { sql, config } = require('../config/db');
const {
  BID_HOURS,
  createTimedRequest,
  round2,
  calcPctOrNull,
  TIMELOG_HOURS_SQL,
  normalizePagination
} = require('../utils/resourceReportHelper');
const {
  effectiveTaskStatusIdSql,
  TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL
} = require('../utils/taskStatusHelper');

const EFF_TASK_STATUS_SQL = effectiveTaskStatusIdSql('t', 'ta_agg');

/**
 * REPORT 3: Shot-wise Bid & Utilization Report
 * Aggregates TaskMaster (Show Bids = EstimatedHours / 8), TaskAssignment (AssignedBid), and TimeLog (UtilizedBid)
 * separately at Task grain before rolling up to Shot level — never multiplies Show Bids across multi-artist assignments.
 */
async function getShotUtilizationReport({ filters, scope, pagination }) {
  const pool = await sql.connect(config);

  const effStageId = scope.scopeLevel === 'studio' ? (filters.stageId || scope.stageId) : scope.stageId;
  const effArtistId = scope.scopeLevel === 'self' ? scope.artistId : filters.artistId;

  const taskWhere = [
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)'
  ];

  const bindParams = (req) => {
    if (filters.projectId) req.input('ProjectId', sql.BigInt, filters.projectId);
    if (filters.sequenceId) req.input('SequenceId', sql.BigInt, filters.sequenceId);
    if (effStageId) req.input('StageId', sql.BigInt, effStageId);
    if (effArtistId) req.input('ArtistId', sql.BigInt, effArtistId);
    if (filters.leadId) req.input('LeadId', sql.BigInt, filters.leadId);
    if (filters.statusId) req.input('StatusId', sql.BigInt, filters.statusId);
    if (filters.hasDateFilter) {
      req.input('StartDate', sql.Date, filters.startDate);
      req.input('EndDate', sql.Date, filters.endDate);
    }
    if (filters.shotCode) req.input('ShotSearch', sql.NVarChar, `%${filters.shotCode}%`);
    if (filters.search) req.input('Search', sql.NVarChar, `%${filters.search}%`);
    return req;
  };

  if (filters.projectId) taskWhere.push('pm.ProjectId = @ProjectId');
  if (filters.sequenceId) taskWhere.push('seq.SequenceId = @SequenceId');
  if (effStageId) taskWhere.push('t.WorkflowStageID = @StageId');
  if (effArtistId) {
    taskWhere.push(`(
      EXISTS (SELECT 1 FROM TaskAssignment ta_f WHERE ta_f.TaskID = t.TaskID AND ta_f.UserID = @ArtistId)
      OR EXISTS (SELECT 1 FROM TimeLog tl_f WHERE tl_f.TaskID = t.TaskID AND tl_f.UserID = @ArtistId)
    )`);
  }
  if (filters.leadId) {
    taskWhere.push(`EXISTS (SELECT 1 FROM TaskAssignment ta_l WHERE ta_l.TaskID = t.TaskID AND ta_l.AssignedBy = @LeadId)`);
  }
  if (filters.unassignedOnly) {
    taskWhere.push('(ISNULL(ta_agg.AssignmentCount, 0) = 0 AND ISNULL(t.StatusID, 1) != 4)');
  } else if (filters.statusId) {
    taskWhere.push(`(${EFF_TASK_STATUS_SQL}) = @StatusId`);
  }
  if (filters.hasDateFilter) {
    taskWhere.push(`(
      EXISTS (SELECT 1 FROM TimeLog tl_d WHERE tl_d.TaskID = t.TaskID AND tl_d.WorkDate BETWEEN @StartDate AND @EndDate)
      OR EXISTS (SELECT 1 FROM TaskAssignment ta_d WHERE ta_d.TaskID = t.TaskID AND CAST(ta_d.AssignedDate AS DATE) BETWEEN @StartDate AND @EndDate)
    )`);
  }
  if (filters.shotCode) {
    taskWhere.push('sm.ShotCode LIKE @ShotSearch');
  }
  if (filters.search) {
    taskWhere.push(`(
      sm.ShotCode LIKE @Search
      OR t.TaskCode LIKE @Search
      OR pm.ProjectCode LIKE @Search
      OR pm.ProjectName LIKE @Search
      OR seq.SequenceCode LIKE @Search
    )`);
  }

  const timeArtistFilter = effArtistId ? 'AND tl.UserID = @ArtistId' : '';
  const timeDateFilter = filters.hasDateFilter ? 'AND tl.WorkDate BETWEEN @StartDate AND @EndDate' : '';
  const assignArtistFilter = effArtistId ? 'AND ta.UserID = @ArtistId' : '';
  const assignDateFilter = filters.hasDateFilter ? 'AND CAST(ta.AssignedDate AS DATE) BETWEEN @StartDate AND @EndDate' : '';

  const req = bindParams(createTimedRequest(pool));
  const taskRes = await req.query(`
    SELECT
      t.TaskID AS taskId,
      t.TaskCode AS taskCode,
      t.TaskName AS taskName,
      t.ShotID AS shotId,
      sm.ShotCode AS shotCode,
      seq.SequenceId AS sequenceId,
      ISNULL(seq.SequenceCode, '-') AS sequenceCode,
      pm.ProjectId AS projectId,
      pm.ProjectCode AS projectCode,
      pm.ProjectName AS projectName,
      t.WorkflowStageID AS stageId,
      ISNULL(wsm.StageName, 'General') AS departmentName,
      (${EFF_TASK_STATUS_SQL}) AS effectiveStatusId,
      CASE
        WHEN ISNULL(ta_agg.AssignmentCount, 0) = 0 AND (${EFF_TASK_STATUS_SQL}) = 4 THEN ISNULL(st.StatusName, 'Completed')
        WHEN ISNULL(ta_agg.AssignmentCount, 0) = 0 THEN 'Unassigned'
        ELSE ISNULL(st.StatusName, 'Assigned')
      END AS taskStatus,
      ISNULL(t.EstimatedHours, 0) / ${BID_HOURS} AS showBid,
      ISNULL(ta_scoped.ScopedTargetHours, 0) / ${BID_HOURS} AS assignedBid,
      ISNULL(tl_scoped.ScopedWorkedHours, 0) / ${BID_HOURS} AS utilizedBid,
      ISNULL(ta_agg.ArtistNames, 'Unassigned') AS assignedArtists
    FROM TaskMaster t
    INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    INNER JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    INNER JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
    INNER JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
    LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
    LEFT JOIN (
      SELECT
        ta.TaskID,
        ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL},
        STRING_AGG(u.FullName, ', ') WITHIN GROUP (ORDER BY u.FullName) AS ArtistNames
      FROM TaskAssignment ta
      JOIN UserMaster u ON ta.UserID = u.UserId
      GROUP BY ta.TaskID
    ) ta_agg ON t.TaskID = ta_agg.TaskID
    LEFT JOIN StatusMaster st ON (${EFF_TASK_STATUS_SQL}) = st.StatusId
    LEFT JOIN (
      SELECT
        ta.TaskID,
        SUM(ISNULL(ta.TargetHours, 0)) AS ScopedTargetHours
      FROM TaskAssignment ta
      WHERE 1=1 ${assignArtistFilter} ${assignDateFilter}
      GROUP BY ta.TaskID
    ) ta_scoped ON t.TaskID = ta_scoped.TaskID
    LEFT JOIN (
      SELECT
        tl.TaskID,
        SUM(${TIMELOG_HOURS_SQL('tl')}) AS ScopedWorkedHours
      FROM TimeLog tl
      WHERE 1=1 ${timeArtistFilter} ${timeDateFilter}
      GROUP BY tl.TaskID
    ) tl_scoped ON t.TaskID = tl_scoped.TaskID
    WHERE ${taskWhere.join(' AND ')}
    ORDER BY pm.ProjectCode ASC, seq.SequenceCode ASC, sm.ShotCode ASC, t.TaskID ASC
  `);

  // Group task rows accurately into Shots without double-counting Shot Show Bids or Task Bids
  const shotMap = new Map();
  for (const r of taskRes.recordset || []) {
    const shotId = Number(r.shotId);
    if (!shotMap.has(shotId)) {
      shotMap.set(shotId, {
        shotId,
        shotCode: r.shotCode,
        sequenceId: Number(r.sequenceId),
        sequenceCode: r.sequenceCode,
        projectId: Number(r.projectId),
        projectCode: r.projectCode,
        projectName: r.projectName,
        departments: new Set(),
        assignedArtists: new Set(),
        showBids: 0,
        assignedBid: 0,
        utilizedBid: 0,
        remainingBid: 0,
        taskStatuses: new Set(),
        taskCount: 0,
        tasks: []
      });
    }

    const s = shotMap.get(shotId);
    const showBid = round2(r.showBid);
    const assignedBid = round2(r.assignedBid);
    const utilizedBid = round2(r.utilizedBid);
    const remainingBid = round2(assignedBid - utilizedBid);

    s.departments.add(r.departmentName);
    if (r.assignedArtists && r.assignedArtists !== 'Unassigned') {
      r.assignedArtists.split(',').map((x) => x.trim()).filter(Boolean).forEach((n) => s.assignedArtists.add(n));
    }
    s.taskStatuses.add(r.taskStatus);
    s.showBids = round2(s.showBids + showBid);
    s.assignedBid = round2(s.assignedBid + assignedBid);
    s.utilizedBid = round2(s.utilizedBid + utilizedBid);
    s.taskCount += 1;
    s.tasks.push({
      taskId: Number(r.taskId),
      taskCode: r.taskCode,
      taskName: r.taskName,
      stageId: r.stageId ? Number(r.stageId) : null,
      departmentName: r.departmentName,
      assignedArtist: r.assignedArtists,
      showBid,
      assignedBid,
      utilizedBid,
      remainingBid,
      utilizationPct: calcPctOrNull(utilizedBid, assignedBid),
      isOverUtilized: remainingBid < 0,
      statusId: r.effectiveStatusId ? Number(r.effectiveStatusId) : null,
      taskStatus: r.taskStatus
    });
  }

  const shots = Array.from(shotMap.values()).map((s) => {
    s.remainingBid = round2(s.assignedBid - s.utilizedBid);
    return {
      shotId: s.shotId,
      shotCode: s.shotCode,
      sequenceId: s.sequenceId,
      sequenceCode: s.sequenceCode,
      projectId: s.projectId,
      projectCode: s.projectCode,
      projectName: s.projectName,
      department: Array.from(s.departments).join(', '),
      assignedArtist: s.assignedArtists.size > 0 ? Array.from(s.assignedArtists).join(', ') : 'Unassigned',
      assignedBid: s.assignedBid,
      utilizedBid: s.utilizedBid,
      remainingBid: s.remainingBid,
      showBids: s.showBids,
      utilizationPct: calcPctOrNull(s.utilizedBid, s.assignedBid),
      isOverUtilized: s.remainingBid < 0,
      taskStatus: s.taskStatuses.size === 1 ? Array.from(s.taskStatuses)[0] : Array.from(s.taskStatuses).join(' / '),
      taskCount: s.taskCount,
      tasks: s.tasks
    };
  });

  const grandAssigned = round2(shots.reduce((a, b) => a + b.assignedBid, 0));
  const grandUtilized = round2(shots.reduce((a, b) => a + b.utilizedBid, 0));
  const grandShowBids = round2(shots.reduce((a, b) => a + b.showBids, 0));
  const grandRemaining = round2(grandAssigned - grandUtilized);

  const { page, pageSize, offset } = pagination;
  const totalRecords = shots.length;
  const pagedItems = shots.slice(offset, offset + pageSize);

  return {
    success: true,
    reportType: 'shot-utilization',
    scope: scope.scopeLevel,
    pagination: {
      page,
      pageSize,
      totalRecords,
      totalPages: Math.max(1, Math.ceil(totalRecords / pageSize))
    },
    grandTotal: {
      totalShots: shots.length,
      totalTasks: shots.reduce((a, b) => a + b.taskCount, 0),
      showBids: grandShowBids,
      assignedBid: grandAssigned,
      utilizedBid: grandUtilized,
      remainingBid: grandRemaining,
      utilizationPct: calcPctOrNull(grandUtilized, grandAssigned),
      overUtilizedShotsCount: shots.filter((s) => s.isOverUtilized).length
    },
    items: pagedItems
  };
}

module.exports = {
  getShotUtilizationReport
};
