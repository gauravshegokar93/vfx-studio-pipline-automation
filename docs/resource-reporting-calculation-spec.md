# VFX Studio Pipeline — Resource Reporting Calculation Specification (Phase 2)

**Status**: Approved Specification for Phase 2 Implementation  
**Production Database**: `VFX_ERP` (Strict Read-Only `SELECT` Reporting)  
**Test Database**: `VFX_ERP_Test`  
**Conversion Standard**: **`1 Bid = 8.0 Hours`** (Verified across `tasksRoutes.js`, `reviewRoutes.js`, `artistMonitoringService.js`, `reportsService.js`)

---

## 1. Authoritative Data Sources & Relationships

| Entity / Concept | Authoritative Table(s) & Key Columns | Verified Production Reality (`VFX_ERP`) |
| --- | --- | --- |
| **Projects / Shows** | `ProjectMaster` (`ProjectId`, `ProjectCode`, `ProjectName`, `StartDate`, `EndDate`, `StatusId`) | 7 projects (`BBU`, `CROCKS`, `EFEN`, `EL_Ruso`, `FMK`, `GCPWINTER`, `TLH`) |
| **Hierarchy** | `ProjectMaster` → `ReelMaster` (`ReelId`, `ProjectId`, `ReelName`) → `SequenceMaster` (`SequenceId`, `ReelId`, `SequenceCode`) → `ShotMaster` (`ShotId`, `SequenceId`, `ShotCode`) | 14 Reels, 14 Sequences, 265 Shots (86 multi-task shots) |
| **Tasks** | `TaskMaster` (`TaskID`, `ShotID`, `WorkflowStageID`, `StatusID`, `EstimatedHours`, `CreatedDate`, `DueDate`, `IsActive`, `IsDeleted`) | 379 active tasks (`TaskMaster.StartDate` is NULL for all 379 rows) |
| **Task Status** | `TaskAssignment.StatusID` rolled up via `backend/utils/taskStatusHelper.js` (`effectiveTaskStatusIdSql`) + `StatusMaster` (`1=Assigned, 2=In Progress, 3=Review, 4=Completed, 5=Rework`) | Completed (`4`) only when all active assignments = `4`; else `5 > 2 > 3 > 1` |
| **Per-Artist Approval Dates** | `Notification` (`ReferenceID = TaskID`, `UserID = ta.UserID`, `NotificationType = 'TASK_APPROVED'`, `CreatedDate`) with fallback to `TaskReview` / `TaskHistory` / `TaskAssignment.AssignedDate` | `314 / 314` (`100%`) completed assignments have user-level `TASK_APPROVED` timestamps (needed because 13 multi-artist tasks span Nov & Dec approvals) |
| **Assignments & Target Bids** | `TaskAssignment` (`AssignmentID`, `TaskID`, `UserID`, `AssignedBy`, `AssignedDate`, `TargetHours`, `StatusID`) | 391 assignments (49 multi-artist tasks, 90 unassigned tasks; 100% have `AssignedDate`) |
| **Productive Time** | `TimeLog` (`TimeLogID`, `TaskID`, `UserID`, `WorkDate`, `StartTime`, `EndTime`, `HoursWorked`) | 1,311 logs (34 cross-midnight closed logs; 13 open `EndTime IS NULL` logs; 6 logs whose `(TaskID, UserID)` assignment was removed/reassigned) |
| **Non-Productive Break/Idle** | `ArtistWorkStatusLog` (`StatusLogID`, `UserID`, `StatusType` IN `('BREAK','IDLE')`, `WorkDate`, `StartTime`, `EndTime`, `DurationSeconds`, `RelatedTaskID`, `RelatedProjectID`, `DepartmentID`) | 89 rows; strictly excluded from productive `Utilized Bid` |
| **Approved Leave** | `LeaveRequest` (`LeaveId`, `UserId`, `SupervisorId`, `LeaveType`, `FromDate`, `ToDate`, `TotalDays`, `Status`, `IsDeleted`) | 19 rows (`Approved`, `Pending`, `Rejected`, `Cancelled`); only `Status = 'Approved' AND IsDeleted = 0` deducts availability |
| **Departments & Stages** | `DepartmentMaster` (`DepartmentId` 9=`Roto`, 10=`Paint`, 11=`Comp`, 12=`CG` where `IsActive = 1`) ↔ `WorkflowStageMaster` (`StageId` 1=`Roto`, 2=`Paint`, 3=`Comp`, 4=`CG`) | Matched case-insensitively on `DepartmentName = StageName` (plus `UserMaster.HomeDepartmentId`) |
| **Artists & Leads** | `UserMaster` (`UserId`, `EmployeeCode`, `FullName`, `RoleId`, `HomeDepartmentId`, `JoiningDate`, `ReportingManagerId`, `IsActive`) + `RoleMaster` | **55** active `Artist`s (`RoleId = 5`) + **6** active `Team Lead`s (`RoleId = 4`). Daily Availability & Artist Efficiency default to active Artists only (`includeLeads=false` → 55), with `includeLeads=true` option to include the 6 Team Leads. `ReportingManagerId` is `NULL` for all 55 Artists; `TaskAssignment.AssignedBy` tracks task assigners. |
| **Batches** | `ImportBatch` (`ImportBatchID`, `BatchNo`, `BatchName`, `ProjectID`, `ImportStatus`, `CreatedDate`) & `ImportBatchRow` (`BatchRowID`, `ImportBatchID`, `ShotName`, `ClientShotName`, `Episode`, `Batch`) | 265 / 265 active `ShotMaster` records map deterministically to `APPROVED` `ImportBatchRow` rows via `OUTER APPLY (SELECT TOP 1 ... ORDER BY CreatedDate DESC, BatchRowID DESC)` |

