const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const { sql, config } = require('../config/db');
const {
  VALID_HOLIDAY_TYPES,
  getTodayYmdIst,
  parseIsoDateOnly,
  normalizeDayPortion,
  formatDayPortionLabel,
  portionsOverlap,
  hasLeaveFeatureSchema,
  getWeeklyOffConfig,
  findNextWeeklyOffOccurrence,
  getPublishedHolidaysInRange,
  buildHolidayHalfMap,
  calculateHolidayDuration,
  calculateEffectiveLeaveDuration,
  resolveHrLeaveAuthorization,
  getUsersLeaveCoverageForDate,
  scanAttendanceLeaveConflicts,
} = require('../services/leaveHolidayService');

const STUDIO_ADMIN_ROLES = new Set(['Super Admin', 'Admin', 'Production Head']);
const DEPARTMENT_LEAD_ROLES = new Set(['Team Lead', 'Lead', 'Department Supervisor']);
const PROJECT_MANAGER_ROLE = 'Project Manager';
const VALID_STATUS_FILTERS = new Set(['Pending', 'Approved', 'Rejected', 'Cancelled']);
const UPLOAD_ROOT = path.resolve(__dirname, '..', 'uploads', 'leaves');

function parsePositiveBigInt(value) {
  if (value === undefined || value === null || value === '') return null;
  const str = String(value).trim();
  if (!/^\d+$/.test(str)) return null;
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  return str;
}

/**
 * Resolve fresh authoritative role, department, and HR holiday RBAC context from SQL Server.
 */
async function getRequesterContext(pool, reqUser) {
  const userId = parsePositiveBigInt(reqUser?.userId);
  if (!userId) return null;

  const res = await pool.request()
    .input('UserId', sql.BigInt, userId)
    .query(`
      SELECT TOP 1
        u.UserId,
        u.FullName,
        u.EmployeeCode,
        u.HomeDepartmentId,
        u.ReportingManagerId,
        u.IsActive,
        ISNULL(r.RoleName, '') AS RoleName,
        d.DepartmentName
      FROM UserMaster u
      LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      WHERE u.UserId = @UserId
    `);

  const row = res.recordset[0];
  if (!row || !row.IsActive) return null;

  const roleName = String(row.RoleName || reqUser?.roleName || '').trim();
  const isStudioAdmin = STUDIO_ADMIN_ROLES.has(roleName);
  const isDeptLead = DEPARTMENT_LEAD_ROLES.has(roleName);
  const isProjectManager = roleName === PROJECT_MANAGER_ROLE;
  const hrAuth = await resolveHrLeaveAuthorization(pool, userId, roleName);

  return {
    userId: String(row.UserId),
    fullName: row.FullName,
    employeeCode: row.EmployeeCode,
    roleName,
    departmentId: row.HomeDepartmentId !== null && row.HomeDepartmentId !== undefined
      ? Number(row.HomeDepartmentId)
      : null,
    departmentName: row.DepartmentName || null,
    reportingManagerId: row.ReportingManagerId !== null && row.ReportingManagerId !== undefined
      ? String(row.ReportingManagerId)
      : null,
    isStudioAdmin,
    isDeptLead,
    isProjectManager,
    canApprove: isStudioAdmin || isDeptLead || isProjectManager || hrAuth.canManageHolidays,
    canManageHolidays: hrAuth.canManageHolidays,
    canResolveConflicts: hrAuth.canResolveConflicts,
    hasHrPermission: hrAuth.hasHrPermission,
  };
}

function canViewLeaveRow(ctx, row) {
  if (!ctx || !row) return false;
  if (ctx.isStudioAdmin || ctx.canManageHolidays) return true;
  if (String(row.UserId) === ctx.userId) return true;
  if (row.SupervisorId !== null && row.SupervisorId !== undefined && String(row.SupervisorId) === ctx.userId) {
    return true;
  }
  if (ctx.isDeptLead || ctx.isProjectManager) {
    return (
      ctx.departmentId !== null &&
      row.EmployeeDepartmentId !== null &&
      row.EmployeeDepartmentId !== undefined &&
      Number(row.EmployeeDepartmentId) === Number(ctx.departmentId)
    );
  }
  return false;
}

function canReviewLeaveRow(ctx, row) {
  if (!ctx || !row || !ctx.canApprove) {
    return { allowed: false, reason: 'You do not have permission to approve or reject leave requests' };
  }
  if (String(row.UserId) === ctx.userId) {
    return { allowed: false, reason: 'Self-approval is strictly prohibited. Another authorized approver must review your leave request.' };
  }
  if (ctx.isStudioAdmin || ctx.canManageHolidays) {
    return { allowed: true };
  }
  const empRole = String(row.EmployeeRoleName || '').trim();
  if (STUDIO_ADMIN_ROLES.has(empRole) || DEPARTMENT_LEAD_ROLES.has(empRole) || empRole === PROJECT_MANAGER_ROLE) {
    return { allowed: false, reason: 'Lead, Admin, and Executive leave requests require authorized Studio Admin / HR approval' };
  }
  const isAssignedSupervisor =
    row.SupervisorId !== null &&
    row.SupervisorId !== undefined &&
    String(row.SupervisorId) === ctx.userId;
  const isSameDepartment =
    ctx.departmentId !== null &&
    row.EmployeeDepartmentId !== null &&
    row.EmployeeDepartmentId !== undefined &&
    Number(row.EmployeeDepartmentId) === Number(ctx.departmentId);

  if (isAssignedSupervisor || isSameDepartment) {
    return { allowed: true };
  }

  return { allowed: false, reason: 'You can only manage leave requests within your authorized department' };
}

function mapLeaveRow(r) {
  const dayPortion = normalizeDayPortion(r.DayPortion) || 'FULL_DAY';
  return {
    id: String(r.LeaveId),
    userId: String(r.UserId),
    supervisorId: r.SupervisorId !== null && r.SupervisorId !== undefined ? String(r.SupervisorId) : null,
    userName: r.EmployeeName,
    employeeCode: r.EmployeeCode,
    roleName: r.EmployeeRoleName || null,
    departmentId: r.EmployeeDepartmentId !== null && r.EmployeeDepartmentId !== undefined ? String(r.EmployeeDepartmentId) : null,
    departmentName: r.DepartmentName || 'General',
    type: r.LeaveType,
    reason: r.Reason,
    startDate: r.StartDateIso,
    endDate: r.EndDateIso,
    dayPortion,
    dayPortionLabel: formatDayPortionLabel(dayPortion),
    totalDays: Number(r.TotalDays),
    attachmentName: r.AttachmentName || null,
    hasAttachment: Boolean(r.AttachmentPath),
    status: r.Status,
    remarks: r.Remarks || null,
    approvedBy: r.ApprovedBy !== null && r.ApprovedBy !== undefined ? String(r.ApprovedBy) : null,
    approvedByName: r.ApprovedByName || null,
    approvedDate: r.ApprovedDate || null,
    rejectedBy: r.RejectedBy !== null && r.RejectedBy !== undefined ? String(r.RejectedBy) : null,
    rejectedByName: r.RejectedByName || null,
    rejectedDate: r.RejectedDate || null,
    cancelledBy: r.CancelledBy !== null && r.CancelledBy !== undefined ? String(r.CancelledBy) : null,
    cancelledByName: r.CancelledByName || null,
    cancelledDate: r.CancelledDate || null,
    createdDate: r.CreatedDate || null,
    modifiedDate: r.ModifiedDate || null,
  };
}

function buildLeaveSelectBase(schema) {
  const portionCol = schema.hasDayPortion ? 'l.DayPortion' : "'FULL_DAY' AS DayPortion";
  const attachCols = schema.hasDayPortion
    ? 'l.AttachmentPath, l.AttachmentName,'
    : 'NULL AS AttachmentPath, NULL AS AttachmentName,';
  return `
    SELECT
      l.LeaveId,
      l.UserId,
      l.SupervisorId,
      l.LeaveType,
      l.Reason,
      CONVERT(varchar(10), l.FromDate, 23) AS StartDateIso,
      CONVERT(varchar(10), l.ToDate, 23) AS EndDateIso,
      ${portionCol},
      ${attachCols}
      l.TotalDays,
      l.Status,
      l.Remarks,
      l.ApprovedBy,
      ab.FullName AS ApprovedByName,
      l.ApprovedDate,
      l.RejectedBy,
      rb.FullName AS RejectedByName,
      l.RejectedDate,
      l.CancelledBy,
      cb.FullName AS CancelledByName,
      l.CancelledDate,
      l.CreatedDate,
      l.ModifiedDate,
      u.FullName AS EmployeeName,
      u.EmployeeCode,
      u.HomeDepartmentId AS EmployeeDepartmentId,
      ISNULL(r.RoleName, '') AS EmployeeRoleName,
      ISNULL(d.DepartmentName, 'General') AS DepartmentName
    FROM LeaveRequest l
    JOIN UserMaster u ON l.UserId = u.UserId
    LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
    LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
    LEFT JOIN UserMaster ab ON l.ApprovedBy = ab.UserId
    LEFT JOIN UserMaster rb ON l.RejectedBy = rb.UserId
    LEFT JOIN UserMaster cb ON l.CancelledBy = cb.UserId
  `;
}

async function getLeaveRowById(executor, leaveId) {
  const schema = await hasLeaveFeatureSchema(executor);
  const res = await executor.request()
    .input('LeaveId', sql.BigInt, leaveId)
    .query(`
      ${buildLeaveSelectBase(schema)}
      WHERE l.LeaveId = @LeaveId AND l.IsDeleted = 0
    `);
  return res.recordset[0] || null;
}

/**
 * POST /api/leaves
 * Submit a new leave request (Full Day, 1st Half, or 2nd Half) with optional attachment.
 * Excludes Sundays and Published Studio Holidays from calculated leave duration.
 */
