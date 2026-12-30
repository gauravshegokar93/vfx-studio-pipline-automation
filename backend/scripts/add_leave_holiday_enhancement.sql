-- VFX ERP: Complete Leave Management, Half-Day Leaves, HR Studio Holiday Calendar & Attendance Conflict Migration
-- Target: VFX_ERP_Test (staging validation before production approval)
-- Strictly additive/lossless migration; preserves all existing LeaveRequest, TimeLog, and ArtistWorkStatusLog records.

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

-- 1. Upgrade LeaveRequest.TotalDays from INT to DECIMAL(6,2) so 0.5 / 1.5 half-day leaves store exact decimals
IF EXISTS (
    SELECT 1
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = 'dbo'
      AND TABLE_NAME = 'LeaveRequest'
      AND COLUMN_NAME = 'TotalDays'
      AND DATA_TYPE IN ('int', 'smallint', 'tinyint')
)
BEGIN
    ALTER TABLE dbo.LeaveRequest ALTER COLUMN TotalDays DECIMAL(6, 2) NOT NULL;
END
GO

-- 2. Add DayPortion ('FULL_DAY', 'FIRST_HALF', 'SECOND_HALF') on LeaveRequest
IF COL_LENGTH('dbo.LeaveRequest', 'DayPortion') IS NULL
BEGIN
    ALTER TABLE dbo.LeaveRequest
        ADD DayPortion VARCHAR(20) NOT NULL
            CONSTRAINT DF_LeaveRequest_DayPortion DEFAULT ('FULL_DAY')
            CONSTRAINT CK_LeaveRequest_DayPortion CHECK (DayPortion IN ('FULL_DAY', 'FIRST_HALF', 'SECOND_HALF'));
END
GO

-- 3. Add optional Attachment metadata on LeaveRequest
IF COL_LENGTH('dbo.LeaveRequest', 'AttachmentPath') IS NULL
BEGIN
    ALTER TABLE dbo.LeaveRequest ADD AttachmentPath NVARCHAR(500) NULL;
END
GO

IF COL_LENGTH('dbo.LeaveRequest', 'AttachmentName') IS NULL
BEGIN
    ALTER TABLE dbo.LeaveRequest ADD AttachmentName NVARCHAR(255) NULL;
END
GO