---

## 2. Approved Metric Definitions & Formulas

### A. Working Days & Daily Availability
- **Working Week**: **Monday through Saturday** (`DATEPART(WEEKDAY, d)` excluding Sunday — implemented timezone-safe in SQL using `((DATEDIFF(DAY, '1900-01-07', d) % 7) + 7) % 7 <> 0`, because `'1900-01-07'` is a known Sunday independent of SQL Server `@@DATEFIRST`).
- **Separated MTD vs Full-Month Modes (`availabilityMode` & `asOfDate`)**:
  - **`mtd` (Default)**: Caps `[availStart, availEnd]` at `asOfDate` (defaults to current date `YYYY-MM-DD`). Both availability and actual `TimeLog`/`Leave` metrics use `[periodStart, MIN(periodEnd, asOfDate)]`, preventing historical actuals from being diluted by future working days (e.g., Dec 1–9 MTD = `8` Mon–Sat working days).
  - **`full_month`**: Evaluates complete calendar month capacity (`[periodStart, periodEnd]`, e.g., Dec 1–31 = `27` Mon–Sat working days) and explicitly returns `includesFutureDays: true` when `periodEnd > asOfDate`.
- **Employee Active Window**: For an evaluation window `[availStart, availEnd]`:
  - `EffectiveStart = CASE WHEN JoiningDate IS NOT NULL AND JoiningDate > availStart THEN JoiningDate ELSE availStart END`
  - If `EffectiveStart > availEnd`, `WorkingDays = 0`.
- **Eligible Population (`includeLeads`)**:
  - Defaults to `includeLeads=false` (`Artist`, `QC Artist` = **55 active Artists** in `VFX_ERP`). Passing `includeLeads=true` includes the **6 active Team Leads**.
- **Approved Leave Deductions**:
  - Source: `LeaveRequest` where `Status = 'Approved' AND IsDeleted = 0`.
  - Overlapping leave requests for the same artist are de-duplicated at **calendar date grain** within `[EffectiveStart, RangeEnd]` (excluding Sundays), so two overlapping approved leave rows never deduct the same working day twice.
  - `Pending`, `Rejected`, and `Cancelled` leave rows are **never deducted**.
- **Holidays & Shifts**:
  - *Audit confirmation*: No authoritative Holiday calendar or Shift table exists in `VFX_ERP`. Therefore, no synthetic holiday or shift deductions are invented.
- **Formulas**:
  $$\text{Net Availability Days} = \max(0,\; \text{Working Days (Mon–Sat)} - \text{Distinct Approved Leave Days (Mon–Sat)})$$
  $$\text{Daily Availability Bid} = \text{Net Availability Days} \times 1.0 \quad (\text{1 Bid} = \text{8.0 Hours/Day})$$