async function submitLeave(req, res) {
  let tx = null;
  const uploadedFile = req.file || null;
  try {
    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) {
      if (uploadedFile?.path) try { fs.unlinkSync(uploadedFile.path); } catch (_) { }
      return res.status(401).json({ success: false, message: 'Authenticated user account is inactive or not found' });
    }

    const leaveType = String(req.body?.leaveType || req.body?.type || '').trim();
    const reason = String(req.body?.reason || '').trim();
    const parsedFrom = parseIsoDateOnly(req.body?.fromDate || req.body?.startDate);
    const parsedTo = parseIsoDateOnly(req.body?.toDate || req.body?.endDate || req.body?.fromDate || req.body?.startDate);
    const dayPortion = normalizeDayPortion(req.body?.dayPortion || req.body?.durationType);

    if (!leaveType || leaveType.length > 50) {
      if (uploadedFile?.path) try { fs.unlinkSync(uploadedFile.path); } catch (_) { }
      return res.status(400).json({ success: false, message: 'Valid leave type is required (max 50 characters)' });
    }
    if (!dayPortion) {
      if (uploadedFile?.path) try { fs.unlinkSync(uploadedFile.path); } catch (_) { }
      return res.status(400).json({ success: false, message: 'Invalid duration option. Expected Full Day, 1st Half, or 2nd Half' });
    }
    if (!reason || reason.length > 1000) {
      if (uploadedFile?.path) try { fs.unlinkSync(uploadedFile.path); } catch (_) { }
      return res.status(400).json({ success: false, message: 'Reason is required (max 1000 characters)' });
    }
    if (!parsedFrom || !parsedTo) {
      if (uploadedFile?.path) try { fs.unlinkSync(uploadedFile.path); } catch (_) { }
      return res.status(400).json({ success: false, message: 'Valid fromDate and toDate (YYYY-MM-DD) are required' });
    }
    if (parsedTo.utcDate.getTime() < parsedFrom.utcDate.getTime()) {
      if (uploadedFile?.path) try { fs.unlinkSync(uploadedFile.path); } catch (_) { }
      return res.status(400).json({ success: false, message: 'End date cannot be earlier than start date' });
    }
    if ((dayPortion === 'FIRST_HALF' || dayPortion === 'SECOND_HALF') && parsedFrom.iso !== parsedTo.iso) {
      if (uploadedFile?.path) try { fs.unlinkSync(uploadedFile.path); } catch (_) { }
      return res.status(400).json({ success: false, message: 'Half-day leave allows selecting a single date only' });
    }
    const calendarDays = Math.round((parsedTo.utcDate.getTime() - parsedFrom.utcDate.getTime()) / 86400000) + 1;
    if (calendarDays < 1 || calendarDays > 365) {
      if (uploadedFile?.path) try { fs.unlinkSync(uploadedFile.path); } catch (_) { }
      return res.status(400).json({ success: false, message: 'Leave range must be between 1 and 365 calendar days' });
    }

    const schema = await hasLeaveFeatureSchema(pool);
    const weeklyOff = await getWeeklyOffConfig(pool);
    const holidays = await getPublishedHolidaysInRange(pool, parsedFrom.iso, parsedTo.iso);
    const holidayMap = buildHolidayHalfMap(holidays, parsedFrom.iso, parsedTo.iso, weeklyOff.weeklyOffSet);
    const calc = calculateEffectiveLeaveDuration({
      startYmd: parsedFrom.iso,
      endYmd: parsedTo.iso,
      dayPortion,
      holidayHalfMap: holidayMap,
      weeklyOffSet: weeklyOff.weeklyOffSet,
    });

    if (calc.totalDays <= 0) {
      if (uploadedFile?.path) try { fs.unlinkSync(uploadedFile.path); } catch (_) { }
      return res.status(400).json({
        success: false,
        message: 'Selected leave period has 0 working days (covered completely by weekly off and/or Studio Holiday)',
      });
    }

    tx = new sql.Transaction(pool);
    await tx.begin();

    // Serialize leave submission per employee to eliminate concurrent overlap race conditions
    await new sql.Request(tx)
      .input('Resource', sql.NVarChar(100), `LEAVE_USER_${ctx.userId}`)
      .query(`
        DECLARE @lr INT;
        EXEC @lr = sp_getapplock @Resource = @Resource, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 5000;
      `);

    const portionSql = schema.hasDayPortion ? 'DayPortion' : "'FULL_DAY' AS DayPortion";
    const overlapRes = await new sql.Request(tx)
      .input('UserId', sql.BigInt, ctx.userId)
      .input('FromDate', sql.Date, parsedFrom.iso)
      .input('ToDate', sql.Date, parsedTo.iso)
      .query(`
        SELECT
          LeaveId,
          Status,
          LeaveType,
          ${portionSql},
          CONVERT(varchar(10), FromDate, 23) AS StartDateIso,
          CONVERT(varchar(10), ToDate, 23) AS EndDateIso
        FROM LeaveRequest WITH (UPDLOCK, HOLDLOCK)
        WHERE UserId = @UserId
          AND IsDeleted = 0
          AND Status IN ('Pending', 'Approved')
          AND FromDate <= @ToDate
          AND ToDate >= @FromDate
      `);

    const conflicting = (overlapRes.recordset || []).find((existing) => portionsOverlap(existing.DayPortion, dayPortion));
    if (conflicting) {
      await tx.rollback();
      tx = null;
      if (uploadedFile?.path) try { fs.unlinkSync(uploadedFile.path); } catch (_) { }
      return res.status(409).json({
        success: false,
        message: `Overlapping ${conflicting.Status} ${conflicting.LeaveType} (${formatDayPortionLabel(conflicting.DayPortion)}) request exists for ${conflicting.StartDateIso} to ${conflicting.EndDateIso}`,
      });
    }

    const attachmentRelPath = uploadedFile ? uploadedFile.filename : null;
    const attachmentName = uploadedFile ? String(uploadedFile.originalname || '').slice(0, 255) : null;

    const insertReq = new sql.Request(tx)
      .input('UserId', sql.BigInt, ctx.userId)
      .input('SupervisorId', sql.BigInt, ctx.reportingManagerId || null)
      .input('LeaveType', sql.NVarChar(50), leaveType)
      .input('Reason', sql.NVarChar(1000), reason)
      .input('FromDate', sql.Date, parsedFrom.iso)
      .input('ToDate', sql.Date, parsedTo.iso)
      .input('TotalDays', sql.Decimal(6, 2), calc.totalDays);

    let insertSql;
    if (schema.hasDayPortion) {
      insertReq.input('DayPortion', sql.VarChar(20), dayPortion);
      insertReq.input('AttachmentPath', sql.NVarChar(500), attachmentRelPath);
      insertReq.input('AttachmentName', sql.NVarChar(255), attachmentName);
      insertSql = `
        INSERT INTO LeaveRequest (
          UserId, SupervisorId, LeaveType, Reason, FromDate, ToDate, TotalDays, DayPortion, AttachmentPath, AttachmentName,
          Status, CreatedBy, CreatedDate, IsDeleted
        )
        OUTPUT INSERTED.LeaveId
        VALUES (
          @UserId, @SupervisorId, @LeaveType, @Reason, @FromDate, @ToDate, @TotalDays, @DayPortion, @AttachmentPath, @AttachmentName,
          'Pending', @UserId, GETDATE(), 0
        )
      `;
    } else {
      insertSql = `
        INSERT INTO LeaveRequest (
          UserId, SupervisorId, LeaveType, Reason, FromDate, ToDate, TotalDays, Status, CreatedBy, CreatedDate, IsDeleted
        )
        OUTPUT INSERTED.LeaveId
        VALUES (
          @UserId, @SupervisorId, @LeaveType, @Reason, @FromDate, @ToDate, @TotalDays, 'Pending', @UserId, GETDATE(), 0
        )
      `;
    }

    const insertRes = await insertReq.query(insertSql);
    const leaveId = String(insertRes.recordset[0].LeaveId);
    await tx.commit();
    tx = null;

    const createdRow = await getLeaveRowById(pool, leaveId);
    return res.status(201).json({
      success: true,
      message: 'Leave request submitted successfully',
      leaveId,
      calculation: calc,
      item: createdRow ? mapLeaveRow(createdRow) : null,
    });
  } catch (err) {
    if (tx) {
      try { await tx.rollback(); } catch (_) { }
    }
    if (uploadedFile?.path) try { fs.unlinkSync(uploadedFile.path); } catch (_) { }
    console.error('[leaveController.submitLeave] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to submit leave request', error: err.message });
  }
}

/**
 * GET /api/leaves/filters
 */
async function getLeaveFilterOptions(req, res) {
  try {
    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) {
      return res.status(401).json({ success: false, message: 'Authenticated user account is inactive or not found' });
    }

    let departments = [];
    let employees = [];

    if (ctx.isStudioAdmin || ctx.canManageHolidays) {
      const deptRes = await pool.request().query(`
        SELECT DepartmentId, DepartmentName
        FROM DepartmentMaster
        WHERE IsActive = 1
        ORDER BY DepartmentName ASC
      `);
      departments = deptRes.recordset.map((d) => ({
        id: String(d.DepartmentId),
        name: d.DepartmentName,
      }));

      const empRes = await pool.request().query(`
        SELECT
          u.UserId,
          u.FullName,
          u.EmployeeCode,
          u.HomeDepartmentId,
          ISNULL(d.DepartmentName, 'General') AS DepartmentName,
          ISNULL(r.RoleName, '') AS RoleName
        FROM UserMaster u
        LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
        LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
        WHERE u.IsActive = 1
          OR EXISTS (SELECT 1 FROM LeaveRequest l WHERE l.UserId = u.UserId AND l.IsDeleted = 0)
        ORDER BY u.FullName ASC
      `);
      employees = empRes.recordset.map((e) => ({
        id: String(e.UserId),
        fullName: e.FullName,
        employeeCode: e.EmployeeCode,
        departmentId: e.HomeDepartmentId !== null && e.HomeDepartmentId !== undefined ? String(e.HomeDepartmentId) : null,
        departmentName: e.DepartmentName,
        roleName: e.RoleName,
      }));
    } else if (ctx.isDeptLead || ctx.isProjectManager) {
      if (ctx.departmentId !== null) {
        const deptRes = await pool.request()
          .input('DepartmentId', sql.BigInt, ctx.departmentId)
          .query(`
            SELECT DepartmentId, DepartmentName
            FROM DepartmentMaster
            WHERE DepartmentId = @DepartmentId
          `);
        departments = deptRes.recordset.map((d) => ({
          id: String(d.DepartmentId),
          name: d.DepartmentName,
        }));
      }

      const empRes = await pool.request()
        .input('RequesterUserId', sql.BigInt, ctx.userId)
        .input('RequesterDeptId', sql.BigInt, ctx.departmentId)
        .query(`
          SELECT DISTINCT
            u.UserId,
            u.FullName,
            u.EmployeeCode,
            u.HomeDepartmentId,
            ISNULL(d.DepartmentName, 'General') AS DepartmentName,
            ISNULL(r.RoleName, '') AS RoleName
          FROM UserMaster u
          LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
          LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
          WHERE (u.UserId = @RequesterUserId
            OR u.ReportingManagerId = @RequesterUserId
            OR (@RequesterDeptId IS NOT NULL AND u.HomeDepartmentId = @RequesterDeptId))
            AND (
              u.IsActive = 1
              OR EXISTS (SELECT 1 FROM LeaveRequest l WHERE l.UserId = u.UserId AND l.IsDeleted = 0)
            )
          ORDER BY u.FullName ASC
        `);
      employees = empRes.recordset.map((e) => ({
        id: String(e.UserId),
        fullName: e.FullName,
        employeeCode: e.EmployeeCode,
        departmentId: e.HomeDepartmentId !== null && e.HomeDepartmentId !== undefined ? String(e.HomeDepartmentId) : null,
        departmentName: e.DepartmentName,
        roleName: e.RoleName,
      }));
    }

    const typesRes = await pool.request().query(`
      SELECT DISTINCT LeaveType
      FROM LeaveRequest
      WHERE IsDeleted = 0 AND LeaveType IS NOT NULL AND LTRIM(RTRIM(LeaveType)) <> ''
      ORDER BY LeaveType ASC
    `);
    const existingTypes = typesRes.recordset.map((t) => t.LeaveType);
    const defaultTypes = ['Vacation', 'Sick', 'Casual', 'Earned', 'Emergency', 'Unpaid'];
    const leaveTypes = Array.from(new Set([...defaultTypes, ...existingTypes]));

    return res.json({
      success: true,
      departments,
      employees,
      leaveTypes,
      statuses: ['Pending', 'Approved', 'Rejected', 'Cancelled'],
      dayPortions: [
        { value: 'FULL_DAY', label: 'Full Day (1.0 day)' },
        { value: 'FIRST_HALF', label: '1st Half (0.5 day)' },
        { value: 'SECOND_HALF', label: '2nd Half (0.5 day)' },
      ],
      scope: {
        userId: ctx.userId,
        fullName: ctx.fullName,
        employeeCode: ctx.employeeCode,
        roleName: ctx.roleName,
        departmentId: ctx.departmentId !== null ? String(ctx.departmentId) : null,
        departmentName: ctx.departmentName,
        canApprove: ctx.canApprove,
        canViewAllDepartments: ctx.isStudioAdmin || ctx.canManageHolidays,
        canManageHolidays: ctx.canManageHolidays,
        canResolveConflicts: ctx.canResolveConflicts,
      },
    });
  } catch (err) {
    console.error('[leaveController.getLeaveFilterOptions] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load leave filter options' });
  }
}

