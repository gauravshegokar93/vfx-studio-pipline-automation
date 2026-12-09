const { sql, config } = require('../config/db');
const {
  BID_HOURS,
  createTimedRequest,
  round2,
  calcPctOrNull,
  TIMELOG_HOURS_SQL,
  BREAK_IDLE_SECONDS_SQL,
  buildTrainingStatusObject,
  normalizePagination,
  resolveAvailabilityWindow,
  computeArtistAvailabilityMap
} = require('../utils/resourceReportHelper');
const { hasWorkStatusTable } = require('./workStatusService');

/**
 * REPORT 1: Overall Resource Utilization Report
 * Grain-safe aggregation:
 *   - AssignCTE aggregated at (StageId, ProjectId) from TaskAssignment
 *   - TimeCTE aggregated at (StageId, ProjectId) from TimeLog
 *   - FULL OUTER JOIN so orphan/reassigned TimeLogs and zero-hour assignments are both preserved without duplication.
 */
async function getResourceUtilizationReport({ filters, scope, pagination }) {
  const pool = await sql.connect(config);
  const availWindow = await resolveAvailabilityWindow(pool, filters);
  const { availStart, availEnd } = availWindow;

  const avail = await computeArtistAvailabilityMap(pool, {
    availStart,
    availEnd,
    departmentId: scope.scopeLevel === 'studio' ? filters.departmentId : scope.departmentId,
    artistId: scope.scopeLevel === 'self' ? scope.artistId : filters.artistId,
    leadId: filters.leadId,
    includeLeads: Boolean(filters.includeLeads)
  });

  const effStageId = scope.scopeLevel === 'studio' ? (filters.stageId || scope.stageId) : scope.stageId;
  const effArtistId = scope.scopeLevel === 'self' ? scope.artistId : filters.artistId;

  const bindCommonParams = (req) => {
    if (filters.projectId) req.input('ProjectId', sql.BigInt, filters.projectId);
    if (effStageId) req.input('StageId', sql.BigInt, effStageId);
    if (effArtistId) req.input('ArtistId', sql.BigInt, effArtistId);
    if (filters.leadId) req.input('LeadId', sql.BigInt, filters.leadId);
    if (filters.hasDateFilter) {
      req.input('StartDate', sql.Date, availStart);
      req.input('EndDate', sql.Date, availEnd);
    }
    return req;
  };

  const assignWhere = [
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)'
  ];
  const timeWhere = [
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)'
  ];

  if (filters.projectId) {
    assignWhere.push('pm.ProjectId = @ProjectId');
    timeWhere.push('pm.ProjectId = @ProjectId');
  }
  if (effStageId) {
    assignWhere.push('t.WorkflowStageID = @StageId');
    timeWhere.push('t.WorkflowStageID = @StageId');
  }
  if (effArtistId) {
    assignWhere.push('ta.UserID = @ArtistId');
    timeWhere.push('tl.UserID = @ArtistId');
  }
  if (filters.leadId) {
    assignWhere.push('(ta.AssignedBy = @LeadId OR u_a.ReportingManagerId = @LeadId)');
    timeWhere.push(`(u_t.ReportingManagerId = @LeadId OR EXISTS (SELECT 1 FROM TaskAssignment ta_ld WHERE ta_ld.TaskID = tl.TaskID AND ta_ld.UserID = tl.UserID AND ta_ld.AssignedBy = @LeadId))`);
  }
  if (filters.hasDateFilter) {
    assignWhere.push('CAST(ta.AssignedDate AS DATE) BETWEEN @StartDate AND @EndDate');
    timeWhere.push('tl.WorkDate BETWEEN @StartDate AND @EndDate');
  }

  const req = bindCommonParams(createTimedRequest(pool));
  const aggRes = await req.query(`
    WITH AssignCTE AS (
      SELECT
        t.WorkflowStageID AS StageId,
        ISNULL(w.StageName, 'General') AS DepartmentName,
        pm.ProjectId,
        pm.ProjectCode,
        pm.ProjectName,
        SUM(ISNULL(ta.TargetHours, 0)) / ${BID_HOURS} AS AssignedBid,
        COUNT(DISTINCT ta.TaskID) AS AssignedTaskCount,
        COUNT(DISTINCT ta.UserID) AS AssignedArtistCount
      FROM TaskAssignment ta
      INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
      INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      INNER JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      INNER JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
      INNER JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
      LEFT JOIN UserMaster u_a ON ta.UserID = u_a.UserId
      WHERE ${assignWhere.join(' AND ')}
      GROUP BY t.WorkflowStageID, w.StageName, pm.ProjectId, pm.ProjectCode, pm.ProjectName
    ),
    TimeCTE AS (
      SELECT
        t.WorkflowStageID AS StageId,
        ISNULL(w.StageName, 'General') AS DepartmentName,
        pm.ProjectId,
        pm.ProjectCode,
        pm.ProjectName,
        SUM(${TIMELOG_HOURS_SQL('tl')}) / ${BID_HOURS} AS UtilizedBid,
        COUNT(DISTINCT tl.UserID) AS ActiveWorkedArtists
      FROM TimeLog tl
      INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
      INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      INNER JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      INNER JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
      INNER JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
      LEFT JOIN UserMaster u_t ON tl.UserID = u_t.UserId
      WHERE ${timeWhere.join(' AND ')}
      GROUP BY t.WorkflowStageID, w.StageName, pm.ProjectId, pm.ProjectCode, pm.ProjectName
    )
    SELECT
      COALESCE(a.StageId, tm.StageId) AS stageId,
      COALESCE(a.DepartmentName, tm.DepartmentName) AS departmentName,
      COALESCE(a.ProjectId, tm.ProjectId) AS projectId,
      COALESCE(a.ProjectCode, tm.ProjectCode) AS projectCode,
      COALESCE(a.ProjectName, tm.ProjectName) AS projectName,
      ISNULL(a.AssignedBid, 0) AS assignedBid,
      ISNULL(tm.UtilizedBid, 0) AS utilizedBid,
      ISNULL(a.AssignedTaskCount, 0) AS assignedTaskCount,
      ISNULL(a.AssignedArtistCount, 0) AS assignedArtistCount,
      ISNULL(tm.ActiveWorkedArtists, 0) AS activeWorkedArtists
    FROM AssignCTE a
    FULL OUTER JOIN TimeCTE tm
      ON a.StageId = tm.StageId AND a.ProjectId = tm.ProjectId
    ORDER BY departmentName ASC, projectName ASC
  `);

  // Non-productive Break & Idle totals (strictly separate from Utilized Bid)
  let totalBreakHours = 0;
  let totalIdleHours = 0;
  if (await hasWorkStatusTable(pool)) {
    const wsReq = bindCommonParams(createTimedRequest(pool));
    const wsWhere = ["ws.StatusType IN ('BREAK', 'IDLE')"];
    wsReq.input('AvailStart', sql.Date, availStart);
    wsReq.input('AvailEnd', sql.Date, availEnd);
    wsWhere.push('ws.WorkDate BETWEEN @AvailStart AND @AvailEnd');
    if (effArtistId) wsWhere.push('ws.UserID = @ArtistId');
    if (effStageId) {
      wsWhere.push(`LOWER(LTRIM(RTRIM(ISNULL(d.DepartmentName, '')))) = LOWER(LTRIM(RTRIM((SELECT TOP 1 StageName FROM WorkflowStageMaster WHERE StageId = @StageId))))`);
    }
    if (filters.projectId) wsWhere.push('ws.RelatedProjectID = @ProjectId');

    const wsRes = await wsReq.query(`
      SELECT
        SUM(CASE WHEN ws.StatusType = 'BREAK' THEN ${BREAK_IDLE_SECONDS_SQL('ws')} ELSE 0 END) / 3600.0 AS breakHours,
        SUM(CASE WHEN ws.StatusType = 'IDLE' THEN ${BREAK_IDLE_SECONDS_SQL('ws')} ELSE 0 END) / 3600.0 AS idleHours
      FROM ArtistWorkStatusLog ws
      LEFT JOIN UserMaster u ON ws.UserID = u.UserId
      LEFT JOIN DepartmentMaster d ON ISNULL(ws.DepartmentID, u.HomeDepartmentId) = d.DepartmentId
      WHERE ${wsWhere.join(' AND ')}
    `);
    totalBreakHours = round2(wsRes.recordset?.[0]?.breakHours || 0);
    totalIdleHours = round2(wsRes.recordset?.[0]?.idleHours || 0);
  }

  // Filter rows by optional search
  let rawRows = aggRes.recordset || [];
  if (filters.search) {
    const needle = filters.search.toLowerCase();
    rawRows = rawRows.filter(
      (r) =>
        String(r.departmentName || '').toLowerCase().includes(needle) ||
        String(r.projectCode || '').toLowerCase().includes(needle) ||
        String(r.projectName || '').toLowerCase().includes(needle)
    );
  }

  // Enrich rows + build Department grouping
  const deptGroupsMap = new Map();
  const formattedRows = rawRows.map((r) => {
    const stageIdNum = r.stageId ? Number(r.stageId) : null;
    const deptKey = stageIdNum ? `stage:${stageIdNum}` : `dept:${r.departmentName}`;
    const deptAvail = avail.deptAvailabilityMap.get(deptKey) || {
      dailyAvailabilityBid: 0,
      artistCount: 0,
      approvedLeaveDays: 0
    };

    const assignedBid = round2(r.assignedBid);
    const utilizedBid = round2(r.utilizedBid);
    const remainingBid = round2(assignedBid - utilizedBid);

    const row = {
      stageId: stageIdNum,
      departmentId: deptAvail.departmentId || null,
      departmentName: r.departmentName,
      projectId: Number(r.projectId),
      projectCode: r.projectCode,
      projectName: r.projectName,
      totalDailyAvailabilityBid: round2(deptAvail.dailyAvailabilityBid),
      assignedBid,
      utilizedBid,
      remainingBid,
      bidUtilizationPct: calcPctOrNull(utilizedBid, assignedBid),
      capacityUtilizationPct: calcPctOrNull(utilizedBid, deptAvail.dailyAvailabilityBid),
      isOverUtilized: remainingBid < 0,
      overUtilizationIndicator: remainingBid < 0 ? 'OVER_UTILIZED' : 'WITHIN_BID',
      assignedTaskCount: Number(r.assignedTaskCount || 0),
      assignedArtistCount: Number(r.assignedArtistCount || 0),
      activeWorkedArtists: Number(r.activeWorkedArtists || 0)
    };

    if (!deptGroupsMap.has(deptKey)) {
      deptGroupsMap.set(deptKey, {
        stageId: stageIdNum,
        departmentId: deptAvail.departmentId || null,
        departmentName: r.departmentName,
        totalDailyAvailabilityBid: round2(deptAvail.dailyAvailabilityBid),
        eligibleArtistsCount: Number(deptAvail.artistCount || 0),
        approvedLeaveDays: Number(deptAvail.approvedLeaveDays || 0),
        assignedBid: 0,
        utilizedBid: 0,
        remainingBid: 0,
        bidUtilizationPct: null,
        capacityUtilizationPct: null,
        unusedCapacityBid: 0,
        isOverUtilized: false,
        projects: []
      });
    }
    const grp = deptGroupsMap.get(deptKey);
    grp.assignedBid = round2(grp.assignedBid + assignedBid);
    grp.utilizedBid = round2(grp.utilizedBid + utilizedBid);
    grp.projects.push(row);

    return row;
  });

  // Also include departments with availability even if zero tasks/timelogs when not searching & projectId not specified
  if (!filters.projectId && !filters.search && !filters.leadId) {
    for (const [deptKey, deptAvail] of avail.deptAvailabilityMap.entries()) {
      if (!deptGroupsMap.has(deptKey) && (!effStageId || deptAvail.stageId === effStageId)) {
        deptGroupsMap.set(deptKey, {
          stageId: deptAvail.stageId,
          departmentId: deptAvail.departmentId,
          departmentName: deptAvail.departmentName,
          totalDailyAvailabilityBid: round2(deptAvail.dailyAvailabilityBid),
          eligibleArtistsCount: Number(deptAvail.artistCount || 0),
          approvedLeaveDays: Number(deptAvail.approvedLeaveDays || 0),
          assignedBid: 0,
          utilizedBid: 0,
          remainingBid: 0,
          bidUtilizationPct: null,
          capacityUtilizationPct: round2(0),
          unusedCapacityBid: round2(deptAvail.dailyAvailabilityBid),
          isOverUtilized: false,
          projects: []
        });
      }
    }
  }

  const departmentSubtotals = Array.from(deptGroupsMap.values()).map((grp) => {
    grp.remainingBid = round2(grp.assignedBid - grp.utilizedBid);
    grp.bidUtilizationPct = calcPctOrNull(grp.utilizedBid, grp.assignedBid);
    grp.capacityUtilizationPct = calcPctOrNull(grp.utilizedBid, grp.totalDailyAvailabilityBid);
    grp.unusedCapacityBid = round2(Math.max(0, grp.totalDailyAvailabilityBid - grp.utilizedBid));
    grp.isOverUtilized = grp.remainingBid < 0;
    return grp;
  }).sort((a, b) => a.departmentName.localeCompare(b.departmentName));

  // Grand Totals across all matching department groups & rows
  const totalDailyAvailabilityBid = round2(
    departmentSubtotals.reduce((s, d) => s + d.totalDailyAvailabilityBid, 0)
  );
  const grandAssignedBid = round2(formattedRows.reduce((s, r) => s + r.assignedBid, 0));
  const grandUtilizedBid = round2(formattedRows.reduce((s, r) => s + r.utilizedBid, 0));
  const grandRemainingBid = round2(grandAssignedBid - grandUtilizedBid);

  // Server-side pagination on the flat (Department, Project) rows
  const { page, pageSize, offset } = pagination;
  const totalRecords = formattedRows.length;
  const pagedItems = formattedRows.slice(offset, offset + pageSize);

  return {
    success: true,
    reportType: 'resource-utilization',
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
      totalDailyAvailabilityBid,
      assignedBid: grandAssignedBid,
      utilizedBid: grandUtilizedBid,
      remainingBid: grandRemainingBid,
      bidUtilizationPct: calcPctOrNull(grandUtilizedBid, grandAssignedBid),
      capacityUtilizationPct: calcPctOrNull(grandUtilizedBid, totalDailyAvailabilityBid),
      unusedCapacityBid: round2(Math.max(0, totalDailyAvailabilityBid - grandUtilizedBid)),
      isOverUtilized: grandRemainingBid < 0,
      overUtilizedProjectRows: formattedRows.filter((r) => r.isOverUtilized).length,
      nonProductive: {
        approvedLeaveDays: Array.from(avail.artistMap.values()).reduce((s, a) => s + a.approvedLeaveDays, 0),
        breakHours: totalBreakHours,
        idleHours: totalIdleHours,
        training: buildTrainingStatusObject()
      }
    },
    departmentSubtotals,
    items: pagedItems
  };
}

module.exports = {
  getResourceUtilizationReport
};