### B. Assigned Bid
- **Formula**:
  $$\text{Assigned Bid} = \frac{\sum \text{TaskAssignment.TargetHours}}{8.0}$$
- **Grain Safety**:
  - `TaskAssignment` is pre-aggregated at `(TaskID, UserID)` or `TaskID` grain before joining `TimeLog` or `TaskMaster`.
  - **Show Bids** (Report 3 original/estimated shot bid): `SUM(TaskMaster.EstimatedHours) / 8.0` aggregated once at `TaskMaster.ShotID` grain so multi-artist assignments never multiply shot or project estimates.
  - Date filtering for assignment-based rows: when a date filter is applied (`dateRange` / `startDate`–`endDate` / `month`–`year`), assignment target bid includes assignments with `AssignedDate` within `[RangeStart, RangeEnd]` **or** assignments with productive `TimeLog` activity in `[RangeStart, RangeEnd]` (clearly separated/documented per report: Report 2 Artist Monthly scopes period `AssignedDate` + `TimeLog.WorkDate` cleanly and also exposes `periodAssignedBid` vs active workload when helpful, while Reports 1/4/5/6 allow period-scoped `TimeLog.WorkDate` alongside period/all-time `AssignedDate`).

### C. Utilized Bid
- **Productive Work Hours (`TimeLog`)**:
  $$\text{Session Hours} = \begin{cases} \text{ISNULL(tl.HoursWorked, 0)} & \text{if } \text{tl.EndTime IS NOT NULL} \\ \frac{\max(0,\; \text{DATEDIFF(SECOND, tl.StartTime, GETDATE())})}{3600.0} & \text{if } \text{tl.EndTime IS NULL} \end{cases}$$
  $$\text{Utilized Bid} = \frac{\sum \text{Session Hours}}{8.0}$$
- **Cross-Midnight Sessions**: Grouped strictly by `tl.WorkDate` (`DATE`), matching existing TimeLog reporting rules without splitting/duplicating sessions.
- **Orphan / Reassigned `TimeLog` Preservation**: `TimeLog` aggregation joins by `(TaskID, UserID)` via `FULL OUTER` / unioned keys or independent aggregation by `TaskID`/`UserID` so logs whose `TaskAssignment` was later removed/reassigned (`6` rows observed in `VFX_ERP`) are still counted accurately in Utilized Bid.
- **Break & Idle Exclusion**: Records in `ArtistWorkStatusLog` (`StatusType IN ('BREAK', 'IDLE')`) are aggregated separately as informational non-productive metrics and **never** added to `Utilized Bid`.

### D. Remaining Bid & Over-Utilization
- **Formula**:
  $$\text{Remaining Bid} = \text{Assigned Bid} - \text{Utilized Bid}$$
- Negative values are preserved (never floored to `0`) and flagged with `isOverUtilized = (RemainingBid < 0)`.

### E. Capacity Utilization Percentage
- **Formula**:
  $$\text{Capacity Utilization \%} = \begin{cases} \text{ROUND}\!\left(\dfrac{\text{Utilized Bid}}{\text{Daily Availability Bid}} \times 100.0,\; 2\right) & \text{if Daily Availability Bid} > 0 \\ \text{NULL (displayed cleanly; `0` fallback noted only where numeric required)} & \text{if Daily Availability Bid} \le 0 \end{cases}$$
  - Consistent choice across all reports: return **`null`** for zero denominator on percentages (`capacityUtilizationPct`, `efficiencyPct`, `bidUtilizationPct`) with numeric counts/bids returning `0` so callers and UI never divide by zero or mistake `0%` for `"no denominator"`.

### F. Artist Efficiency Percentage
- **Formula**:
  $$\text{Earned Target Bid} = \frac{\sum_{\text{ta.StatusID} = 4} \text{ta.TargetHours}}{8.0}$$
  $$\text{Completed Work Utilized Bid} = \frac{\sum_{(t, u) \in \text{Completed Assignments}} \text{Productive TimeLog Hours}(t, u)}{8.0}$$
  $$\text{Artist Efficiency \%} = \begin{cases} \text{ROUND}\!\left(\dfrac{\text{Earned Target Bid}}{\text{Completed Work Utilized Bid}} \times 100.0,\; 2\right) & \text{if Completed Work Utilized Bid} > 0 \\ \text{NULL} & \text{if Completed Work Utilized Bid} = 0 \end{cases}$$