function buildLeaveFilterContext(ctx, req) {
  const requestedScope = String(req.query?.scope || '').trim().toLowerCase();
  const statusFilter = String(req.query?.status || '').trim();
  const leaveTypeFilter = String(req.query?.leaveType || '').trim();
  const search = String(req.query?.search || '').trim();
  const filterDeptRaw = req.query?.departmentId;
  const filterUserRaw = req.query?.userId;
  const filterFromRaw = req.query?.fromDate;
  const filterToRaw = req.query?.toDate;

  if (statusFilter && statusFilter.toUpperCase() !== 'ALL' && !VALID_STATUS_FILTERS.has(statusFilter)) {
    return { errorStatus: 400, errorMessage: 'Invalid status filter' };
  }

  let filterDeptId = null;
  if (filterDeptRaw !== undefined && filterDeptRaw !== null && String(filterDeptRaw).trim() !== '' && String(filterDeptRaw).toUpperCase() !== 'ALL') {
    filterDeptId = parsePositiveBigInt(filterDeptRaw);
    if (!filterDeptId) return { errorStatus: 400, errorMessage: 'Invalid departmentId filter' };
  }

  let filterUserId = null;
  if (filterUserRaw !== undefined && filterUserRaw !== null && String(filterUserRaw).trim() !== '' && String(filterUserRaw).toUpperCase() !== 'ALL') {
    filterUserId = parsePositiveBigInt(filterUserRaw);
    if (!filterUserId) return { errorStatus: 400, errorMessage: 'Invalid userId filter' };
  }

  let filterFromDate = null;
  if (filterFromRaw !== undefined && filterFromRaw !== null && String(filterFromRaw).trim() !== '') {
    const parsed = parseIsoDateOnly(String(filterFromRaw));
    if (!parsed) return { errorStatus: 400, errorMessage: 'Invalid fromDate filter (expected YYYY-MM-DD)' };
    filterFromDate = parsed.iso;
  }

  let filterToDate = null;
  if (filterToRaw !== undefined && filterToRaw !== null && String(filterToRaw).trim() !== '') {
    const parsed = parseIsoDateOnly(String(filterToRaw));
    if (!parsed) return { errorStatus: 400, errorMessage: 'Invalid toDate filter (expected YYYY-MM-DD)' };
    filterToDate = parsed.iso;
  }

  if (filterFromDate && filterToDate && filterToDate < filterFromDate) {
    return { errorStatus: 400, errorMessage: 'Filter toDate cannot be earlier than fromDate' };
  }

  const hasStudioScope = ctx.isStudioAdmin || ctx.canManageHolidays;
  if (!ctx.canApprove) {
    if (requestedScope === 'team' || requestedScope === 'all') {
      return { errorStatus: 403, errorMessage: 'Artists can only view their own leave requests' };
    }
    if (filterDeptId !== null) {
      return { errorStatus: 403, errorMessage: 'Unauthorized department filter' };
    }
    if (filterUserId !== null && filterUserId !== ctx.userId) {
      return { errorStatus: 403, errorMessage: "You cannot view another employee's leave requests" };
    }
  } else if (!hasStudioScope) {
    if (requestedScope === 'all') {
      return { errorStatus: 403, errorMessage: 'You do not have studio-wide leave access' };
    }
    if (filterDeptId !== null && (ctx.departmentId === null || Number(filterDeptId) !== Number(ctx.departmentId))) {
      return { errorStatus: 403, errorMessage: 'Unauthorized department access' };
    }
  }

  return {
    requestedScope,
    statusFilter,
    leaveTypeFilter,
    search,
    filterDeptId,
    filterUserId,
    filterFromDate,
    filterToDate,
    hasStudioScope,
  };
}

async function applyLeaveWhereClause(pool, ctx, parsed, request) {
  if (parsed.filterUserId !== null && !parsed.hasStudioScope && ctx.canApprove && parsed.filterUserId !== ctx.userId) {
    const targetRes = await pool.request()
      .input('TargetUserId', sql.BigInt, parsed.filterUserId)
      .query('SELECT TOP 1 UserId, HomeDepartmentId, ReportingManagerId FROM UserMaster WHERE UserId = @TargetUserId');
    const target = targetRes.recordset[0];
    const targetAllowed = target && (
      (target.ReportingManagerId !== null && String(target.ReportingManagerId) === ctx.userId) ||
      (ctx.departmentId !== null && target.HomeDepartmentId !== null && Number(target.HomeDepartmentId) === Number(ctx.departmentId))
    );
    if (!targetAllowed) {
      return { errorStatus: 403, errorMessage: 'Employee is outside your authorized department' };
    }
  }

  request
    .input('RequesterUserId', sql.BigInt, ctx.userId)
    .input('RequesterDeptId', sql.BigInt, ctx.departmentId);

  const conditions = ['l.IsDeleted = 0'];

  if (!ctx.canApprove || parsed.requestedScope === 'mine') {
    conditions.push('l.UserId = @RequesterUserId');
  } else if (!parsed.hasStudioScope) {
    conditions.push(`(
      l.UserId = @RequesterUserId
      OR l.SupervisorId = @RequesterUserId
      OR (@RequesterDeptId IS NOT NULL AND u.HomeDepartmentId = @RequesterDeptId)
    )`);
    if (parsed.requestedScope === 'team') {
      conditions.push('l.UserId <> @RequesterUserId');
    }
  }

  if (parsed.filterDeptId !== null) {
    request.input('FilterDepartmentId', sql.BigInt, parsed.filterDeptId);
    conditions.push('u.HomeDepartmentId = @FilterDepartmentId');
  }
  if (parsed.filterUserId !== null) {
    request.input('FilterUserId', sql.BigInt, parsed.filterUserId);
    conditions.push('l.UserId = @FilterUserId');
  }
  if (parsed.leaveTypeFilter && parsed.leaveTypeFilter.toUpperCase() !== 'ALL') {
    request.input('LeaveType', sql.NVarChar(50), parsed.leaveTypeFilter);
    conditions.push('LOWER(l.LeaveType) = LOWER(@LeaveType)');
  }
  if (parsed.filterFromDate) {
    request.input('FilterFromDate', sql.Date, parsed.filterFromDate);
    conditions.push('l.ToDate >= @FilterFromDate');
  }
  if (parsed.filterToDate) {
    request.input('FilterToDate', sql.Date, parsed.filterToDate);
    conditions.push('l.FromDate <= @FilterToDate');
  }
  if (parsed.search) {
    request.input('Search', sql.NVarChar(250), `%${parsed.search.toLowerCase()}%`);
    conditions.push(`(
      LOWER(u.FullName) LIKE @Search
      OR LOWER(u.EmployeeCode) LIKE @Search
      OR LOWER(l.LeaveType) LIKE @Search
      OR LOWER(l.Reason) LIKE @Search
      OR LOWER(ISNULL(d.DepartmentName, '')) LIKE @Search
    )`);
  }

  return { conditions };
}

/**
 * GET /api/leaves
 */
async function getLeaves(req, res) {
  try {
    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) {
      return res.status(401).json({ success: false, message: 'Authenticated user account is inactive or not found' });
    }

    const parsed = buildLeaveFilterContext(ctx, req);
    if (parsed.errorStatus) {
      return res.status(parsed.errorStatus).json({ success: false, message: parsed.errorMessage });
    }

    const page = Math.max(1, parseInt(String(req.query?.page || '1'), 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query?.pageSize || '25'), 10) || 25));
    const schema = await hasLeaveFeatureSchema(pool);

    const baseRequest = pool.request();
    const clause = await applyLeaveWhereClause(pool, ctx, parsed, baseRequest);
    if (clause.errorStatus) {
      return res.status(clause.errorStatus).json({ success: false, message: clause.errorMessage });
    }

    const summaryWhereClause = clause.conditions.join(' AND ');
    const summaryRes = await baseRequest.query(`
      SELECT
        COUNT(*) AS TotalCount,
        SUM(CASE WHEN l.Status = 'Pending' THEN 1 ELSE 0 END) AS PendingCount,
        SUM(CASE WHEN l.Status = 'Approved' THEN 1 ELSE 0 END) AS ApprovedCount,
        SUM(CASE WHEN l.Status = 'Rejected' THEN 1 ELSE 0 END) AS RejectedCount,
        SUM(CASE WHEN l.Status = 'Cancelled' THEN 1 ELSE 0 END) AS CancelledCount,
        ISNULL(SUM(CASE WHEN l.Status = 'Approved' THEN CAST(l.TotalDays AS DECIMAL(10,2)) ELSE 0 END), 0) AS TotalApprovedDays
      FROM LeaveRequest l
      JOIN UserMaster u ON l.UserId = u.UserId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      WHERE ${summaryWhereClause}
    `);

    const summaryRow = summaryRes.recordset[0] || {};
    const summary = {
      total: Number(summaryRow.TotalCount || 0),
      pending: Number(summaryRow.PendingCount || 0),
      approved: Number(summaryRow.ApprovedCount || 0),
      rejected: Number(summaryRow.RejectedCount || 0),
      cancelled: Number(summaryRow.CancelledCount || 0),
      totalRequests: Number(summaryRow.TotalCount || 0),
      pendingCount: Number(summaryRow.PendingCount || 0),
      approvedCount: Number(summaryRow.ApprovedCount || 0),
      rejectedCount: Number(summaryRow.RejectedCount || 0),
      cancelledCount: Number(summaryRow.CancelledCount || 0),
      totalApprovedDays: Number(summaryRow.TotalApprovedDays || 0),
    };

    const listConditions = [...clause.conditions];
    if (parsed.statusFilter && parsed.statusFilter.toUpperCase() !== 'ALL') {
      baseRequest.input('StatusFilter', sql.NVarChar(20), parsed.statusFilter);
      listConditions.push('l.Status = @StatusFilter');
    }
    const listWhereClause = listConditions.join(' AND ');

    const countRes = await baseRequest.query(`
      SELECT COUNT(*) AS FilteredCount
      FROM LeaveRequest l
      JOIN UserMaster u ON l.UserId = u.UserId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      WHERE ${listWhereClause}
    `);
    const totalCount = Number(countRes.recordset[0]?.FilteredCount || 0);
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * pageSize;

    baseRequest.input('Offset', sql.Int, offset);
    baseRequest.input('PageSize', sql.Int, pageSize);

    const listRes = await baseRequest.query(`
      ${buildLeaveSelectBase(schema)}
      WHERE ${listWhereClause}
      ORDER BY
        CASE WHEN l.Status = 'Pending' THEN 0 ELSE 1 END ASC,
        l.CreatedDate DESC,
        l.LeaveId DESC
      OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY
    `);

    const items = listRes.recordset.map((r) => {
      const mapped = mapLeaveRow(r);
      const reviewCheck = canReviewLeaveRow(ctx, r);
      return {
        ...mapped,
        canApprove: r.Status === 'Pending' && reviewCheck.allowed,
        canReject: r.Status === 'Pending' && reviewCheck.allowed,
        canCancel: r.Status === 'Pending' && (String(r.UserId) === ctx.userId || ctx.isStudioAdmin || ctx.canManageHolidays),
      };
    });

    return res.json({
      success: true,
      items,
      totalCount,
      page: safePage,
      pageSize,
      totalPages,
      summary,
      scope: {
        userId: ctx.userId,
        fullName: ctx.fullName,
        employeeCode: ctx.employeeCode,
        roleName: ctx.roleName,
        departmentId: ctx.departmentId !== null ? String(ctx.departmentId) : null,
        departmentName: ctx.departmentName,
        canApprove: ctx.canApprove,
        canViewAllDepartments: ctx.isStudioAdmin || ctx.canManageHolidays,
        canManageHolidays: ctx.canManageHolidays,
        canResolveConflicts: ctx.canResolveConflicts,
      },
    });
  } catch (err) {
    console.error('[leaveController.getLeaves] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to retrieve leave requests', error: err.message });
  }
}

