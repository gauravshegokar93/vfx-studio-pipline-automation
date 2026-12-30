const { sql, config } = require('../config/db');
const {
  BID_HOURS,
  createTimedRequest,
  round2,
  calcPctOrNull,
  TIMELOG_HOURS_SQL,
  BREAK_IDLE_SECONDS_SQL,
  buildTrainingStatusObject,
  countWorkingDaysMonSat,
  resolveAvailabilityWindow,
  computeArtistAvailabilityMap
} = require('../utils/resourceReportHelper');
const { hasWorkStatusTable } = require('./workStatusService');

/**
 * Compute per-artist Assigned Bid, Period Utilized Bid, and Completed-Assignment Efficiency metrics.
 */
async function fetchArtistMetricsForWindow(pool, { startDate, endDate, hasDateFilter, departmentId, stageId, artistId, leadId, projectId }) {
  const req = createTimedRequest(pool);
  if (hasDateFilter) {
    req.input('StartDate', sql.Date, startDate);
    req.input('EndDate', sql.Date, endDate);
  }
  if (departmentId) req.input('DepartmentId', sql.BigInt, departmentId);
  if (stageId) req.input('StageId', sql.BigInt, stageId);
  if (artistId) req.input('ArtistId', sql.BigInt, artistId);
  if (leadId) req.input('LeadId', sql.BigInt, leadId);
  if (projectId) req.input('ProjectId', sql.BigInt, projectId);

  const assignFilter = [
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)'
  ];
  const timeFilter = [
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)'
  ];
  const taskScopeJoin = projectId
    ? `
      INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      INNER JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      INNER JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
    `
    : '';

  if (projectId) {
    assignFilter.push('rm.ProjectId = @ProjectId');
    timeFilter.push('rm.ProjectId = @ProjectId');
  }
  if (stageId) {
    assignFilter.push('t.WorkflowStageID = @StageId');
    timeFilter.push('t.WorkflowStageID = @StageId');
  }
  if (artistId) {
    assignFilter.push('ta.UserID = @ArtistId');
    timeFilter.push('tl.UserID = @ArtistId');
  }
  if (leadId) {
    assignFilter.push('(ta.AssignedBy = @LeadId OR u_a.ReportingManagerId = @LeadId)');
    timeFilter.push(`(u_t.ReportingManagerId = @LeadId OR EXISTS (SELECT 1 FROM TaskAssignment ta_ld WHERE ta_ld.TaskID = tl.TaskID AND ta_ld.UserID = tl.UserID AND ta_ld.AssignedBy = @LeadId))`);
  }

  const res = await req.query(`
    WITH AssignmentByTaskUser AS (
      SELECT
        ta.TaskID,
        ta.UserID,
        SUM(ISNULL(ta.TargetHours, 0)) AS TargetHours,
        MAX(ta.StatusID) AS AssignmentStatusId,
        MIN(CAST(ta.AssignedDate AS DATE)) AS FirstAssignedDate,
        MAX(CAST(ta.AssignedDate AS DATE)) AS LastAssignedDate,
        CAST(COALESCE(MAX(notif_app.UserApprovedDate), MAX(rev.ApprovedDate), MAX(hist.CompletedDate), MAX(ta.AssignedDate)) AS DATE) AS CompletionDate
      FROM TaskAssignment ta
      INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
      ${taskScopeJoin}
      LEFT JOIN UserMaster u_a ON ta.UserID = u_a.UserId
      OUTER APPLY (
        SELECT MAX(CreatedDate) AS UserApprovedDate
        FROM Notification n
        WHERE n.ReferenceID = ta.TaskID
          AND n.UserID = ta.UserID
          AND n.NotificationType = 'TASK_APPROVED'
      ) notif_app
      OUTER APPLY (
        SELECT MAX(ReviewDate) AS ApprovedDate
        FROM TaskReview tr
        WHERE tr.TaskID = ta.TaskID AND tr.ReviewStatus = 'Approved'
      ) rev
      OUTER APPLY (
        SELECT MAX(ChangedDate) AS CompletedDate
        FROM TaskHistory th
        WHERE th.TaskID = ta.TaskID AND th.NewStatusID = 4
      ) hist
      WHERE ${assignFilter.join(' AND ')}
      GROUP BY ta.TaskID, ta.UserID
    ),
    TimeByTaskUserAll AS (
      SELECT
        tl.TaskID,
        tl.UserID,
        SUM(${TIMELOG_HOURS_SQL('tl')}) AS TotalWorkedHours
      FROM TimeLog tl
      INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
      ${taskScopeJoin}
      LEFT JOIN UserMaster u_t ON tl.UserID = u_t.UserId
      WHERE ${timeFilter.join(' AND ')}
      GROUP BY tl.TaskID, tl.UserID
    ),
    TimePeriodByUser AS (
      SELECT
        tl.UserID,
        SUM(${TIMELOG_HOURS_SQL('tl')}) AS PeriodWorkedHours
      FROM TimeLog tl
      INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
      ${taskScopeJoin}
      LEFT JOIN UserMaster u_t ON tl.UserID = u_t.UserId
      WHERE ${timeFilter.join(' AND ')}
        ${hasDateFilter ? 'AND tl.WorkDate BETWEEN @StartDate AND @EndDate' : ''}
      GROUP BY tl.UserID
    ),
    AssignSummaryByUser AS (
      SELECT
        a.UserID,
        SUM(CASE WHEN ${hasDateFilter ? 'a.LastAssignedDate BETWEEN @StartDate AND @EndDate' : '1=1'} THEN a.TargetHours ELSE 0 END) AS PeriodTargetHours,
        COUNT(DISTINCT CASE WHEN ${hasDateFilter ? 'a.LastAssignedDate BETWEEN @StartDate AND @EndDate' : '1=1'} THEN a.TaskID END) AS PeriodAssignedTasks,
        SUM(CASE WHEN a.AssignmentStatusId = 4 AND (${hasDateFilter ? 'a.CompletionDate BETWEEN @StartDate AND @EndDate' : '1=1'}) THEN a.TargetHours ELSE 0 END) AS EarnedCompletedTargetHours,
        SUM(CASE WHEN a.AssignmentStatusId = 4 AND (${hasDateFilter ? 'a.CompletionDate BETWEEN @StartDate AND @EndDate' : '1=1'}) THEN ISNULL(tt.TotalWorkedHours, 0) ELSE 0 END) AS CompletedWorkUtilizedHours,
        COUNT(DISTINCT CASE WHEN a.AssignmentStatusId = 4 AND (${hasDateFilter ? 'a.CompletionDate BETWEEN @StartDate AND @EndDate' : '1=1'}) THEN a.TaskID END) AS CompletedTasksCount
      FROM AssignmentByTaskUser a
      LEFT JOIN TimeByTaskUserAll tt ON a.TaskID = tt.TaskID AND a.UserID = tt.UserID
      GROUP BY a.UserID
    )
    SELECT
      COALESCE(asg.UserID, tp.UserID) AS userId,
      ISNULL(asg.PeriodTargetHours, 0) / ${BID_HOURS} AS assignedBid,
      ISNULL(tp.PeriodWorkedHours, 0) / ${BID_HOURS} AS utilizedBid,
      ISNULL(asg.EarnedCompletedTargetHours, 0) / ${BID_HOURS} AS earnedTargetBid,
      ISNULL(asg.CompletedWorkUtilizedHours, 0) / ${BID_HOURS} AS completedWorkUtilizedBid,
      ISNULL(asg.PeriodAssignedTasks, 0) AS assignedTasksCount,
      ISNULL(asg.CompletedTasksCount, 0) AS completedTasksCount
    FROM AssignSummaryByUser asg
    FULL OUTER JOIN TimePeriodByUser tp ON asg.UserID = tp.UserID
  `);

  const metricsMap = new Map();
  for (const r of res.recordset || []) {
    metricsMap.set(Number(r.userId), r);
  }
  return metricsMap;
}

