const { sql, config } = require('../config/db');

const STUDIO_ADMIN_ROLES = new Set(['Super Admin', 'Admin', 'Production Head']);
const DEPARTMENT_LEAD_ROLES = new Set(['Team Lead', 'Lead', 'Department Supervisor']);
const PROJECT_MANAGER_ROLE = 'Project Manager';
const VALID_STATUS_FILTERS = new Set(['Pending', 'Approved', 'Rejected', 'Cancelled']);
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Parse a YYYY-MM-DD calendar date (or ISO string starting with YYYY-MM-DD)
 * into a strict UTC midnight Date without timezone shifts.
 */
function parseIsoDateOnly(value) {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  const datePart = trimmed.length >= 10 && ISO_DATE_RE.test(trimmed.slice(0, 10))
    ? trimmed.slice(0, 10)
    : trimmed;
  const match = ISO_DATE_RE.exec(datePart);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return {
    iso: `${match[1]}-${match[2]}-${match[3]}`,
    utcDate: date,
  };
}

function parsePositiveBigInt(value) {
  if (value === undefined || value === null || value === '') return null;
  const str = String(value).trim();
  if (!/^\d+$/.test(str)) return null;
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  return str;
}

/**
 * Resolve fresh authoritative role & department context from UserMaster
 * so authorization never trusts client payloads or stale token department claims.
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
    canApprove: isStudioAdmin || isDeptLead || isProjectManager,
  };
}

function canViewLeaveRow(ctx, row) {
  if (!ctx || !row) return false;
  if (ctx.isStudioAdmin) return true;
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
  if (!ctx || !row || !ctx.canApprove) return { allowed: false, reason: 'You do not have permission to approve or reject leave requests' };
  if (String(row.UserId) === ctx.userId) {
    return { allowed: false, reason: 'You cannot approve or reject your own leave request' };
  }
  if (ctx.isStudioAdmin) {
    return { allowed: true };
  }
  // Leads / PMs cannot approve or reject studio-level admin executives
  if (STUDIO_ADMIN_ROLES.has(String(row.EmployeeRoleName || '').trim())) {
    return { allowed: false, reason: 'Only Studio Administration can approve or reject executive leave requests' };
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
    totalDays: Number(r.TotalDays),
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

const LEAVE_SELECT_BASE = `
  SELECT
    l.LeaveId,
    l.UserId,
    l.SupervisorId,
    l.LeaveType,
    l.Reason,
    CONVERT(varchar(10), l.FromDate, 23) AS StartDateIso,
    CONVERT(varchar(10), l.ToDate, 23) AS EndDateIso,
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

async function getLeaveRowById(executor, leaveId) {
  const res = await executor.request()
    .input('LeaveId', sql.BigInt, leaveId)
    .query(`
      ${LEAVE_SELECT_BASE}
      WHERE l.LeaveId = @LeaveId AND l.IsDeleted = 0
    `);
  return res.recordset[0] || null;
}

/**
 * POST /api/leaves
 * Submit a new leave request for the authenticated user.
 */