/**
 * GET /api/leaves/:id
 */
async function getLeaveById(req, res) {
  try {
    const leaveId = parsePositiveBigInt(req.params?.id);
    if (!leaveId) {
      return res.status(400).json({ success: false, message: 'Invalid leave ID' });
    }

    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) {
      return res.status(401).json({ success: false, message: 'Authenticated user account is inactive or not found' });
    }

    const row = await getLeaveRowById(pool, leaveId);
    if (!row) {
      return res.status(404).json({ success: false, message: 'Leave request not found' });
    }

    if (!canViewLeaveRow(ctx, row)) {
      return res.status(403).json({ success: false, message: 'You do not have permission to view this leave request' });
    }

    const reviewCheck = canReviewLeaveRow(ctx, row);
    return res.json({
      success: true,
      item: {
        ...mapLeaveRow(row),
        canApprove: row.Status === 'Pending' && reviewCheck.allowed,
        canReject: row.Status === 'Pending' && reviewCheck.allowed,
        canCancel: row.Status === 'Pending' && (String(row.UserId) === ctx.userId || ctx.isStudioAdmin || ctx.canManageHolidays),
      },
    });
  } catch (err) {
    console.error('[leaveController.getLeaveById] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load leave request detail', error: err.message });
  }
}

/**
 * GET /api/leaves/:id/attachment
 */
async function downloadLeaveAttachment(req, res) {
  try {
    const leaveId = parsePositiveBigInt(req.params?.id);
    if (!leaveId) return res.status(400).json({ success: false, message: 'Invalid leave ID' });

    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const row = await getLeaveRowById(pool, leaveId);
    if (!row) return res.status(404).json({ success: false, message: 'Leave request not found' });
    if (!canViewLeaveRow(ctx, row)) return res.status(403).json({ success: false, message: 'Access denied' });
    if (!row.AttachmentPath) return res.status(404).json({ success: false, message: 'No attachment on this leave request' });

    const safeFile = path.basename(String(row.AttachmentPath));
    const fullPath = path.resolve(UPLOAD_ROOT, safeFile);
    if (!fullPath.startsWith(UPLOAD_ROOT) || !fs.existsSync(fullPath)) {
      return res.status(404).json({ success: false, message: 'Attachment file not found' });
    }
    return res.download(fullPath, row.AttachmentName || safeFile);
  } catch (err) {
    console.error('[leaveController.downloadLeaveAttachment] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to download attachment' });
  }
}

async function processStatusChange(req, res, forcedStatus = null) {
  let tx = null;
  try {
    const leaveId = parsePositiveBigInt(req.params?.id);
    if (!leaveId) {
      return res.status(400).json({ success: false, message: 'Invalid leave ID' });
    }

    const targetStatus = forcedStatus || String(req.body?.status || '').trim();
    const remarksRaw = req.body?.remarks ?? req.body?.reason ?? '';
    const remarks = String(remarksRaw).trim();

    if (!['Approved', 'Rejected', 'Cancelled'].includes(targetStatus)) {
      return res.status(400).json({ success: false, message: 'Status must be Approved, Rejected, or Cancelled' });
    }
    if (remarks.length > 1000) {
      return res.status(400).json({ success: false, message: 'Remarks cannot exceed 1000 characters' });
    }
    if (targetStatus === 'Rejected' && !remarks) {
      return res.status(400).json({ success: false, message: 'Rejection reason / remarks is required' });
    }

    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) {
      return res.status(401).json({ success: false, message: 'Authenticated user account is inactive or not found' });
    }

    tx = new sql.Transaction(pool);
    await tx.begin();

    const existingRes = await new sql.Request(tx)
      .input('LeaveId', sql.BigInt, leaveId)
      .query(`
        SELECT TOP 1
          l.LeaveId,
          l.UserId,
          l.SupervisorId,
          l.Status,
          u.HomeDepartmentId AS EmployeeDepartmentId,
          ISNULL(r.RoleName, '') AS EmployeeRoleName
        FROM LeaveRequest l WITH (UPDLOCK, HOLDLOCK)
        JOIN UserMaster u ON l.UserId = u.UserId
        LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
        WHERE l.LeaveId = @LeaveId AND l.IsDeleted = 0
      `);

    const leave = existingRes.recordset[0];
    if (!leave) {
      await tx.rollback();
      tx = null;
      return res.status(404).json({ success: false, message: 'Leave request not found' });
    }

    if (targetStatus === 'Cancelled') {
      const canCancel = String(leave.UserId) === ctx.userId || ctx.isStudioAdmin || ctx.canManageHolidays;
      if (!canCancel) {
        await tx.rollback();
        tx = null;
        return res.status(403).json({ success: false, message: 'Only the requesting employee or Admin can cancel this leave request' });
      }
    } else {
      const reviewCheck = canReviewLeaveRow(ctx, leave);
      if (!reviewCheck.allowed) {
        await tx.rollback();
        tx = null;
        return res.status(403).json({ success: false, message: reviewCheck.reason });
      }
    }

    if (leave.Status !== 'Pending') {
      await tx.rollback();
      tx = null;
      return res.status(409).json({
        success: false,
        message: `Leave request has already been ${String(leave.Status || '').toLowerCase()} and cannot be modified`,
      });
    }

    const updateReq = new sql.Request(tx)
      .input('LeaveId', sql.BigInt, leaveId)
      .input('Status', sql.NVarChar(20), targetStatus)
      .input('ActorUserId', sql.BigInt, ctx.userId)
      .input('Remarks', sql.NVarChar(1000), remarks || null);

    let setAuditColumns = '';
    if (targetStatus === 'Approved') {
      setAuditColumns = 'ApprovedBy = @ActorUserId, ApprovedDate = GETDATE(),';
    } else if (targetStatus === 'Rejected') {
      setAuditColumns = 'RejectedBy = @ActorUserId, RejectedDate = GETDATE(),';
    } else {
      setAuditColumns = 'CancelledBy = @ActorUserId, CancelledDate = GETDATE(),';
    }

    const updateRes = await updateReq.query(`
      UPDATE LeaveRequest
      SET Status = @Status,
          ${setAuditColumns}
          Remarks = CASE WHEN @Remarks IS NOT NULL THEN @Remarks ELSE Remarks END,
          ModifiedBy = @ActorUserId,
          ModifiedDate = GETDATE()
      WHERE LeaveId = @LeaveId
        AND Status = 'Pending'
        AND IsDeleted = 0
    `);

    if (!updateRes.rowsAffected || updateRes.rowsAffected[0] !== 1) {
      await tx.rollback();
      tx = null;
      return res.status(409).json({ success: false, message: 'Leave request status was updated concurrently by another user' });
    }

    await tx.commit();
    tx = null;

    if (targetStatus === 'Approved') {
      await scanAttendanceLeaveConflicts(pool, { userId: leave.UserId, leaveId });
    }

    const updatedRow = await getLeaveRowById(pool, leaveId);
    return res.json({
      success: true,
      message: `Leave request ${targetStatus.toLowerCase()} successfully`,
      item: updatedRow ? mapLeaveRow(updatedRow) : null,
    });
  } catch (err) {
    if (tx) {
      try { await tx.rollback(); } catch (_) { }
    }
    console.error('[leaveController.processStatusChange] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update leave request status', error: err.message });
  }
}

async function updateLeaveStatus(req, res) {
  return processStatusChange(req, res, null);
}

async function cancelLeave(req, res) {
  return processStatusChange(req, res, 'Cancelled');
}

/**
 * GET /api/leaves/dashboard
 * Dashboard widgets: upcoming holidays, employees currently on leave today, open attendance conflicts.
 */