/**
 * REPORT 2: Artist Monthly Efficiency Report
 */
async function getArtistEfficiencyReport({ filters, scope, pagination, includeMonthlyComparison = true }) {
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

    const metricsMap = await fetchArtistMetricsForWindow(pool, {
      startDate: filters.hasDateFilter ? availStart : null,
      endDate: filters.hasDateFilter ? availEnd : null,
      hasDateFilter: Boolean(filters.hasDateFilter),
      departmentId: effDeptId,
      stageId: effStageId,
      artistId: effArtistId,
      leadId: filters.leadId,
      projectId: filters.projectId
    });

  // LeaveRequest availability check
  const leaveTableCheck = await createTimedRequest(pool).query(`
    SELECT CASE WHEN OBJECT_ID('dbo.LeaveRequest', 'U') IS NOT NULL THEN 1 ELSE 0 END AS existsFlag
  `);
  const leaveTrackingAvailable = Boolean(leaveTableCheck.recordset?.[0]?.existsFlag);

  // Non-productive Break & Idle hours per user
  const breakIdleMap = new Map();
  if (await hasWorkStatusTable(pool)) {
    const wsReq = createTimedRequest(pool);
    wsReq.input('AvailStart', sql.Date, availStart);
    wsReq.input('AvailEnd', sql.Date, availEnd);
    if (effArtistId) wsReq.input('ArtistId', sql.BigInt, effArtistId);
    const wsRes = await wsReq.query(`
      SELECT
        ws.UserID AS userId,
        SUM(CASE WHEN ws.StatusType = 'BREAK' THEN ${BREAK_IDLE_SECONDS_SQL('ws')} ELSE 0 END) / 3600.0 AS breakHours,
        SUM(CASE WHEN ws.StatusType = 'IDLE' THEN ${BREAK_IDLE_SECONDS_SQL('ws')} ELSE 0 END) / 3600.0 AS idleHours
      FROM ArtistWorkStatusLog ws
      WHERE ${filters.hasDateFilter ? 'ws.WorkDate BETWEEN @AvailStart AND @AvailEnd' : '1=1'}
        AND ws.StatusType IN ('BREAK', 'IDLE')
        ${effArtistId ? 'AND ws.UserID = @ArtistId' : ''}
      GROUP BY ws.UserID
    `);
    for (const r of wsRes.recordset || []) {
      breakIdleMap.set(Number(r.userId), {
        breakHours: round2(r.breakHours || 0),
        idleHours: round2(r.idleHours || 0)
      });
    }
  }

  // Optional previous month comparison snapshot
  let prevMap = null;
  let prevAvailMap = null;
  let prevWindow = null;
  if (includeMonthlyComparison && filters.month && filters.year) {
    const prevYr = filters.month === 1 ? filters.year - 1 : filters.year;
    const prevMo = filters.month === 1 ? 12 : filters.month - 1;
    const mm = String(prevMo).padStart(2, '0');
    const lastD = new Date(Date.UTC(prevYr, prevMo, 0)).getUTCDate();
    const prevStart = `${prevYr}-${mm}-01`;
    const prevEnd = `${prevYr}-${mm}-${String(lastD).padStart(2, '0')}`;
    prevWindow = { month: prevMo, year: prevYr, startDate: prevStart, endDate: prevEnd };
    const [pMetrics, pAvail] = await Promise.all([
      fetchArtistMetricsForWindow(pool, {
        startDate: prevStart,
        endDate: prevEnd,
        hasDateFilter: true,
        departmentId: effDeptId,
        stageId: effStageId,
        artistId: effArtistId,
        leadId: filters.leadId,
        projectId: filters.projectId
      }),
      computeArtistAvailabilityMap(pool, {
        availStart: prevStart,
        availEnd: prevEnd,
        departmentId: effDeptId,
        artistId: effArtistId,
        leadId: filters.leadId,
        includeLeads: Boolean(filters.includeLeads)
      })
    ]);
    prevMap = pMetrics;
    prevAvailMap = pAvail.artistMap;
  }

  let rows = Array.from(avail.artistMap.values()).map((artist) => {
    const m = metricsMap.get(artist.userId) || {};
    const bi = breakIdleMap.get(artist.userId) || { breakHours: 0, idleHours: 0 };

    const assignedBid = round2(m.assignedBid || 0);
    const utilizedBid = round2(m.utilizedBid || 0);
    // Sum of Daily = MAX(0, Studio Working Days (Mon-Sat, excl. Sun) - Approved Leave Days (Mon-Sat))
    const sumOfDaily = leaveTrackingAvailable ? round2(artist.netAvailabilityDays) : round2(artist.workingDays);
    const remainingBid = round2(assignedBid - utilizedBid);
    const earnedTargetBid = round2(m.earnedTargetBid || 0);
    const completedWorkUtilizedBid = round2(m.completedWorkUtilizedBid || 0);

    const capacityUtilizationPct = calcPctOrNull(utilizedBid, artist.dailyAvailabilityBid);
    // Efficiency = Utilized Bid / Assigned Bid * 100 (safe null when Assigned Bid == 0)
    const efficiencyPct = calcPctOrNull(utilizedBid, assignedBid);
    const completedEfficiencyPct = calcPctOrNull(earnedTargetBid, completedWorkUtilizedBid);

    const isOverUtilized = remainingBid < 0 || (capacityUtilizationPct !== null && capacityUtilizationPct > 100);
    const hasUnusedCapacity = artist.dailyAvailabilityBid > utilizedBid;
    const unusedCapacityBid = round2(Math.max(0, artist.dailyAvailabilityBid - utilizedBid));

    let previousMonth = null;
    if (prevMap && prevAvailMap) {
      const pm = prevMap.get(artist.userId) || {};
      const pa = prevAvailMap.get(artist.userId);
      const prevUtil = round2(pm.utilizedBid || 0);
      const prevAssign = round2(pm.assignedBid || 0);
      const prevEff = calcPctOrNull(prevUtil, prevAssign);
      const prevCap = pa ? calcPctOrNull(prevUtil, pa.dailyAvailabilityBid) : null;
      previousMonth = {
        utilizedBid: prevUtil,
        efficiencyPct: prevEff,
        capacityUtilizationPct: prevCap,
        efficiencyDeltaPct: efficiencyPct !== null && prevEff !== null ? round2(efficiencyPct - prevEff) : null
      };
    }

    return {
      artistId: artist.userId,
      employeeCode: artist.employeeCode,
      artistName: artist.artistName,
      roleName: artist.roleName,
      departmentId: artist.departmentId,
      departmentName: artist.departmentName,
      leadId: artist.leadId,
      leadName: artist.leadName,
      leadSource: artist.leadSource,
      workingDays: artist.workingDays,
      approvedLeaveDays: leaveTrackingAvailable ? artist.approvedLeaveDays : null,
      totalDailyAvailabilityBid: artist.dailyAvailabilityBid,
      sumOfDaily,
      assignedBid,
      utilizedBid,
      remainingBid,
      earnedTargetBid,
      completedWorkUtilizedBid,
      assignedTasksCount: Number(m.assignedTasksCount || 0),
      completedTasksCount: Number(m.completedTasksCount || 0),
      capacityUtilizationPct,
      efficiencyPct,
      completedEfficiencyPct,
      unusedCapacityBid,
      isOverUtilized,
      hasUnusedCapacity,
      breakHours: bi.breakHours,
      idleHours: bi.idleHours,
      previousMonth
    };
  });

  if (filters.search) {
    const needle = filters.search.toLowerCase();
    rows = rows.filter(
      (r) =>
        r.artistName.toLowerCase().includes(needle) ||
        r.employeeCode.toLowerCase().includes(needle) ||
        r.departmentName.toLowerCase().includes(needle) ||
        String(r.leadName || '').toLowerCase().includes(needle)
    );
  }

  // Sort alphabetically by Artist Name by default (matching Excel Pivot row order)
  rows.sort((a, b) => a.artistName.localeCompare(b.artistName));

  // Department summary across ALL matching rows
  const deptSummaryMap = new Map();
  for (const r of rows) {
    const k = r.departmentName || 'Unassigned';
    if (!deptSummaryMap.has(k)) {
      deptSummaryMap.set(k, {
        departmentId: r.departmentId,
        departmentName: k,
        artistCount: 0,
        workingDays: 0,
        approvedLeaveDays: 0,
        totalDailyAvailabilityBid: 0,
        assignedBid: 0,
        utilizedBid: 0,
        remainingBid: 0,
        earnedTargetBid: 0,
        completedWorkUtilizedBid: 0,
        overUtilizedArtistsCount: 0,
        unusedCapacityArtistsCount: 0
      });
    }
    const ds = deptSummaryMap.get(k);
    ds.artistCount += 1;
    ds.workingDays += r.workingDays;
    ds.approvedLeaveDays += r.approvedLeaveDays;
    ds.totalDailyAvailabilityBid = round2(ds.totalDailyAvailabilityBid + r.totalDailyAvailabilityBid);
    ds.assignedBid = round2(ds.assignedBid + r.assignedBid);
    ds.utilizedBid = round2(ds.utilizedBid + r.utilizedBid);
    ds.earnedTargetBid = round2(ds.earnedTargetBid + r.earnedTargetBid);
    ds.completedWorkUtilizedBid = round2(ds.completedWorkUtilizedBid + r.completedWorkUtilizedBid);
    if (r.isOverUtilized) ds.overUtilizedArtistsCount += 1;
    if (r.hasUnusedCapacity) ds.unusedCapacityArtistsCount += 1;
  }

  const departmentSummaries = Array.from(deptSummaryMap.values()).map((ds) => {
    ds.remainingBid = round2(ds.assignedBid - ds.utilizedBid);
    ds.capacityUtilizationPct = calcPctOrNull(ds.utilizedBid, ds.totalDailyAvailabilityBid);
    ds.efficiencyPct = calcPctOrNull(ds.utilizedBid, ds.assignedBid);
    return ds;
  }).sort((a, b) => a.departmentName.localeCompare(b.departmentName));

  const grandAvail = round2(rows.reduce((s, r) => s + r.totalDailyAvailabilityBid, 0));
  const grandAssigned = round2(rows.reduce((s, r) => s + r.assignedBid, 0));
  const grandUtilized = round2(rows.reduce((s, r) => s + r.utilizedBid, 0));
  const grandDaily = round2(rows.reduce((s, r) => s + r.sumOfDaily, 0));
  const grandEarned = round2(rows.reduce((s, r) => s + r.earnedTargetBid, 0));
  const grandCompUtil = round2(rows.reduce((s, r) => s + r.completedWorkUtilizedBid, 0));
  const grandLeaves = leaveTrackingAvailable
    ? rows.reduce((s, r) => s + Number(r.approvedLeaveDays || 0), 0)
    : null;

  const { page, pageSize, offset } = pagination;
  const totalRecords = rows.length;
  const pagedItems = rows.slice(offset, offset + pageSize);

  return {
    success: true,
    reportType: 'artist-efficiency',
    scope: scope.scopeLevel,
    rolePopulation: filters.includeLeads ? 'artists_and_leads' : 'artists_only',
    leaveTrackingAvailable,
    window: {
      ...availWindow,
      studioWorkingDays: avail.studioWorkingDays ?? countWorkingDaysMonSat(availStart, availEnd),
      month: filters.month,
      year: filters.year,
      previousMonth: prevWindow
    },
    training: buildTrainingStatusObject(),
    pagination: {
      page,
      pageSize,
      totalRecords,
      totalPages: Math.max(1, Math.ceil(totalRecords / pageSize))
    },
    grandTotal: {
      artistCount: rows.length,
      workingDays: rows.reduce((s, r) => s + r.workingDays, 0),
      approvedLeaveDays: grandLeaves,
      totalDailyAvailabilityBid: grandAvail,
      sumOfDaily: grandDaily,
      assignedBid: grandAssigned,
      utilizedBid: grandUtilized,
      remainingBid: round2(grandAssigned - grandUtilized),
      earnedTargetBid: grandEarned,
      completedWorkUtilizedBid: grandCompUtil,
      capacityUtilizationPct: calcPctOrNull(grandUtilized, grandAvail),
      efficiencyPct: calcPctOrNull(grandUtilized, grandAssigned),
      completedEfficiencyPct: calcPctOrNull(grandEarned, grandCompUtil),
      overUtilizedArtistsCount: rows.filter((r) => r.isOverUtilized).length,
      unusedCapacityArtistsCount: rows.filter((r) => r.hasUnusedCapacity).length,
      breakHours: round2(rows.reduce((s, r) => s + r.breakHours, 0)),
      idleHours: round2(rows.reduce((s, r) => s + r.idleHours, 0))
    },
    departmentSummaries,
    items: pagedItems
  };
}

module.exports = {
  getArtistEfficiencyReport
};