- **Multi-Artist & Shared-Task Attribution**:
  - Attributed strictly on the exact composite key `(TaskID, UserID)` between `TaskAssignment` (`StatusID = 4`) and `TimeLog`.
  - **Per-User Completion Period Attribution**: Resolved via `Notification` (`ReferenceID = ta.TaskID AND UserID = ta.UserID AND NotificationType = 'TASK_APPROVED'`, covering `314 / 314` completed assignments in `VFX_ERP`) with fallback to `TaskReview` (`Approved`) → `TaskHistory` (`NewStatusID = 4`) → `TaskAssignment.AssignedDate`. This ensures two artists completing the same shared task in different months (e.g., Artist A approved Nov 26, Artist B approved Dec 7) are credited to their respective completion months cleanly without shifting Artist A into December.
  - Once an artist's assignment completes (`StatusID = 4`), `Completed Work Utilized Bid` sums all productive `TimeLog` hours logged by that `(TaskID, UserID)` pair across historical/preceding months as well as the completion month (preserving true assignment efficiency). Incomplete tasks (`StatusID != 4`) are **never** counted as earned output.
  - Zero-hour completed assignments (e.g., Super Admin zero-bid completion or completed assignments without logged `TimeLog`) yield `Completed Work Utilized Bid = 0` → `Efficiency % = NULL` rather than fabricating `100%` or `∞`.

### G. Training Representation
- **Limitation Verified in `VFX_ERP`**: There is no Training table, no `LeaveType = 'Training'`, and no designated Training project in `ProjectMaster`.
- Training is kept **strictly separate** from productive project utilization, leave, and break/idle metrics.
- Report responses include `training: { tracked: false, status: 'NOT_TRACKED', hours: null, bids: null }` rather than inferring training from unrelated records.

---

## 3. Known Limitations Identified During Audit
1. **No Holiday / Shift Schedule Table**: `Daily Availability` deducts Sundays and overlapping approved `LeaveRequest` days; studio holidays or half-day shifts are not tracked in DB.
2. **Artist ↔ Lead Hierarchy (`ReportingManagerId` is `NULL`)**: Because `UserMaster.ReportingManagerId` is `NULL` across active artists, the `Lead` filter uses `EXISTS (SELECT 1 FROM TaskAssignment ta WHERE ta.UserID = u.UserId AND ta.AssignedBy = @LeadId)` (and `UserMaster.ReportingManagerId = @LeadId` as fallback). `AssignedBy` reflects who assigned the task rather than a permanent HR reporting-manager link.
3. **Training Data**: No Training source exists (`NOT_TRACKED`).
4. **Department Derivation**:
   - Work/Task Department comes from `WorkflowStageMaster` (`StageName`: `Roto`, `Paint`, `Comp`, `CG`), matched case-insensitively to `DepartmentMaster` (`DepartmentId` 9, 10, 11, 12) for artist capacity (`UserMaster.HomeDepartmentId`).

---

## 4. Role-Based Access Control (RBAC) Matrix
Enforced server-side via `authMiddleware` + SQL `UserMaster` lookup (`resolveResourceReportScope`):
- **`Super Admin`, `Admin`, `Production Head`, `Project Manager`** *(and users explicitly granted `reports.view` outside restricted roles)*: Full studio scope across all departments, projects, shows, batches, and artists.
- **`Team Lead`, `Lead`, `Department Supervisor`**: Restricted to their own `HomeDepartmentId` / mapped `WorkflowStageID`. Supplying another department ID returns `HTTP 403`. In Report 2, see artists in their own department; in Reports 1, 3, 4, 5, 6, data is scoped strictly to their department's tasks/assignments/artists.
- **`Artist`, `QC Artist`**: Restricted strictly to personal records (`UserId = req.user.userId`). Requesting another artist's `artistId` returns `HTTP 403`.