async function getLeaveDashboard(req, res) {
  try {
    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const schema = await hasLeaveFeatureSchema(pool);
    const weeklyOff = await getWeeklyOffConfig(pool);
    const todayYmd = getTodayYmdIst();
    const nextWeeklyOff = findNextWeeklyOffOccurrence(todayYmd, weeklyOff);
    const hasStudioScope = ctx.isStudioAdmin || ctx.canManageHolidays;

    const upcomingHolidays = [];
    let todayHoliday = null;
    if (schema.hasHolidayTable) {
      const holTypeCol = schema.hasHolidayType ? "ISNULL(HolidayType, 'Studio Holiday') AS HolidayType," : "'Studio Holiday' AS HolidayType,";
      const holRes = await pool.request()
        .input('Today', sql.Date, todayYmd)
        .query(`
          SELECT TOP 15
            HolidayId, HolidayName, ${holTypeCol} Description,
            CONVERT(varchar(10), StartDate, 23) AS StartDateIso,
            CONVERT(varchar(10), EndDate, 23) AS EndDateIso,
            DayPortion, HolidayDays, Status
          FROM StudioHoliday
          WHERE IsDeleted = 0 AND Status = 'Published' AND EndDate >= @Today
          ORDER BY StartDate ASC
        `);
      for (const h of holRes.recordset || []) {
        const mapped = {
          id: String(h.HolidayId),
          name: h.HolidayName,
          holidayType: h.HolidayType || 'Studio Holiday',
          description: h.Description || null,
          startDate: h.StartDateIso,
          endDate: h.EndDateIso,
          dayPortion: h.DayPortion,
          dayPortionLabel: formatDayPortionLabel(h.DayPortion),
          holidayDays: Number(h.HolidayDays),
          status: h.Status,
        };
        upcomingHolidays.push(mapped);
        if (mapped.startDate <= todayYmd && mapped.endDate >= todayYmd) {
          todayHoliday = mapped;
        }
      }
    }

    // Employees currently on leave today (role-scoped!)
    const portionSql = schema.hasDayPortion ? 'l.DayPortion' : "'FULL_DAY' AS DayPortion";
    const onLeaveReq = pool.request()
      .input('Today', sql.Date, todayYmd)
      .input('RequesterUserId', sql.BigInt, ctx.userId)
      .input('RequesterDeptId', sql.BigInt, ctx.departmentId);

    let scopeCond = '1=1';
    if (!ctx.canApprove) scopeCond = 'l.UserId = @RequesterUserId';
    else if (!hasStudioScope) scopeCond = '(l.UserId = @RequesterUserId OR l.SupervisorId = @RequesterUserId OR (@RequesterDeptId IS NOT NULL AND u.HomeDepartmentId = @RequesterDeptId))';

    const onLeaveRes = await onLeaveReq.query(`
      SELECT
        l.LeaveId, l.UserId, u.FullName, u.EmployeeCode,
        ISNULL(d.DepartmentName, 'General') AS DepartmentName,
        l.LeaveType, ${portionSql},
        CONVERT(varchar(10), l.FromDate, 23) AS StartDateIso,
        CONVERT(varchar(10), l.ToDate, 23) AS EndDateIso,
        l.TotalDays
      FROM LeaveRequest l
      JOIN UserMaster u ON l.UserId = u.UserId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      WHERE l.IsDeleted = 0
        AND l.Status = 'Approved'
        AND l.FromDate <= @Today
        AND l.ToDate >= @Today
        AND ${scopeCond}
      ORDER BY u.FullName ASC
    `);

    const onLeaveToday = (onLeaveRes.recordset || []).map((r) => ({
      leaveId: String(r.LeaveId),
      userId: String(r.UserId),
      fullName: r.FullName,
      employeeCode: r.EmployeeCode,
      departmentName: r.DepartmentName,
      leaveType: r.LeaveType,
      dayPortion: normalizeDayPortion(r.DayPortion) || 'FULL_DAY',
      dayPortionLabel: formatDayPortionLabel(r.DayPortion),
      startDate: r.StartDateIso,
      endDate: r.EndDateIso,
      totalDays: Number(r.TotalDays),
    }));

    let openConflictsCount = 0;
    if (schema.hasConflictTable && (ctx.canApprove || ctx.canResolveConflicts)) {
      if (ctx.canResolveConflicts || hasStudioScope) {
        await scanAttendanceLeaveConflicts(pool);
      } else if (ctx.departmentId) {
        await scanAttendanceLeaveConflicts(pool, { departmentId: ctx.departmentId });
      }
      const cReq = pool.request()
        .input('RequesterDeptId', sql.BigInt, ctx.departmentId);
      const cWhere = hasStudioScope
        ? "ConflictStatus = 'OPEN'"
        : "ConflictStatus = 'OPEN' AND u.HomeDepartmentId = @RequesterDeptId";
      const cRes = await cReq.query(`
        SELECT COUNT(*) AS cnt
        FROM AttendanceLeaveConflict alc
        JOIN UserMaster u ON alc.UserId = u.UserId
        WHERE ${cWhere}
      `);
      openConflictsCount = Number(cRes.recordset?.[0]?.cnt || 0);
    }

    return res.json({
      success: true,
      todayDate: todayYmd,
      todayHoliday,
      upcomingHolidays,
      nextWeeklyOff,
      weeklyOffDays: weeklyOff.weeklyOffDays,
      weeklyOffPolicy: weeklyOff.policyRows,
      holidayTypes: VALID_HOLIDAY_TYPES,
      onLeaveToday,
      openConflictsCount,
    });
  } catch (err) {
    console.error('[leaveController.getLeaveDashboard] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load leave dashboard summary' });
  }
}

/**
 * GET /api/leaves/calendar?month=12&year=2026
 */
async function getLeaveCalendar(req, res) {
  try {
    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const today = getTodayYmdIst();
    const [defY, defM] = today.split('-').map(Number);
    const fullYear = String(req.query?.fullYear || '').toLowerCase() === 'true' || req.query?.fullYear === '1';
    const month = Math.min(12, Math.max(1, parseInt(String(req.query?.month || defM), 10) || defM));
    const year = Math.min(2100, Math.max(2020, parseInt(String(req.query?.year || defY), 10) || defY));
    const mm = String(month).padStart(2, '0');
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const startYmd = fullYear ? `${year}-01-01` : `${year}-${mm}-01`;
    const endYmd = fullYear ? `${year}-12-31` : `${year}-${mm}-${String(lastDay).padStart(2, '0')}`;

    const reqWithWindow = {
      query: {
        ...req.query,
        fromDate: startYmd,
        toDate: endYmd,
      },
    };
    const parsed = buildLeaveFilterContext(ctx, reqWithWindow);
    if (parsed.errorStatus) {
      return res.status(parsed.errorStatus).json({ success: false, message: parsed.errorMessage });
    }

    const schema = await hasLeaveFeatureSchema(pool);
    const weeklyOff = await getWeeklyOffConfig(pool);
    const calReq = pool.request();
    const clause = await applyLeaveWhereClause(pool, ctx, parsed, calReq);
    if (clause.errorStatus) {
      return res.status(clause.errorStatus).json({ success: false, message: clause.errorMessage });
    }
    if (parsed.statusFilter && parsed.statusFilter.toUpperCase() !== 'ALL') {
      calReq.input('StatusFilter', sql.NVarChar(20), parsed.statusFilter);
      clause.conditions.push('l.Status = @StatusFilter');
    }

    const lvRes = await calReq.query(`
      ${buildLeaveSelectBase(schema)}
      WHERE ${clause.conditions.join(' AND ')}
      ORDER BY l.FromDate ASC, u.FullName ASC
    `);
    const leaves = (lvRes.recordset || []).map((r) => mapLeaveRow(r));

    let holidays = [];
    if (schema.hasHolidayTable) {
      const holTypeCol = schema.hasHolidayType ? "ISNULL(h.HolidayType, 'Studio Holiday') AS HolidayType," : "'Studio Holiday' AS HolidayType,";
      const hCond = ctx.canManageHolidays
        ? "h.IsDeleted = 0 AND h.StartDate <= @EndDate AND h.EndDate >= @StartDate"
        : "h.IsDeleted = 0 AND h.Status = 'Published' AND h.StartDate <= @EndDate AND h.EndDate >= @StartDate";
      const hRes = await pool.request()
        .input('StartDate', sql.Date, startYmd)
        .input('EndDate', sql.Date, endYmd)
        .query(`
          SELECT
            h.HolidayId, h.HolidayName, ${holTypeCol} h.Description,
            CONVERT(varchar(10), h.StartDate, 23) AS StartDateIso,
            CONVERT(varchar(10), h.EndDate, 23) AS EndDateIso,
            h.DayPortion, h.HolidayDays, h.Status
          FROM StudioHoliday h
          WHERE ${hCond}
          ORDER BY h.StartDate ASC
        `);
      holidays = (hRes.recordset || []).map((h) => ({
        id: String(h.HolidayId),
        name: h.HolidayName,
        holidayType: h.HolidayType || 'Studio Holiday',
        description: h.Description || null,
        startDate: h.StartDateIso,
        endDate: h.EndDateIso,
        dayPortion: h.DayPortion,
        dayPortionLabel: formatDayPortionLabel(h.DayPortion),
        holidayDays: Number(h.HolidayDays),
        status: h.Status,
      }));
    }

    return res.json({
      success: true,
      month,
      year,
      fullYear,
      startDate: startYmd,
      endDate: endYmd,
      weeklyOffDays: weeklyOff.weeklyOffDays,
      weeklyOffPolicy: weeklyOff.policyRows,
      leaves,
      holidays,
    });
  } catch (err) {
    console.error('[leaveController.getLeaveCalendar] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load leave calendar' });
  }
}

/**
 * GET /api/leaves/holidays
 */