async function submitLeave(req, res) {
  let tx = null;
  try {
    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) {
      return res.status(401).json({ success: false, message: 'Authenticated user account is inactive or not found' });
    }

    const leaveType = String(req.body?.leaveType || req.body?.type || '').trim();
    const reason = String(req.body?.reason || '').trim();
    const parsedFrom = parseIsoDateOnly(req.body?.fromDate || req.body?.startDate);
    const parsedTo = parseIsoDateOnly(req.body?.toDate || req.body?.endDate);

    if (!leaveType || leaveType.length > 50) {
      return res.status(400).json({ success: false, message: 'Valid leave type is required (max 50 characters)' });
    }
    if (!reason || reason.length > 1000) {
      return res.status(400).json({ success: false, message: 'Reason is required (max 1000 characters)' });
    }
    if (!parsedFrom || !parsedTo) {
      return res.status(400).json({ success: false, message: 'Valid fromDate and toDate (YYYY-MM-DD) are required' });
    }
    if (parsedTo.utcDate.getTime() < parsedFrom.utcDate.getTime()) {
      return res.status(400).json({ success: false, message: 'End date cannot be earlier than start date' });
    }

    const totalDays = Math.round((parsedTo.utcDate.getTime() - parsedFrom.utcDate.getTime()) / 86400000) + 1;
    if (totalDays < 1 || totalDays > 365) {
      return res.status(400).json({ success: false, message: 'Leave duration must be between 1 and 365 days' });
    }

    tx = new sql.Transaction(pool);
    await tx.begin();

    const overlapRes = await new sql.Request(tx)
      .input('UserId', sql.BigInt, ctx.userId)
      .input('FromDate', sql.Date, parsedFrom.iso)
      .input('ToDate', sql.Date, parsedTo.iso)
      .query(`
        SELECT TOP 1
          LeaveId,
          Status,
          LeaveType,
          CONVERT(varchar(10), FromDate, 23) AS StartDateIso,
          CONVERT(varchar(10), ToDate, 23) AS EndDateIso
        FROM LeaveRequest WITH (UPDLOCK, HOLDLOCK)
        WHERE UserId = @UserId
          AND IsDeleted = 0
          AND Status IN ('Pending', 'Approved')
          AND FromDate <= @ToDate
          AND ToDate >= @FromDate
      `);

    if (overlapRes.recordset.length > 0) {
      const existing = overlapRes.recordset[0];
      await tx.rollback();
      tx = null;
      return res.status(409).json({
        success: false,
        message: `You already have a ${existing.Status} ${existing.LeaveType} leave request overlapping ${existing.StartDateIso} to ${existing.EndDateIso}`,
      });
    }

    const insertRes = await new sql.Request(tx)
      .input('UserId', sql.BigInt, ctx.userId)
      .input('SupervisorId', sql.BigInt, ctx.reportingManagerId || null)
      .input('LeaveType', sql.NVarChar(50), leaveType)
      .input('Reason', sql.NVarChar(1000), reason)
      .input('FromDate', sql.Date, parsedFrom.iso)
      .input('ToDate', sql.Date, parsedTo.iso)
      .input('TotalDays', sql.Int, totalDays)
      .query(`
        INSERT INTO LeaveRequest (
          UserId, SupervisorId, LeaveType, Reason, FromDate, ToDate, TotalDays, Status, CreatedBy, CreatedDate, IsDeleted
        )
        OUTPUT INSERTED.LeaveId
        VALUES (
          @UserId, @SupervisorId, @LeaveType, @Reason, @FromDate, @ToDate, @TotalDays, 'Pending', @UserId, GETDATE(), 0
        )
      `);

    const leaveId = String(insertRes.recordset[0].LeaveId);
    await tx.commit();
    tx = null;

    const createdRow = await getLeaveRowById(pool, leaveId);
    return res.status(201).json({
      success: true,
      message: 'Leave request submitted successfully',
      leaveId,
      item: createdRow ? mapLeaveRow(createdRow) : null,
    });
  } catch (err) {
    if (tx) {
      try { await tx.rollback(); } catch (_) { /* ignore rollback error */ }
    }
    console.error('[leaveController.submitLeave] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to submit leave request', error: err.message });
  }
}

/**
 * GET /api/leaves/filters
 * Returns authorized department & employee filter metadata for the logged-in role.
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

    if (ctx.isStudioAdmin) {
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

      const empReq = pool.request()
        .input('RequesterUserId', sql.BigInt, ctx.userId)
        .input('RequesterDeptId', sql.BigInt, ctx.departmentId);

      const empRes = await empReq.query(`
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
    const defaultTypes = ['Vacation', 'Sick', 'Casual', 'Earned', 'Holiday', 'Emergency', 'Unpaid'];
    const leaveTypes = Array.from(new Set([...defaultTypes, ...existingTypes]));

    return res.json({
      success: true,
      departments,
      employees,
      leaveTypes,
      statuses: ['Pending', 'Approved', 'Rejected', 'Cancelled'],
      scope: {
        userId: ctx.userId,
        roleName: ctx.roleName,
        departmentId: ctx.departmentId !== null ? String(ctx.departmentId) : null,
        departmentName: ctx.departmentName,
        canApprove: ctx.canApprove,
        canViewAllDepartments: ctx.isStudioAdmin,
      },
    });
  } catch (err) {
    console.error('[leaveController.getLeaveFilterOptions] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load leave filter options' });
  }
}

/**
 * GET /api/leaves
 * Role-scoped leave list with server-side filters, summary counts, and pagination.
 */
