const { sql, config } = require('../config/db');
const {
  BID_HOURS,
  createTimedRequest,
  round2,
  calcPctOrNull,
  TIMELOG_HOURS_SQL,
  BREAK_IDLE_SECONDS_SQL,
  buildTrainingStatusObject,
  resolveAvailabilityWindow,
  computeArtistAvailabilityMap
} = require('../utils/resourceReportHelper');
const {
  effectiveTaskStatusIdSql,
  TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL
} = require('../utils/taskStatusHelper');
const { hasWorkStatusTable } = require('./workStatusService');

const EFF_TASK_STATUS_SQL = effectiveTaskStatusIdSql('t', 'ta_agg');

/**
 * REPORT 5: Show-wise Resource Utilization Report
 * Supports multi-show studio overview OR full drill-down (Show -> Department -> Artist -> Sequence -> Shot -> Task)
 * without duplicating Task/Shot Estimated/Assigned/Utilized bids across assignments.
 */
async function getShowUtilizationReport({ filters, scope, pagination }) {
  const pool = await sql.connect(config);
  const availWindow = await resolveAvailabilityWindow(pool, filters);
  const { availStart, availEnd } = availWindow;

  const effDeptId = scope.scopeLevel === 'studio' ? filters.departmentId : scope.departmentId;
  const effStageId = scope.scopeLevel === 'studio' ? (filters.stageId || scope.stageId) : scope.stageId;
  const effArtistId = scope.scopeLevel === 'self' ? scope.artistId : filters.artistId;

  const avail = await computeArtistAvailabilityMap(pool, {
    availStart,
    availEnd,
    departmentId: effDeptId,
    artistId: effArtistId,
    leadId: filters.leadId,
    includeLeads: Boolean(filters.includeLeads)
  });

  const taskWhere = [
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)'
  ];

  const req = createTimedRequest(pool);
  if (filters.projectId) {
    req.input('ProjectId', sql.BigInt, filters.projectId);
    taskWhere.push('pm.ProjectId = @ProjectId');
  }
  if (filters.sequenceId) {
    req.input('SequenceId', sql.BigInt, filters.sequenceId);
    taskWhere.push('seq.SequenceId = @SequenceId');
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
    req.input('StartDate', sql.Date, availStart);
    req.input('EndDate', sql.Date, availEnd);
  }
  if (filters.search) {
    req.input('Search', sql.NVarChar, `%${filters.search}%`);
    taskWhere.push('(pm.ProjectCode LIKE @Search OR pm.ProjectName LIKE @Search OR sm.ShotCode LIKE @Search OR t.TaskCode LIKE @Search)');
  }

  const assignArtistFilter = effArtistId ? 'AND ta.UserID = @ArtistId' : '';
  const assignDateFilter = filters.hasDateFilter ? 'AND CAST(ta.AssignedDate AS DATE) BETWEEN @StartDate AND @EndDate' : '';
  const timeArtistFilter = effArtistId ? 'AND tl.UserID = @ArtistId' : '';
  const timeDateFilter = filters.hasDateFilter ? 'AND tl.WorkDate BETWEEN @StartDate AND @EndDate' : '';

  // 1. Task-grain summary (each Task row appears ONCE -> Shot & Show totals never multiply!)
  const taskRes = await req.query(`
    SELECT
      pm.ProjectId AS projectId,
      pm.ProjectCode AS projectCode,
      pm.ProjectName AS projectName,
      pst.StatusName AS projectStatus,
      seq.SequenceId AS sequenceId,
      ISNULL(seq.SequenceCode, '-') AS sequenceCode,
      sm.ShotId AS shotId,
      sm.ShotCode AS shotCode,
      t.TaskID AS taskId,
      t.TaskCode AS taskCode,
      t.TaskName AS taskName,
      t.WorkflowStageID AS stageId,
      ISNULL(wsm.StageName, 'General') AS departmentName,
      (${EFF_TASK_STATUS_SQL}) AS effectiveStatusId,
      CASE
        WHEN ISNULL(ta_agg.AssignmentCount, 0) = 0 AND (${EFF_TASK_STATUS_SQL}) = 4 THEN ISNULL(st.StatusName, 'Completed')
        WHEN ISNULL(ta_agg.AssignmentCount, 0) = 0 THEN 'Unassigned'
        ELSE ISNULL(st.StatusName, 'Assigned')
      END AS taskStatus,
      ISNULL(t.EstimatedHours, 0) / ${BID_HOURS} AS estimatedBid,
      ISNULL(ta_scoped.ScopedTargetHours, 0) / ${BID_HOURS} AS assignedBid,
      ISNULL(tl_scoped.ScopedWorkedHours, 0) / ${BID_HOURS} AS utilizedBid,
      ISNULL(ta_agg.AssignmentCount, 0) AS assignmentCount
    FROM TaskMaster t
    INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    INNER JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    INNER JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
    INNER JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
    LEFT JOIN StatusMaster pst ON pm.StatusId = pst.StatusId
    LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
    LEFT JOIN (
      SELECT TaskID, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
      FROM TaskAssignment
      GROUP BY TaskID
    ) ta_agg ON t.TaskID = ta_agg.TaskID
    LEFT JOIN StatusMaster st ON (${EFF_TASK_STATUS_SQL}) = st.StatusId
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
    ORDER BY pm.ProjectName ASC, wsm.StageName ASC, seq.SequenceCode ASC, sm.ShotCode ASC, t.TaskID ASC
  `);

  // 2. Project x Artist grain separately (Assign + TimeLog FULL OUTER JOIN at (ProjectId, StageId, UserID) grain)
  const artReq = createTimedRequest(pool);
  if (filters.projectId) artReq.input('ProjectId', sql.BigInt, filters.projectId);
  if (filters.sequenceId) artReq.input('SequenceId', sql.BigInt, filters.sequenceId);
  if (effStageId) artReq.input('StageId', sql.BigInt, effStageId);
  if (effArtistId) artReq.input('ArtistId', sql.BigInt, effArtistId);
  if (filters.leadId) artReq.input('LeadId', sql.BigInt, filters.leadId);
  if (filters.hasDateFilter) {
    artReq.input('StartDate', sql.Date, availStart);
    artReq.input('EndDate', sql.Date, availEnd);
  }

  const artBaseWhere = ['(t.IsActive = 1 OR t.IsActive IS NULL)', '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)'];
  if (filters.projectId) artBaseWhere.push('pm.ProjectId = @ProjectId');
  if (filters.sequenceId) artBaseWhere.push('seq.SequenceId = @SequenceId');
  if (effStageId) artBaseWhere.push('t.WorkflowStageID = @StageId');

  const artRes = await artReq.query(`
    WITH AssignArtist AS (
      SELECT
        pm.ProjectId,
        t.WorkflowStageID AS StageId,
        ISNULL(wsm.StageName, 'General') AS DepartmentName,
        ta.UserID,
        u.FullName AS ArtistName,
        u.EmployeeCode,
        SUM(ISNULL(ta.TargetHours, 0)) / ${BID_HOURS} AS AssignedBid,
        COUNT(DISTINCT ta.TaskID) AS AssignedTasksCount
      FROM TaskAssignment ta
      INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
      INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      INNER JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      INNER JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
      INNER JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      JOIN UserMaster u ON ta.UserID = u.UserId
      WHERE ${artBaseWhere.join(' AND ')}
        ${effArtistId ? 'AND ta.UserID = @ArtistId' : ''}
        ${filters.leadId ? 'AND (ta.AssignedBy = @LeadId OR u.ReportingManagerId = @LeadId)' : ''}
        ${filters.hasDateFilter ? 'AND CAST(ta.AssignedDate AS DATE) BETWEEN @StartDate AND @EndDate' : ''}
      GROUP BY pm.ProjectId, t.WorkflowStageID, wsm.StageName, ta.UserID, u.FullName, u.EmployeeCode
    ),
    TimeArtist AS (
      SELECT
        pm.ProjectId,
        t.WorkflowStageID AS StageId,
        ISNULL(wsm.StageName, 'General') AS DepartmentName,
        tl.UserID,
        u.FullName AS ArtistName,
        u.EmployeeCode,
        SUM(${TIMELOG_HOURS_SQL('tl')}) / ${BID_HOURS} AS UtilizedBid
      FROM TimeLog tl
      INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
      INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      INNER JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      INNER JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
      INNER JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      JOIN UserMaster u ON tl.UserID = u.UserId
      WHERE ${artBaseWhere.join(' AND ')}
        ${effArtistId ? 'AND tl.UserID = @ArtistId' : ''}
        ${filters.leadId ? 'AND (u.ReportingManagerId = @LeadId OR EXISTS (SELECT 1 FROM TaskAssignment ta_ld WHERE ta_ld.TaskID = tl.TaskID AND ta_ld.UserID = tl.UserID AND ta_ld.AssignedBy = @LeadId))' : ''}
        ${filters.hasDateFilter ? 'AND tl.WorkDate BETWEEN @StartDate AND @EndDate' : ''}
      GROUP BY pm.ProjectId, t.WorkflowStageID, wsm.StageName, tl.UserID, u.FullName, u.EmployeeCode
    )
    SELECT
      COALESCE(a.ProjectId, tm.ProjectId) AS projectId,
      COALESCE(a.StageId, tm.StageId) AS stageId,
      COALESCE(a.DepartmentName, tm.DepartmentName) AS departmentName,
      COALESCE(a.UserID, tm.UserID) AS artistId,
      COALESCE(a.ArtistName, tm.ArtistName) AS artistName,
      COALESCE(a.EmployeeCode, tm.EmployeeCode) AS employeeCode,
      ISNULL(a.AssignedBid, 0) AS assignedBid,
      ISNULL(tm.UtilizedBid, 0) AS utilizedBid,
      ISNULL(a.AssignedTasksCount, 0) AS assignedTasksCount
    FROM AssignArtist a
    FULL OUTER JOIN TimeArtist tm
      ON a.ProjectId = tm.ProjectId AND a.StageId = tm.StageId AND a.UserID = tm.UserID
    ORDER BY projectId ASC, departmentName ASC, utilizedBid DESC
  `);

  // 3. Project Break & Idle (informational, only reliable RelatedProjectID association)
  const showBreakIdleMap = new Map();
  if (await hasWorkStatusTable(pool)) {
    const wsReq = createTimedRequest(pool);
    wsReq.input('AvailStart', sql.Date, availStart);
    wsReq.input('AvailEnd', sql.Date, availEnd);
    if (filters.projectId) wsReq.input('ProjectId', sql.BigInt, filters.projectId);
    if (effArtistId) wsReq.input('ArtistId', sql.BigInt, effArtistId);
    const wsRes = await wsReq.query(`
      SELECT
        ws.RelatedProjectID AS projectId,
        SUM(CASE WHEN ws.StatusType = 'BREAK' THEN ${BREAK_IDLE_SECONDS_SQL('ws')} ELSE 0 END) / 3600.0 AS breakHours,
        SUM(CASE WHEN ws.StatusType = 'IDLE' THEN ${BREAK_IDLE_SECONDS_SQL('ws')} ELSE 0 END) / 3600.0 AS idleHours
      FROM ArtistWorkStatusLog ws
      WHERE ws.RelatedProjectID IS NOT NULL
        AND ws.WorkDate BETWEEN @AvailStart AND @AvailEnd
        AND ws.StatusType IN ('BREAK', 'IDLE')
        ${filters.projectId ? 'AND ws.RelatedProjectID = @ProjectId' : ''}
        ${effArtistId ? 'AND ws.UserID = @ArtistId' : ''}
      GROUP BY ws.RelatedProjectID
    `);
    for (const r of wsRes.recordset || []) {
      showBreakIdleMap.set(Number(r.projectId), {
        breakHours: round2(r.breakHours || 0),
        idleHours: round2(r.idleHours || 0)
      });
    }
  }

  // Group artists by Show
  const artistsByShow = new Map();
  const distinctArtistsByShow = new Map();
  for (const r of artRes.recordset || []) {
    const pid = Number(r.projectId);
    if (!artistsByShow.has(pid)) artistsByShow.set(pid, []);
    if (!distinctArtistsByShow.has(pid)) distinctArtistsByShow.set(pid, new Set());
    distinctArtistsByShow.get(pid).add(Number(r.artistId));

    const artAvail = avail.artistMap.get(Number(r.artistId));
    const assignedBid = round2(r.assignedBid);
    const utilizedBid = round2(r.utilizedBid);
    const remainingBid = round2(assignedBid - utilizedBid);

    artistsByShow.get(pid).push({
      artistId: Number(r.artistId),
      artistName: r.artistName,
      employeeCode: r.employeeCode || '-',
      stageId: r.stageId ? Number(r.stageId) : null,
      departmentName: r.departmentName,
      dailyAvailabilityBid: artAvail ? artAvail.dailyAvailabilityBid : 0,
      assignedBid,
      utilizedBid,
      remainingBid,
      assignedTasksCount: Number(r.assignedTasksCount || 0),
      isOverUtilized: remainingBid < 0
    });
  }

  // Group tasks -> shows -> departments, sequences, shots
  const showMap = new Map();
  for (const r of taskRes.recordset || []) {
    const pid = Number(r.projectId);
    if (!showMap.has(pid)) {
      const showArtistsSet = distinctArtistsByShow.get(pid) || new Set();
      let totalShowAvail = 0;
      for (const uid of showArtistsSet) {
        totalShowAvail += avail.artistMap.get(uid)?.dailyAvailabilityBid || 0;
      }
      const bi = showBreakIdleMap.get(pid) || { breakHours: 0, idleHours: 0 };

      showMap.set(pid, {
        projectId: pid,
        projectCode: r.projectCode,
        projectName: r.projectName,
        projectStatus: r.projectStatus || 'In-Production',
        totalArtistsAssigned: showArtistsSet.size,
        totalDailyAvailabilityBid: round2(totalShowAvail),
        totalShowBids: 0,
        totalAssignedBid: 0,
        totalUtilizedBid: 0,
        totalRemainingBid: 0,
        completedTasksCount: 0,
        wipTasksCount: 0,
        unassignedTasksCount: 0,
        totalTasksCount: 0,
        departmentsMap: new Map(),
        sequencesMap: new Map(),
        shotsMap: new Map(),
        artists: artistsByShow.get(pid) || [],
        breakHours: bi.breakHours,
        idleHours: bi.idleHours,
        training: buildTrainingStatusObject()
      });
    }

    const sh = showMap.get(pid);
    const estBid = round2(r.estimatedBid);
    const assignedBid = round2(r.assignedBid);
    const utilizedBid = round2(r.utilizedBid);
    const effStatusId = r.effectiveStatusId ? Number(r.effectiveStatusId) : null;
    const isUnassigned = Number(r.assignmentCount || 0) === 0 && effStatusId !== 4;

    sh.totalShowBids = round2(sh.totalShowBids + estBid);
    sh.totalAssignedBid = round2(sh.totalAssignedBid + assignedBid);
    sh.totalUtilizedBid = round2(sh.totalUtilizedBid + utilizedBid);
    sh.totalTasksCount += 1;
    if (effStatusId === 4) sh.completedTasksCount += 1;
    else if (isUnassigned) sh.unassignedTasksCount += 1;
    else sh.wipTasksCount += 1;

    // Department level inside Show
    const deptName = r.departmentName || 'General';
    if (!sh.departmentsMap.has(deptName)) {
      sh.departmentsMap.set(deptName, {
        departmentName: deptName,
        stageId: r.stageId ? Number(r.stageId) : null,
        showBids: 0,
        assignedBid: 0,
        utilizedBid: 0,
        remainingBid: 0,
        completedTasksCount: 0,
        wipTasksCount: 0
      });
    }
    const sd = sh.departmentsMap.get(deptName);
    sd.showBids = round2(sd.showBids + estBid);
    sd.assignedBid = round2(sd.assignedBid + assignedBid);
    sd.utilizedBid = round2(sd.utilizedBid + utilizedBid);
    sd.remainingBid = round2(sd.assignedBid - sd.utilizedBid);
    if (effStatusId === 4) sd.completedTasksCount += 1;
    else sd.wipTasksCount += 1;

    // Shot level inside Show
    const shotId = Number(r.shotId);
    if (!sh.shotsMap.has(shotId)) {
      sh.shotsMap.set(shotId, {
        shotId,
        shotCode: r.shotCode,
        sequenceId: Number(r.sequenceId),
        sequenceCode: r.sequenceCode,
        showBids: 0,
        assignedBid: 0,
        utilizedBid: 0,
        remainingBid: 0,
        tasks: []
      });
    }
    const sShot = sh.shotsMap.get(shotId);
    sShot.showBids = round2(sShot.showBids + estBid);
    sShot.assignedBid = round2(sShot.assignedBid + assignedBid);
    sShot.utilizedBid = round2(sShot.utilizedBid + utilizedBid);
    sShot.remainingBid = round2(sShot.assignedBid - sShot.utilizedBid);
    sShot.tasks.push({
      taskId: Number(r.taskId),
      taskCode: r.taskCode,
      taskName: r.taskName,
      departmentName: deptName,
      estimatedBid: estBid,
      assignedBid,
      utilizedBid,
      remainingBid: round2(assignedBid - utilizedBid),
      statusId: effStatusId,
      taskStatus: r.taskStatus
    });

    // Sequence level inside Show
    const seqId = Number(r.sequenceId);
    if (!sh.sequencesMap.has(seqId)) {
      sh.sequencesMap.set(seqId, {
        sequenceId: seqId,
        sequenceCode: r.sequenceCode,
        showBids: 0,
        assignedBid: 0,
        utilizedBid: 0,
        remainingBid: 0,
        shotIds: new Set()
      });
    }
    const sSeq = sh.sequencesMap.get(seqId);
    sSeq.showBids = round2(sSeq.showBids + estBid);
    sSeq.assignedBid = round2(sSeq.assignedBid + assignedBid);
    sSeq.utilizedBid = round2(sSeq.utilizedBid + utilizedBid);
    sSeq.remainingBid = round2(sSeq.assignedBid - sSeq.utilizedBid);
    sSeq.shotIds.add(shotId);
  }

  const shows = Array.from(showMap.values()).map((sh) => {
    sh.totalRemainingBid = round2(sh.totalAssignedBid - sh.totalUtilizedBid);
    const shotList = Array.from(sh.shotsMap.values());
    const overUtilizedShots = shotList.filter((s) => s.remainingBid < 0);
    const underUtilizedShots = shotList.filter((s) => s.remainingBid > 0);
    const sequenceList = Array.from(sh.sequencesMap.values()).map((sq) => ({
      sequenceId: sq.sequenceId,
      sequenceCode: sq.sequenceCode,
      totalShots: sq.shotIds.size,
      showBids: sq.showBids,
      assignedBid: sq.assignedBid,
      utilizedBid: sq.utilizedBid,
      remainingBid: sq.remainingBid
    }));

    return {
      projectId: sh.projectId,
      projectCode: sh.projectCode,
      projectName: sh.projectName,
      projectStatus: sh.projectStatus,
      totalArtistsAssigned: sh.totalArtistsAssigned,
      totalDailyAvailabilityBid: sh.totalDailyAvailabilityBid,
      totalShowBids: sh.totalShowBids,
      totalAssignedBid: sh.totalAssignedBid,
      totalUtilizedBid: sh.totalUtilizedBid,
      totalRemainingBid: sh.totalRemainingBid,
      bidUtilizationPct: calcPctOrNull(sh.totalUtilizedBid, sh.totalAssignedBid),
      capacityUtilizationPct: calcPctOrNull(sh.totalUtilizedBid, sh.totalDailyAvailabilityBid),
      isOverUtilized: sh.totalRemainingBid < 0,
      totalShotsCount: shotList.length,
      overUtilizedShotsCount: overUtilizedShots.length,
      underUtilizedShotsCount: underUtilizedShots.length,
      totalTasksCount: sh.totalTasksCount,
      completedTasksCount: sh.completedTasksCount,
      wipTasksCount: sh.wipTasksCount,
      unassignedTasksCount: sh.unassignedTasksCount,
      completionPct: calcPctOrNull(sh.completedTasksCount, sh.totalTasksCount),
      breakHours: sh.breakHours,
      idleHours: sh.idleHours,
      training: sh.training,
      departmentUtilization: Array.from(sh.departmentsMap.values()),
      artistUtilization: sh.artists,
      sequenceUtilization: sequenceList,
      shotUtilization: shotList
    };
  });

  const grandAssigned = round2(shows.reduce((s, r) => s + r.totalAssignedBid, 0));
  const grandUtilized = round2(shows.reduce((s, r) => s + r.totalUtilizedBid, 0));
  const grandShowBids = round2(shows.reduce((s, r) => s + r.totalShowBids, 0));

  const { page, pageSize, offset } = pagination;
  const totalRecords = shows.length;
  const pagedItems = shows.slice(offset, offset + pageSize);

  return {
    success: true,
    reportType: 'show-utilization',
    scope: scope.scopeLevel,
    rolePopulation: filters.includeLeads ? 'artists_and_leads' : 'artists_only',
    window: availWindow,
    pagination: {
      page,
      pageSize,
      totalRecords,
      totalPages: Math.max(1, Math.ceil(totalRecords / pageSize))
    },
    grandTotal: {
      totalShows: shows.length,
      totalShowBids: grandShowBids,
      totalAssignedBid: grandAssigned,
      totalUtilizedBid: grandUtilized,
      totalRemainingBid: round2(grandAssigned - grandUtilized),
      bidUtilizationPct: calcPctOrNull(grandUtilized, grandAssigned),
      overUtilizedShotsCount: shows.reduce((s, r) => s + r.overUtilizedShotsCount, 0),
      completedTasksCount: shows.reduce((s, r) => s + r.completedTasksCount, 0),
      wipTasksCount: shows.reduce((s, r) => s + r.wipTasksCount, 0)
    },
    items: pagedItems
  };
}

module.exports = {
  getShowUtilizationReport
};