async function getStudioHolidays(req, res) {
  try {
    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const schema = await hasLeaveFeatureSchema(pool);
    const weeklyOff = await getWeeklyOffConfig(pool);
    if (!schema.hasHolidayTable) {
      return res.json({
        success: true,
        items: [],
        activeEmployeeCount: 0,
        canManageHolidays: ctx.canManageHolidays,
        weeklyOffDays: weeklyOff.weeklyOffDays,
        weeklyOffPolicy: weeklyOff.policyRows,
        holidayTypes: VALID_HOLIDAY_TYPES,
      });
    }

    const todayYmd = getTodayYmdIst();
    const nextWeeklyOff = findNextWeeklyOffOccurrence(todayYmd, weeklyOff);
    const includeAll = ctx.canManageHolidays && String(req.query?.includeAll || 'true').toLowerCase() !== 'false';
    const statusFilter = String(req.query?.status || '').trim();
    const yearFilterRaw = parseInt(String(req.query?.year || ''), 10);
    const hasYearFilter = Number.isFinite(yearFilterRaw) && yearFilterRaw >= 2020 && yearFilterRaw <= 2100;

    const hReq = pool.request();
    const where = ['h.IsDeleted = 0'];
    if (!includeAll) {
      where.push("h.Status = 'Published'");
    } else if (statusFilter && statusFilter.toUpperCase() !== 'ALL') {
      hReq.input('Status', sql.VarChar(20), statusFilter);
      where.push('h.Status = @Status');
    }
    if (hasYearFilter) {
      hReq.input('YearStart', sql.Date, `${yearFilterRaw}-01-01`);
      hReq.input('YearEnd', sql.Date, `${yearFilterRaw}-12-31`);
      where.push('h.StartDate <= @YearEnd AND h.EndDate >= @YearStart');
    }

    const activeEmpRes = await pool.request().query(`SELECT COUNT(*) AS cnt FROM UserMaster WHERE IsActive = 1`);
    const activeEmployeeCount = Number(activeEmpRes.recordset?.[0]?.cnt || 0);
    const holTypeCol = schema.hasHolidayType ? "ISNULL(h.HolidayType, 'Studio Holiday') AS HolidayType," : "'Studio Holiday' AS HolidayType,";

    const resRows = await hReq.query(`
      SELECT
        h.HolidayId, h.HolidayName, ${holTypeCol} h.Description,
        CONVERT(varchar(10), h.StartDate, 23) AS StartDateIso,
        CONVERT(varchar(10), h.EndDate, 23) AS EndDateIso,
        h.DayPortion, h.HolidayDays, h.Status,
        h.PublishedBy, pb.FullName AS PublishedByName, h.PublishedDate,
        h.CancelledBy, cb.FullName AS CancelledByName, h.CancelledDate, h.CancelRemarks,
        h.CreatedBy, cr.FullName AS CreatedByName, h.CreatedDate,
        h.ModifiedBy, mb.FullName AS ModifiedByName, h.ModifiedDate
      FROM StudioHoliday h
      LEFT JOIN UserMaster cr ON h.CreatedBy = cr.UserId
      LEFT JOIN UserMaster pb ON h.PublishedBy = pb.UserId
      LEFT JOIN UserMaster cb ON h.CancelledBy = cb.UserId
      LEFT JOIN UserMaster mb ON h.ModifiedBy = mb.UserId
      WHERE ${where.join(' AND ')}
      ORDER BY h.StartDate ASC, h.HolidayId DESC
    `);

    const items = (resRows.recordset || []).map((h) => ({
      id: String(h.HolidayId),
      name: h.HolidayName,
      holidayType: h.HolidayType || 'Studio Holiday',
      description: h.Description || null,
      startDate: h.StartDateIso,
      endDate: h.EndDateIso,
      dayPortion: h.DayPortion,
      dayPortionLabel: formatDayPortionLabel(h.DayPortion),
      holidayDays: Number(h.HolidayDays),
      impactedEmployees: h.Status === 'Published' ? activeEmployeeCount : 0,
      capacityImpactPersonDays: h.Status === 'Published' ? Number((Number(h.HolidayDays) * activeEmployeeCount).toFixed(2)) : 0,
      status: h.Status,
      isUpcoming: h.EndDateIso >= todayYmd,
      publishedByName: h.PublishedByName || null,
      publishedDate: h.PublishedDate || null,
      cancelledByName: h.CancelledByName || null,
      cancelledDate: h.CancelledDate || null,
      cancelRemarks: h.CancelRemarks || null,
      createdByName: h.CreatedByName || null,
      createdDate: h.CreatedDate || null,
    }));

    return res.json({
      success: true,
      todayDate: todayYmd,
      activeEmployeeCount,
      canManageHolidays: ctx.canManageHolidays,
      nextWeeklyOff,
      weeklyOffDays: weeklyOff.weeklyOffDays,
      weeklyOffPolicy: weeklyOff.policyRows,
      holidayTypes: VALID_HOLIDAY_TYPES,
      items,
    });
  } catch (err) {
    console.error('[leaveController.getStudioHolidays] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load studio holidays' });
  }
}

async function logHolidayAudit(executor, { holidayId, actionType, actorUserId, remarks, oldValues, newValues }) {
  await new sql.Request(executor)
    .input('HolidayId', sql.BigInt, holidayId)
    .input('ActionType', sql.VarChar(30), actionType)
    .input('ActorUserId', sql.BigInt, actorUserId)
    .input('Remarks', sql.NVarChar(1000), remarks || null)
    .input('OldJson', sql.NVarChar(sql.MAX), oldValues ? JSON.stringify(oldValues) : null)
    .input('NewJson', sql.NVarChar(sql.MAX), newValues ? JSON.stringify(newValues) : null)
    .query(`
      INSERT INTO HolidayAuditLog (HolidayId, ActionType, ActorUserId, Remarks, OldValuesJson, NewValuesJson, CreatedDate)
      VALUES (@HolidayId, @ActionType, @ActorUserId, @Remarks, @OldJson, @NewJson, GETDATE())
    `);
}

/**
 * POST /api/leaves/holidays
 */
async function createStudioHoliday(req, res) {
  let tx = null;
  try {
    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) return res.status(401).json({ success: false, message: 'Unauthorized' });
    if (!ctx.canManageHolidays) {
      return res.status(403).json({ success: false, message: 'Forbidden: HR / authorized Admin permission required to manage Studio Holidays' });
    }

    const name = String(req.body?.name || req.body?.holidayName || '').trim();
    const holidayType = String(req.body?.holidayType || 'Studio Holiday').trim().slice(0, 50) || 'Studio Holiday';
    const description = String(req.body?.description || '').trim();
    const parsedFrom = parseIsoDateOnly(req.body?.startDate);
    const parsedTo = parseIsoDateOnly(req.body?.endDate || req.body?.startDate);
    const dayPortion = normalizeDayPortion(req.body?.dayPortion);
    const publish = req.body?.publish !== false && String(req.body?.status || 'Published').trim() !== 'Draft';
    const status = publish ? 'Published' : 'Draft';

    if (!name || name.length > 150) {
      return res.status(400).json({ success: false, message: 'Holiday name is required (max 150 chars)' });
    }
    if (!dayPortion) {
      return res.status(400).json({ success: false, message: 'Valid day portion required (Full Day, 1st Half, 2nd Half)' });
    }
    if (!parsedFrom || !parsedTo) {
      return res.status(400).json({ success: false, message: 'Valid startDate and endDate (YYYY-MM-DD) required' });
    }
    if (parsedTo.utcDate.getTime() < parsedFrom.utcDate.getTime()) {
      return res.status(400).json({ success: false, message: 'End date cannot precede start date' });
    }
    if ((dayPortion === 'FIRST_HALF' || dayPortion === 'SECOND_HALF') && parsedFrom.iso !== parsedTo.iso) {
      return res.status(400).json({ success: false, message: 'Half-day Studio Holiday applies to a single date only' });
    }

    const schema = await hasLeaveFeatureSchema(pool);
    const weeklyOff = await getWeeklyOffConfig(pool);
    const holidayDays = calculateHolidayDuration(parsedFrom.iso, parsedTo.iso, dayPortion, weeklyOff.weeklyOffSet);
    if (holidayDays <= 0) {
      return res.status(400).json({ success: false, message: 'Selected holiday dates fall exclusively on configured weekly off days' });
    }

    tx = new sql.Transaction(pool);
    await tx.begin();

    await new sql.Request(tx).query(`
      DECLARE @hl INT;
      EXEC @hl = sp_getapplock @Resource = N'STUDIO_HOLIDAY_MASTER', @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 5000;
    `);

    const dupRes = await new sql.Request(tx)
      .input('StartDate', sql.Date, parsedFrom.iso)
      .input('EndDate', sql.Date, parsedTo.iso)
      .query(`
        SELECT HolidayId, HolidayName, DayPortion, Status,
               CONVERT(varchar(10), StartDate, 23) AS StartDateIso,
               CONVERT(varchar(10), EndDate, 23) AS EndDateIso
        FROM StudioHoliday WITH (UPDLOCK, HOLDLOCK)
        WHERE IsDeleted = 0
          AND Status IN ('Published', 'Draft')
          AND StartDate <= @EndDate
          AND EndDate >= @StartDate
      `);
    const dupConflict = (dupRes.recordset || []).find((h) => portionsOverlap(h.DayPortion, dayPortion));
    if (dupConflict) {
      await tx.rollback();
      tx = null;
      return res.status(409).json({
        success: false,
        message: `Duplicate/overlapping holiday exists: "${dupConflict.HolidayName}" (${dupConflict.StartDateIso}${dupConflict.EndDateIso !== dupConflict.StartDateIso ? ` to ${dupConflict.EndDateIso}` : ''}, ${formatDayPortionLabel(dupConflict.DayPortion)}, ${dupConflict.Status}). Edit or cancel it instead.`,
      });
    }

    const insReq = new sql.Request(tx)
      .input('Name', sql.NVarChar(150), name)
      .input('Desc', sql.NVarChar(1000), description || null)
      .input('StartDate', sql.Date, parsedFrom.iso)
      .input('EndDate', sql.Date, parsedTo.iso)
      .input('DayPortion', sql.VarChar(20), dayPortion)
      .input('HolidayDays', sql.Decimal(6, 2), holidayDays)
      .input('Status', sql.VarChar(20), status)
      .input('ActorUserId', sql.BigInt, ctx.userId);
    if (schema.hasHolidayType) insReq.input('HolidayType', sql.NVarChar(50), holidayType);

    const insRes = await insReq.query(`
      INSERT INTO StudioHoliday (
        HolidayName, ${schema.hasHolidayType ? 'HolidayType,' : ''} Description, StartDate, EndDate, DayPortion, HolidayDays, Status,
        PublishedBy, PublishedDate, CreatedBy, CreatedDate, IsDeleted
      )
      OUTPUT INSERTED.HolidayId
      VALUES (
        @Name, ${schema.hasHolidayType ? '@HolidayType,' : ''} @Desc, @StartDate, @EndDate, @DayPortion, @HolidayDays, @Status,
        CASE WHEN @Status = 'Published' THEN @ActorUserId ELSE NULL END,
        CASE WHEN @Status = 'Published' THEN GETDATE() ELSE NULL END,
        @ActorUserId, GETDATE(), 0
      )
    `);

    const holidayId = String(insRes.recordset[0].HolidayId);
    await logHolidayAudit(tx, {
      holidayId,
      actionType: publish ? 'PUBLISH' : 'CREATE',
      actorUserId: ctx.userId,
      remarks: `Studio holiday ${status.toLowerCase()}`,
      oldValues: null,
      newValues: { name, holidayType, description, startDate: parsedFrom.iso, endDate: parsedTo.iso, dayPortion, holidayDays, status },
    });

    await tx.commit();
    tx = null;

    return res.status(201).json({
      success: true,
      message: `Studio holiday "${name}" created (${status})`,
      holidayId,
      holidayDays,
    });
  } catch (err) {
    if (tx) try { await tx.rollback(); } catch (_) { }
    console.error('[leaveController.createStudioHoliday] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to create studio holiday', error: err.message });
  }
}

/**
 * PUT /api/leaves/holidays/:holidayId
 */