-- 4. Create StudioHoliday table for HR/Admin Studio-Wide Holidays
IF OBJECT_ID('dbo.StudioHoliday', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.StudioHoliday (
        HolidayId      BIGINT IDENTITY(1,1) NOT NULL
            CONSTRAINT PK_StudioHoliday PRIMARY KEY,
        HolidayName    NVARCHAR(150) NOT NULL,
        Description    NVARCHAR(1000) NULL,
        StartDate      DATE NOT NULL,
        EndDate        DATE NOT NULL,
        DayPortion     VARCHAR(20) NOT NULL
            CONSTRAINT DF_StudioHoliday_DayPortion DEFAULT ('FULL_DAY')
            CONSTRAINT CK_StudioHoliday_DayPortion CHECK (DayPortion IN ('FULL_DAY', 'FIRST_HALF', 'SECOND_HALF')),
        HolidayDays    DECIMAL(6, 2) NOT NULL
            CONSTRAINT DF_StudioHoliday_HolidayDays DEFAULT (1.00),
        Status         VARCHAR(20) NOT NULL
            CONSTRAINT DF_StudioHoliday_Status DEFAULT ('Published')
            CONSTRAINT CK_StudioHoliday_Status CHECK (Status IN ('Draft', 'Published', 'Cancelled')),
        PublishedBy    BIGINT NULL
            CONSTRAINT FK_StudioHoliday_PublishedBy FOREIGN KEY REFERENCES dbo.UserMaster(UserId),
        PublishedDate  DATETIME2 NULL,
        CancelledBy    BIGINT NULL
            CONSTRAINT FK_StudioHoliday_CancelledBy FOREIGN KEY REFERENCES dbo.UserMaster(UserId),
        CancelledDate  DATETIME2 NULL,
        CancelRemarks  NVARCHAR(1000) NULL,
        CreatedBy      BIGINT NOT NULL
            CONSTRAINT FK_StudioHoliday_CreatedBy FOREIGN KEY REFERENCES dbo.UserMaster(UserId),
        CreatedDate    DATETIME2 NOT NULL
            CONSTRAINT DF_StudioHoliday_CreatedDate DEFAULT (GETDATE()),
        ModifiedBy     BIGINT NULL
            CONSTRAINT FK_StudioHoliday_ModifiedBy FOREIGN KEY REFERENCES dbo.UserMaster(UserId),
        ModifiedDate   DATETIME2 NULL,
        IsDeleted      BIT NOT NULL
            CONSTRAINT DF_StudioHoliday_IsDeleted DEFAULT (0)
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_StudioHoliday_Dates_Status'
      AND object_id = OBJECT_ID('dbo.StudioHoliday')
)
BEGIN
    CREATE INDEX IX_StudioHoliday_Dates_Status
        ON dbo.StudioHoliday(StartDate, EndDate, Status)
        INCLUDE (HolidayName, DayPortion, HolidayDays)
        WHERE IsDeleted = 0;
END
GO

-- 5. Create HolidayAuditLog table for Create / Edit / Publish / Cancel audit history
IF OBJECT_ID('dbo.HolidayAuditLog', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.HolidayAuditLog (
        AuditId       BIGINT IDENTITY(1,1) NOT NULL
            CONSTRAINT PK_HolidayAuditLog PRIMARY KEY,
        HolidayId     BIGINT NOT NULL
            CONSTRAINT FK_HolidayAuditLog_Holiday FOREIGN KEY REFERENCES dbo.StudioHoliday(HolidayId),
        ActionType    VARCHAR(30) NOT NULL,
        ActorUserId   BIGINT NOT NULL
            CONSTRAINT FK_HolidayAuditLog_Actor FOREIGN KEY REFERENCES dbo.UserMaster(UserId),
        Remarks       NVARCHAR(1000) NULL,
        OldValuesJson NVARCHAR(MAX) NULL,
        NewValuesJson NVARCHAR(MAX) NULL,
        CreatedDate   DATETIME2 NOT NULL
            CONSTRAINT DF_HolidayAuditLog_CreatedDate DEFAULT (GETDATE())
    );
END
GO

-- 6. Create AttendanceLeaveConflict table (flags activity on approved leave without altering logs)
IF OBJECT_ID('dbo.AttendanceLeaveConflict', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.AttendanceLeaveConflict (
        ConflictId          BIGINT IDENTITY(1,1) NOT NULL
            CONSTRAINT PK_AttendanceLeaveConflict PRIMARY KEY,
        UserId              BIGINT NOT NULL
            CONSTRAINT FK_AttendanceLeaveConflict_User FOREIGN KEY REFERENCES dbo.UserMaster(UserId),
        LeaveId             BIGINT NOT NULL
            CONSTRAINT FK_AttendanceLeaveConflict_Leave FOREIGN KEY REFERENCES dbo.LeaveRequest(LeaveId),
        ConflictDate        DATE NOT NULL,
        LeavePortion        VARCHAR(20) NOT NULL,
        ActivitySource      VARCHAR(30) NOT NULL,
        ActivityReferenceId BIGINT NULL,
        LoggedHours         DECIMAL(8, 2) NOT NULL
            CONSTRAINT DF_AttendanceLeaveConflict_Hours DEFAULT (0.00),
        ConflictStatus      VARCHAR(20) NOT NULL
            CONSTRAINT DF_AttendanceLeaveConflict_Status DEFAULT ('OPEN')
            CONSTRAINT CK_AttendanceLeaveConflict_Status CHECK (ConflictStatus IN ('OPEN', 'RESOLVED', 'DISMISSED')),
        DetectedDate        DATETIME2 NOT NULL
            CONSTRAINT DF_AttendanceLeaveConflict_Detected DEFAULT (GETDATE()),
        ResolvedBy          BIGINT NULL
            CONSTRAINT FK_AttendanceLeaveConflict_ResolvedBy FOREIGN KEY REFERENCES dbo.UserMaster(UserId),
        ResolvedDate        DATETIME2 NULL,
        ResolutionRemarks   NVARCHAR(1000) NULL
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'UX_AttendanceLeaveConflict_LeaveDateSource'
      AND object_id = OBJECT_ID('dbo.AttendanceLeaveConflict')
)
BEGIN
    CREATE UNIQUE INDEX UX_AttendanceLeaveConflict_LeaveDateSource
        ON dbo.AttendanceLeaveConflict(LeaveId, ConflictDate, ActivitySource);
END
GO

-- 7. Seed dedicated 'hr.holidays' permission in PermissionMaster and assign to Super Admin (idempotent)
IF NOT EXISTS (SELECT 1 FROM dbo.PermissionMaster WHERE PermissionName = 'hr.holidays')
BEGIN
    INSERT INTO dbo.PermissionMaster (PermissionName, Description, Category, IsActive)
    VALUES ('hr.holidays', 'Manage Studio Holiday Calendar & Attendance Leave Conflicts', 'Leave', 1);
END
GO

DECLARE @HrPermId BIGINT = (SELECT TOP 1 PermissionId FROM dbo.PermissionMaster WHERE PermissionName = 'hr.holidays');
DECLARE @SuperRoleId BIGINT = (SELECT TOP 1 RoleId FROM dbo.RoleMaster WHERE RoleName = 'Super Admin');
IF @HrPermId IS NOT NULL AND @SuperRoleId IS NOT NULL
BEGIN
    IF NOT EXISTS (SELECT 1 FROM dbo.RolePermission WHERE RoleId = @SuperRoleId AND PermissionId = @HrPermId)
    BEGIN
        INSERT INTO dbo.RolePermission (RoleId, PermissionId, IsActive)
        VALUES (@SuperRoleId, @HrPermId, 1);
    END
END
GO