async function getLeaves(req, res) {
  try {
    const pool = await sql.connect(config);
    const ctx = await getRequesterContext(pool, req.user);
    if (!ctx) {
      return res.status(401).json({ success: false, message: 'Authenticated user account is inactive or not found' });
    }

    const requestedScope = String(req.query?.scope || '').trim().toLowerCase();
    const statusFilter = String(req.query?.status || '').trim();
    const leaveTypeFilter = String(req.query?.leaveType || '').trim();
    const search = String(req.query?.search || '').trim();
    const filterDeptRaw = req.query?.departmentId;
    const filterUserRaw = req.query?.userId;
    const filterFromRaw = req.query?.fromDate;
    const filterToRaw = req.query?.toDate;

    const page = Math.max(1, parseInt(String(req.query?.page || '1'), 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query?.pageSize || '25'), 10) || 25));

    if (statusFilter && statusFilter.toUpperCase() !== 'ALL' && !VALID_STATUS_FILTERS.has(statusFilter)) {
      return res.status(400).json({ success: false, message: 'Invalid status filter' });
    }

    let filterDeptId = null;
    if (filterDeptRaw !== undefined && filterDeptRaw !== null && String(filterDeptRaw).trim() !== '' && String(filterDeptRaw).toUpperCase() !== 'ALL') {
      filterDeptId = parsePositiveBigInt(filterDeptRaw);
      if (!filterDeptId) {
        return res.status(400).json({ success: false, message: 'Invalid departmentId filter' });
      }
    }

    let filterUserId = null;
    if (filterUserRaw !== undefined && filterUserRaw !== null && String(filterUserRaw).trim() !== '' && String(filterUserRaw).toUpperCase() !== 'ALL') {
      filterUserId = parsePositiveBigInt(filterUserRaw);
      if (!filterUserId) {
        return res.status(400).json({ success: false, message: 'Invalid userId filter' });
      }
    }

    let filterFromDate = null;
    if (filterFromRaw !== undefined && filterFromRaw !== null && String(filterFromRaw).trim() !== '') {
      const parsed = parseIsoDateOnly(String(filterFromRaw));
      if (!parsed) return res.status(400).json({ success: false, message: 'Invalid fromDate filter (expected YYYY-MM-DD)' });
      filterFromDate = parsed.iso;
    }

    let filterToDate = null;
    if (filterToRaw !== undefined && filterToRaw !== null && String(filterToRaw).trim() !== '') {
      const parsed = parseIsoDateOnly(String(filterToRaw));
      if (!parsed) return res.status(400).json({ success: false, message: 'Invalid toDate filter (expected YYYY-MM-DD)' });
      filterToDate = parsed.iso;
    }

    if (filterFromDate && filterToDate && filterToDate < filterFromDate) {
      return res.status(400).json({ success: false, message: 'Filter toDate cannot be earlier than fromDate' });
    }

    // Enforce backend RBAC scope bounds against parameter tampering
    if (!ctx.canApprove) {
      if (requestedScope === 'team' || requestedScope === 'all') {
        return res.status(403).json({ success: false, message: 'Artists can only view their own leave requests' });
      }
      if (filterDeptId !== null) {
        return res.status(403).json({ success: false, message: 'Unauthorized department filter' });
      }
      if (filterUserId !== null && filterUserId !== ctx.userId) {
        return res.status(403).json({ success: false, message: 'You cannot view another employee\'s leave requests' });
      }
    } else if (!ctx.isStudioAdmin) {
      if (requestedScope === 'all') {
        return res.status(403).json({ success: false, message: 'You do not have studio-wide leave access' });
      }
      if (filterDeptId !== null && (ctx.departmentId === null || Number(filterDeptId) !== Number(ctx.departmentId))) {
        return res.status(403).json({ success: false, message: 'Unauthorized department access' });
      }
      if (filterUserId !== null && filterUserId !== ctx.userId) {
        const targetRes = await pool.request()
          .input('TargetUserId', sql.BigInt, filterUserId)
          .query(`SELECT TOP 1 UserId, HomeDepartmentId, ReportingManagerId FROM UserMaster WHERE UserId = @TargetUserId`);
        const target = targetRes.recordset[0];
        const targetAllowed = target && (
          (target.ReportingManagerId !== null && String(target.ReportingManagerId) === ctx.userId) ||
          (ctx.departmentId !== null && target.HomeDepartmentId !== null && Number(target.HomeDepartmentId) === Number(ctx.departmentId))
        );
        if (!targetAllowed) {
          return res.status(403).json({ success: false, message: 'Employee is outside your authorized department' });
        }
      }
    }

    const baseRequest = pool.request()
      .input('RequesterUserId', sql.BigInt, ctx.userId)
      .input('RequesterDeptId', sql.BigInt, ctx.departmentId);

    const conditions = ['l.IsDeleted = 0'];

    if (!ctx.canApprove || requestedScope === 'mine') {
      conditions.push('l.UserId = @RequesterUserId');
    } else if (!ctx.isStudioAdmin) {
      conditions.push(`(
        l.UserId = @RequesterUserId
        OR l.SupervisorId = @RequesterUserId
        OR (@RequesterDeptId IS NOT NULL AND u.HomeDepartmentId = @RequesterDeptId)
      )`);
      if (requestedScope === 'team') {
        conditions.push('l.UserId <> @RequesterUserId');
      }
    }

    if (filterDeptId !== null) {
      baseRequest.input('FilterDepartmentId', sql.BigInt, filterDeptId);
      conditions.push('u.HomeDepartmentId = @FilterDepartmentId');
    }
    if (filterUserId !== null) {
      baseRequest.input('FilterUserId', sql.BigInt, filterUserId);
      conditions.push('l.UserId = @FilterUserId');
    }
    if (leaveTypeFilter && leaveTypeFilter.toUpperCase() !== 'ALL') {
      baseRequest.input('LeaveType', sql.NVarChar(50), leaveTypeFilter);
      conditions.push('LOWER(l.LeaveType) = LOWER(@LeaveType)');
    }
    if (filterFromDate) {
      baseRequest.input('FilterFromDate', sql.Date, filterFromDate);
      conditions.push('l.ToDate >= @FilterFromDate');
    }
    if (filterToDate) {
      baseRequest.input('FilterToDate', sql.Date, filterToDate);
      conditions.push('l.FromDate <= @FilterToDate');
    }
    if (search) {
      baseRequest.input('Search', sql.NVarChar(250), `%${search.toLowerCase()}%`);
      conditions.push(`(
        LOWER(u.FullName) LIKE @Search
        OR LOWER(u.EmployeeCode) LIKE @Search
        OR LOWER(l.LeaveType) LIKE @Search
        OR LOWER(l.Reason) LIKE @Search
        OR LOWER(ISNULL(d.DepartmentName, '')) LIKE @Search
      )`);
    }

    const summaryWhereClause = conditions.join(' AND ');

    const summaryRes = await baseRequest.query(`
      SELECT
        COUNT(*) AS TotalCount,
        SUM(CASE WHEN l.Status = 'Pending' THEN 1 ELSE 0 END) AS PendingCount,
        SUM(CASE WHEN l.Status = 'Approved' THEN 1 ELSE 0 END) AS ApprovedCount,
        SUM(CASE WHEN l.Status = 'Rejected' THEN 1 ELSE 0 END) AS RejectedCount,
        SUM(CASE WHEN l.Status = 'Cancelled' THEN 1 ELSE 0 END) AS CancelledCount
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
    };

    const listConditions = [...conditions];
    if (statusFilter && statusFilter.toUpperCase() !== 'ALL') {
      baseRequest.input('StatusFilter', sql.NVarChar(20), statusFilter);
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
      ${LEAVE_SELECT_BASE}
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
        canCancel: r.Status === 'Pending' && (String(r.UserId) === ctx.userId || ctx.isStudioAdmin),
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
        roleName: ctx.roleName,
        departmentId: ctx.departmentId !== null ? String(ctx.departmentId) : null,
        departmentName: ctx.departmentName,
        canApprove: ctx.canApprove,
        canViewAllDepartments: ctx.isStudioAdmin,
      },
    });
  } catch (err) {
    console.error('[leaveController.getLeaves] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to retrieve leave requests', error: err.message });
  }
}

/**
 * GET /api/leaves/:id
 * Fetch a single leave request with RBAC authorization check.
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
        canCancel: row.Status === 'Pending' && (String(row.UserId) === ctx.userId || ctx.isStudioAdmin),
      },
    });
  } catch (err) {
    console.error('[leaveController.getLeaveById] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load leave request detail', error: err.message });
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
      const canCancel = String(leave.UserId) === ctx.userId || ctx.isStudioAdmin;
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

    const updatedRow = await getLeaveRowById(pool, leaveId);
    return res.json({
      success: true,
      message: `Leave request ${targetStatus.toLowerCase()} successfully`,
      item: updatedRow ? mapLeaveRow(updatedRow) : null,
    });
  } catch (err) {
    if (tx) {
      try { await tx.rollback(); } catch (_) { /* ignore rollback error */ }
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

module.exports = {
  submitLeave,
  getLeaveFilterOptions,
  getLeaves,
  getLeaveById,
  updateLeaveStatus,
  cancelLeave,
};