async function updateStudioHoliday(req, res) {
  let tx = null;
  try {
    const holidayId = parsePositiveBigInt(req.params?.holidayId);
    if (!holidayId) return res.status(400).json({ success: false, message: 'Invalid holiday ID' });

    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) return res.status(401).json({ success: false, message: 'Unauthorized' });
    if (!ctx.canManageHolidays) {
      return res.status(403).json({ success: false, message: 'Forbidden: HR / authorized Admin permission required' });
    }

    const schema = await hasLeaveFeatureSchema(pool);
    const weeklyOff = await getWeeklyOffConfig(pool);

    tx = new sql.Transaction(pool);
    await tx.begin();

    await new sql.Request(tx).query(`
      DECLARE @hl INT;
      EXEC @hl = sp_getapplock @Resource = N'STUDIO_HOLIDAY_MASTER', @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 5000;
    `);

    const curRes = await new sql.Request(tx)
      .input('HolidayId', sql.BigInt, holidayId)
      .query(`
        SELECT TOP 1
          HolidayId, HolidayName, ${schema.hasHolidayType ? "ISNULL(HolidayType, 'Studio Holiday') AS HolidayType," : "'Studio Holiday' AS HolidayType,"}
          Description,
          CONVERT(varchar(10), StartDate, 23) AS StartDateIso,
          CONVERT(varchar(10), EndDate, 23) AS EndDateIso,
          DayPortion, HolidayDays, Status
        FROM StudioHoliday WITH (UPDLOCK, HOLDLOCK)
        WHERE HolidayId = @HolidayId AND IsDeleted = 0
      `);
    const cur = curRes.recordset[0];
    if (!cur) {
      await tx.rollback();
      return res.status(404).json({ success: false, message: 'Studio holiday not found' });
    }
    if (cur.Status === 'Cancelled') {
      await tx.rollback();
      return res.status(409).json({ success: false, message: 'Cancelled holiday cannot be edited; create a new holiday instead' });
    }

    const name = String(req.body?.name ?? req.body?.holidayName ?? cur.HolidayName).trim();
    const holidayType = String(req.body?.holidayType ?? cur.HolidayType ?? 'Studio Holiday').trim().slice(0, 50) || 'Studio Holiday';
    const description = String(req.body?.description ?? cur.Description ?? '').trim();
    const parsedFrom = parseIsoDateOnly(req.body?.startDate || cur.StartDateIso);
    const parsedTo = parseIsoDateOnly(req.body?.endDate || req.body?.startDate || cur.EndDateIso);
    const dayPortion = normalizeDayPortion(req.body?.dayPortion || cur.DayPortion);
    const status = req.body?.status === 'Draft' ? 'Draft' : (req.body?.status === 'Published' ? 'Published' : cur.Status);
    const remarks = String(req.body?.remarks || '').trim();

    if (!name || !dayPortion || !parsedFrom || !parsedTo || parsedTo.utcDate < parsedFrom.utcDate) {
      await tx.rollback();
      return res.status(400).json({ success: false, message: 'Invalid holiday details or date range' });
    }
    if ((dayPortion === 'FIRST_HALF' || dayPortion === 'SECOND_HALF') && parsedFrom.iso !== parsedTo.iso) {
      await tx.rollback();
      return res.status(400).json({ success: false, message: 'Half-day Studio Holiday applies to a single date only' });
    }

    const dupRes = await new sql.Request(tx)
      .input('SelfId', sql.BigInt, holidayId)
      .input('StartDate', sql.Date, parsedFrom.iso)
      .input('EndDate', sql.Date, parsedTo.iso)
      .query(`
        SELECT HolidayId, HolidayName, DayPortion, Status,
               CONVERT(varchar(10), StartDate, 23) AS StartDateIso,
               CONVERT(varchar(10), EndDate, 23) AS EndDateIso
        FROM StudioHoliday WITH (UPDLOCK, HOLDLOCK)
        WHERE IsDeleted = 0
          AND HolidayId <> @SelfId
          AND Status IN ('Published', 'Draft')
          AND StartDate <= @EndDate
          AND EndDate >= @StartDate
      `);
    const dupConflict = (dupRes.recordset || []).find((h) => portionsOverlap(h.DayPortion, dayPortion));
    if (dupConflict) {
      await tx.rollback();
      return res.status(409).json({
        success: false,
        message: `Overlaps with existing holiday "${dupConflict.HolidayName}" (${dupConflict.StartDateIso}, ${formatDayPortionLabel(dupConflict.DayPortion)}).`,
      });
    }

    const holidayDays = calculateHolidayDuration(parsedFrom.iso, parsedTo.iso, dayPortion, weeklyOff.weeklyOffSet);
    if (holidayDays <= 0) {
      await tx.rollback();
      return res.status(400).json({ success: false, message: 'Selected holiday dates contain zero configured studio working days' });
    }

    const updReq = new sql.Request(tx)
      .input('HolidayId', sql.BigInt, holidayId)
      .input('Name', sql.NVarChar(150), name)
      .input('Desc', sql.NVarChar(1000), description || null)
      .input('StartDate', sql.Date, parsedFrom.iso)
      .input('EndDate', sql.Date, parsedTo.iso)
      .input('DayPortion', sql.VarChar(20), dayPortion)
      .input('HolidayDays', sql.Decimal(6, 2), holidayDays)
      .input('Status', sql.VarChar(20), status)
      .input('ActorUserId', sql.BigInt, ctx.userId);
    if (schema.hasHolidayType) updReq.input('HolidayType', sql.NVarChar(50), holidayType);

    await updReq.query(`
      UPDATE StudioHoliday
      SET HolidayName = @Name,
          ${schema.hasHolidayType ? 'HolidayType = @HolidayType,' : ''}
          Description = @Desc,
          StartDate = @StartDate,
          EndDate = @EndDate,
          DayPortion = @DayPortion,
          HolidayDays = @HolidayDays,
          Status = @Status,
          PublishedBy = CASE WHEN @Status = 'Published' AND PublishedBy IS NULL THEN @ActorUserId ELSE PublishedBy END,
          PublishedDate = CASE WHEN @Status = 'Published' AND PublishedDate IS NULL THEN GETDATE() ELSE PublishedDate END,
          ModifiedBy = @ActorUserId,
          ModifiedDate = GETDATE()
      WHERE HolidayId = @HolidayId
    `);

    await logHolidayAudit(tx, {
      holidayId,
      actionType: status === 'Published' && cur.Status === 'Draft' ? 'PUBLISH' : 'UPDATE',
      actorUserId: ctx.userId,
      remarks: remarks || 'Holiday updated',
      oldValues: cur,
      newValues: { name, holidayType, description, startDate: parsedFrom.iso, endDate: parsedTo.iso, dayPortion, holidayDays, status },
    });

    await tx.commit();
    tx = null;

    return res.json({ success: true, message: 'Studio holiday updated successfully' });
  } catch (err) {
    if (tx) try { await tx.rollback(); } catch (_) { }
    console.error('[leaveController.updateStudioHoliday] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update studio holiday', error: err.message });
  }
}

/**
 * POST /api/leaves/holidays/:holidayId/cancel
 */
async function cancelStudioHoliday(req, res) {
  let tx = null;
  try {
    const holidayId = parsePositiveBigInt(req.params?.holidayId);
    if (!holidayId) return res.status(400).json({ success: false, message: 'Invalid holiday ID' });

    const remarks = String(req.body?.remarks || req.body?.reason || '').trim();
    if (!remarks) {
      return res.status(400).json({ success: false, message: 'Cancellation remarks are mandatory for holiday audit history' });
    }

    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) return res.status(401).json({ success: false, message: 'Unauthorized' });
    if (!ctx.canManageHolidays) {
      return res.status(403).json({ success: false, message: 'Forbidden: HR / authorized Admin permission required' });
    }

    tx = new sql.Transaction(pool);
    await tx.begin();

    const curRes = await new sql.Request(tx)
      .input('HolidayId', sql.BigInt, holidayId)
      .query(`SELECT TOP 1 HolidayId, HolidayName, Status FROM StudioHoliday WITH (UPDLOCK, HOLDLOCK) WHERE HolidayId = @HolidayId AND IsDeleted = 0`);
    const cur = curRes.recordset[0];
    if (!cur) {
      await tx.rollback();
      return res.status(404).json({ success: false, message: 'Studio holiday not found' });
    }
    if (cur.Status === 'Cancelled') {
      await tx.rollback();
      return res.status(409).json({ success: false, message: 'Holiday is already cancelled' });
    }

    await new sql.Request(tx)
      .input('HolidayId', sql.BigInt, holidayId)
      .input('ActorUserId', sql.BigInt, ctx.userId)
      .input('Remarks', sql.NVarChar(1000), remarks)
      .query(`
        UPDATE StudioHoliday
        SET Status = 'Cancelled',
            CancelledBy = @ActorUserId,
            CancelledDate = GETDATE(),
            CancelRemarks = @Remarks,
            ModifiedBy = @ActorUserId,
            ModifiedDate = GETDATE()
        WHERE HolidayId = @HolidayId
      `);

    await logHolidayAudit(tx, {
      holidayId,
      actionType: 'CANCEL',
      actorUserId: ctx.userId,
      remarks,
      oldValues: { status: cur.Status },
      newValues: { status: 'Cancelled', cancelRemarks: remarks },
    });

    await tx.commit();
    tx = null;

    return res.json({ success: true, message: `Studio holiday "${cur.HolidayName}" cancelled` });
  } catch (err) {
    if (tx) try { await tx.rollback(); } catch (_) { }
    console.error('[leaveController.cancelStudioHoliday] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to cancel studio holiday', error: err.message });
  }
}

/**
 * GET /api/leaves/holidays/:holidayId/audit
 */
async function getHolidayAudit(req, res) {
  try {
    const holidayId = parsePositiveBigInt(req.params?.holidayId);
    if (!holidayId) return res.status(400).json({ success: false, message: 'Invalid holiday ID' });

    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) return res.status(401).json({ success: false, message: 'Unauthorized' });
    if (!ctx.canManageHolidays) return res.status(403).json({ success: false, message: 'Forbidden' });

    const resRows = await pool.request()
      .input('HolidayId', sql.BigInt, holidayId)
      .query(`
        SELECT a.AuditId, a.ActionType, a.Remarks, a.OldValuesJson, a.NewValuesJson, a.CreatedDate,
               u.FullName AS ActorName
        FROM HolidayAuditLog a
        LEFT JOIN UserMaster u ON a.ActorUserId = u.UserId
        WHERE a.HolidayId = @HolidayId
        ORDER BY a.CreatedDate DESC, a.AuditId DESC
      `);

    return res.json({ success: true, items: resRows.recordset || [] });
  } catch (err) {
    console.error('[leaveController.getHolidayAudit] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load holiday audit log' });
  }
}

/**
 * GET /api/leaves/conflicts
 */
async function getAttendanceConflicts(req, res) {
  try {
    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) return res.status(401).json({ success: false, message: 'Unauthorized' });

    if (!ctx.canApprove && !ctx.canResolveConflicts) {
      return res.status(403).json({ success: false, message: 'Forbidden: Only authorized HR/Admin/Leads may review attendance-leave conflicts' });
    }

    const schema = await hasLeaveFeatureSchema(pool);
    if (!schema.hasConflictTable) {
      return res.json({ success: true, items: [] });
    }

    const hasStudioScope = ctx.isStudioAdmin || ctx.canResolveConflicts;
    if (hasStudioScope) {
      await scanAttendanceLeaveConflicts(pool);
    } else if (ctx.departmentId) {
      await scanAttendanceLeaveConflicts(pool, { departmentId: ctx.departmentId });
    }

    const statusFilter = String(req.query?.status || '').trim().toUpperCase();
    const cReq = pool.request()
      .input('RequesterDeptId', sql.BigInt, ctx.departmentId);
    const where = ['1=1'];
    if (!hasStudioScope) {
      where.push('u.HomeDepartmentId = @RequesterDeptId');
    }
    if (statusFilter && ['OPEN', 'RESOLVED', 'DISMISSED'].includes(statusFilter)) {
      cReq.input('Status', sql.VarChar(20), statusFilter);
      where.push('alc.ConflictStatus = @Status');
    }

    const cRes = await cReq.query(`
      SELECT
        alc.ConflictId,
        alc.UserId,
        u.FullName AS EmployeeName,
        u.EmployeeCode,
        ISNULL(d.DepartmentName, 'General') AS DepartmentName,
        alc.LeaveId,
        l.LeaveType,
        CONVERT(varchar(10), l.FromDate, 23) AS LeaveFromIso,
        CONVERT(varchar(10), l.ToDate, 23) AS LeaveToIso,
        CONVERT(varchar(10), alc.ConflictDate, 23) AS ConflictDateIso,
        alc.LeavePortion,
        alc.ActivitySource,
        alc.ActivityReferenceId,
        alc.LoggedHours,
        alc.ConflictStatus,
        alc.DetectedDate,
        alc.ResolvedBy,
        ru.FullName AS ResolvedByName,
        alc.ResolvedDate,
        alc.ResolutionRemarks
      FROM AttendanceLeaveConflict alc
      JOIN UserMaster u ON alc.UserId = u.UserId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      JOIN LeaveRequest l ON alc.LeaveId = l.LeaveId
      LEFT JOIN UserMaster ru ON alc.ResolvedBy = ru.UserId
      WHERE ${where.join(' AND ')}
      ORDER BY CASE WHEN alc.ConflictStatus = 'OPEN' THEN 0 ELSE 1 END, alc.ConflictDate DESC, alc.ConflictId DESC
    `);

    const items = (cRes.recordset || []).map((c) => ({
      id: String(c.ConflictId),
      userId: String(c.UserId),
      employeeName: c.EmployeeName,
      employeeCode: c.EmployeeCode,
      departmentName: c.DepartmentName,
      leaveId: String(c.LeaveId),
      leaveType: c.LeaveType,
      leaveRange: `${c.LeaveFromIso} → ${c.LeaveToIso}`,
      conflictDate: c.ConflictDateIso,
      leavePortion: c.LeavePortion,
      leavePortionLabel: formatDayPortionLabel(c.LeavePortion),
      activitySource: c.ActivitySource,
      activityReferenceId: c.ActivityReferenceId ? String(c.ActivityReferenceId) : null,
      loggedHours: Number(c.LoggedHours || 0),
      status: c.ConflictStatus,
      detectedDate: c.DetectedDate,
      resolvedByName: c.ResolvedByName || null,
      resolvedDate: c.ResolvedDate || null,
      resolutionRemarks: c.ResolutionRemarks || null,
    }));

    return res.json({ success: true, items, canResolveConflicts: ctx.canResolveConflicts });
  } catch (err) {
    console.error('[leaveController.getAttendanceConflicts] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load attendance-leave conflicts' });
  }
}

/**
 * PUT /api/leaves/conflicts/:conflictId/resolve
 */
async function resolveAttendanceConflict(req, res) {
  try {
    const conflictId = parsePositiveBigInt(req.params?.conflictId);
    if (!conflictId) return res.status(400).json({ success: false, message: 'Invalid conflict ID' });

    const resolutionStatus = String(req.body?.status || 'RESOLVED').trim().toUpperCase();
    const remarks = String(req.body?.remarks || req.body?.resolutionRemarks || '').trim();

    if (!['RESOLVED', 'DISMISSED'].includes(resolutionStatus)) {
      return res.status(400).json({ success: false, message: 'Resolution status must be RESOLVED or DISMISSED' });
    }
    if (!remarks) {
      return res.status(400).json({ success: false, message: 'Resolution remarks are mandatory' });
    }

    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) return res.status(401).json({ success: false, message: 'Unauthorized' });
    if (!ctx.canResolveConflicts) {
      return res.status(403).json({ success: false, message: 'Forbidden: Only authorized HR/Admin may resolve attendance-leave conflicts' });
    }

    const upd = await pool.request()
      .input('ConflictId', sql.BigInt, conflictId)
      .input('Status', sql.VarChar(20), resolutionStatus)
      .input('ActorUserId', sql.BigInt, ctx.userId)
      .input('Remarks', sql.NVarChar(1000), remarks)
      .query(`
        UPDATE AttendanceLeaveConflict
        SET ConflictStatus = @Status,
            ResolvedBy = @ActorUserId,
            ResolvedDate = GETDATE(),
            ResolutionRemarks = @Remarks
        OUTPUT INSERTED.ConflictId, INSERTED.ConflictStatus, INSERTED.ResolvedDate, INSERTED.ResolutionRemarks
        WHERE ConflictId = @ConflictId
      `);

    if (!upd.recordset || upd.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'Conflict record not found' });
    }

    return res.json({
      success: true,
      message: `Attendance-leave conflict marked as ${resolutionStatus}`,
      item: upd.recordset[0],
    });
  } catch (err) {
    console.error('[leaveController.resolveAttendanceConflict] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to resolve conflict', error: err.message });
  }
}

/**
 * GET /api/leaves/export?format=csv|xlsx
 * Role-scoped leave & holiday export matching active filters.
 */
async function exportLeaves(req, res) {
  try {
    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const format = String(req.query?.format || 'csv').trim().toLowerCase();
    if (!['csv', 'xlsx'].includes(format)) {
      return res.status(400).json({ success: false, message: 'Format must be csv or xlsx' });
    }

    const parsed = buildLeaveFilterContext(ctx, req);
    if (parsed.errorStatus) {
      return res.status(parsed.errorStatus).json({ success: false, message: parsed.errorMessage });
    }

    const schema = await hasLeaveFeatureSchema(pool);
    const expReq = pool.request();
    const clause = await applyLeaveWhereClause(pool, ctx, parsed, expReq);
    if (clause.errorStatus) {
      return res.status(clause.errorStatus).json({ success: false, message: clause.errorMessage });
    }
    if (parsed.statusFilter && parsed.statusFilter.toUpperCase() !== 'ALL') {
      expReq.input('StatusFilter', sql.NVarChar(20), parsed.statusFilter);
      clause.conditions.push('l.Status = @StatusFilter');
    }

    const rowsRes = await expReq.query(`
      ${buildLeaveSelectBase(schema)}
      WHERE ${clause.conditions.join(' AND ')}
      ORDER BY l.FromDate DESC, l.LeaveId DESC
    `);
    const rows = (rowsRes.recordset || []).map(mapLeaveRow);

    if (format === 'csv') {
      const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const headers = ['LeaveID', 'Employee', 'EmployeeCode', 'Department', 'LeaveType', 'Duration', 'StartDate', 'EndDate', 'TotalDays', 'Status', 'Remarks'];
      const lines = [headers.join(',')];
      for (const r of rows) {
        lines.push([
          r.id, r.userName, r.employeeCode, r.departmentName, r.type, r.dayPortionLabel,
          r.startDate, r.endDate, r.totalDays, r.status, r.remarks || ''
        ].map(esc).join(','));
      }
      const bom = '\uFEFF';
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="leave-requests-export.csv"');
      return res.status(200).send(bom + lines.join('\r\n'));
    }

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Leave Requests');
    ws.addRow(['Leave ID', 'Employee', 'Employee Code', 'Department', 'Leave Type', 'Duration', 'Start Date', 'End Date', 'Total Days', 'Status', 'Remarks']);
    ws.getRow(1).font = { bold: true };
    for (const r of rows) {
      ws.addRow([
        Number(r.id), r.userName, r.employeeCode, r.departmentName, r.type, r.dayPortionLabel,
        r.startDate, r.endDate, Number(r.totalDays), r.status, r.remarks || ''
      ]);
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="leave-requests-export.xlsx"');
    await wb.xlsx.write(res);
    return res.end();
  } catch (err) {
    console.error('[leaveController.exportLeaves] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to export leave report' });
  }
}

async function getWeeklyOffPolicy(req, res) {
  try {
    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const weeklyOff = await getWeeklyOffConfig(pool);
    return res.json({
      success: true,
      weeklyOffDays: weeklyOff.weeklyOffDays,
      policyRows: weeklyOff.policyRows,
      canManageHolidays: ctx.canManageHolidays,
    });
  } catch (err) {
    console.error('[leaveController.getWeeklyOffPolicy] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load weekly off policy' });
  }
}

async function updateWeeklyOffPolicy(req, res) {
  let tx = null;
  try {
    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) return res.status(401).json({ success: false, message: 'Unauthorized' });
    if (!ctx.canManageHolidays) {
      return res.status(403).json({ success: false, message: 'Forbidden: Only authorized HR / Super Admin may update Weekly Off policy' });
    }

    const schema = await hasLeaveFeatureSchema(pool);
    if (!schema.hasWeeklyOffPolicy) {
      return res.status(503).json({ success: false, message: 'StudioWeeklyOffPolicy table is not initialized in this database' });
    }

    const rawDays = Array.isArray(req.body?.weeklyOffDays) ? req.body.weeklyOffDays : null;
    if (!rawDays) {
      return res.status(400).json({ success: false, message: 'weeklyOffDays array is required (0=Sunday .. 6=Saturday)' });
    }
    const cleanSet = new Set(
      rawDays.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    );
    if (cleanSet.size >= 7) {
      return res.status(400).json({ success: false, message: 'Studio must retain at least 1 working day per week' });
    }

    const label = String(req.body?.policyLabel || 'Weekly Off').trim().slice(0, 100) || 'Weekly Off';
    tx = new sql.Transaction(pool);
    await tx.begin();

    for (let dow = 0; dow <= 6; dow++) {
      const isOff = cleanSet.has(dow) ? 1 : 0;
      await new sql.Request(tx)
        .input('Dow', sql.TinyInt, dow)
        .input('IsOff', sql.Bit, isOff)
        .input('Label', sql.NVarChar(100), isOff ? label : 'Working Day')
        .input('Actor', sql.BigInt, ctx.userId)
        .query(`
          UPDATE StudioWeeklyOffPolicy
          SET IsWeeklyOff = @IsOff,
              PolicyLabel = @Label,
              UpdatedBy = @Actor,
              UpdatedDate = GETDATE()
          WHERE DayOfWeek = @Dow
        `);
    }

    await tx.commit();
    tx = null;

    const updated = await getWeeklyOffConfig(pool);
    return res.json({
      success: true,
      message: 'Studio Weekly-Off Policy updated successfully',
      weeklyOffDays: updated.weeklyOffDays,
      policyRows: updated.policyRows,
    });
  } catch (err) {
    if (tx) try { await tx.rollback(); } catch (_) {}
    console.error('[leaveController.updateWeeklyOffPolicy] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update weekly off policy', error: err.message });
  }
}

module.exports = {
  submitLeave,
  getLeaveFilterOptions,
  getLeaves,
  getLeaveById,
  downloadLeaveAttachment,
  updateLeaveStatus,
  cancelLeave,
  getLeaveDashboard,
  getLeaveCalendar,
  getStudioHolidays,
  createStudioHoliday,
  updateStudioHoliday,
  cancelStudioHoliday,
  getHolidayAudit,
  getWeeklyOffPolicy,
  updateWeeklyOffPolicy,
  getAttendanceConflicts,
  resolveAttendanceConflict,
  exportLeaves,
};
