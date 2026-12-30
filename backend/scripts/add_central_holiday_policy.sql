-- VFX ERP: Central Studio Holiday Calendar & Configurable Weekly-Off Policy (Staging: VFX_ERP_Test)
-- Strictly additive migration extending StudioHoliday and introducing StudioWeeklyOffPolicy.
-- Preserves all existing StudioHoliday, HolidayAuditLog, LeaveRequest, TimeLog, and TaskAssignment records.

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

-- 1. Add HolidayType on StudioHoliday (Festival Holiday, National Holiday, Studio Holiday, Half-Day Event, etc.)
IF OBJECT_ID('dbo.StudioHoliday', 'U') IS NOT NULL
   AND COL_LENGTH('dbo.StudioHoliday', 'HolidayType') IS NULL
BEGIN
    ALTER TABLE dbo.StudioHoliday
        ADD HolidayType NVARCHAR(50) NOT NULL
            CONSTRAINT DF_StudioHoliday_HolidayType DEFAULT ('Studio Holiday');
END
GO

-- 2. Create configurable StudioWeeklyOffPolicy table (Sunday = 0 default Weekly Off; Monday-Saturday = working days)
IF OBJECT_ID('dbo.StudioWeeklyOffPolicy', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.StudioWeeklyOffPolicy (
        DayOfWeek    TINYINT NOT NULL
            CONSTRAINT PK_StudioWeeklyOffPolicy PRIMARY KEY
            CONSTRAINT CK_StudioWeeklyOffPolicy_Day CHECK (DayOfWeek BETWEEN 0 AND 6),
        DayName      VARCHAR(20) NOT NULL,
        IsWeeklyOff  BIT NOT NULL
            CONSTRAINT DF_StudioWeeklyOffPolicy_IsOff DEFAULT (0),
        PolicyLabel  NVARCHAR(100) NOT NULL
            CONSTRAINT DF_StudioWeeklyOffPolicy_Label DEFAULT ('Weekly Off'),
        UpdatedBy    BIGINT NULL
            CONSTRAINT FK_StudioWeeklyOffPolicy_UpdatedBy FOREIGN KEY REFERENCES dbo.UserMaster(UserId),
        UpdatedDate  DATETIME2 NOT NULL
            CONSTRAINT DF_StudioWeeklyOffPolicy_UpdatedDate DEFAULT (GETDATE())
    );
END
GO

-- 3. Seed Mon-Sun weekly policy idempotently (Sunday = Weekly Off, Mon-Sat = Working Day)
IF OBJECT_ID('dbo.StudioWeeklyOffPolicy', 'U') IS NOT NULL
BEGIN
    DECLARE @Seed TABLE (DayOfWeek TINYINT, DayName VARCHAR(20), IsWeeklyOff BIT, PolicyLabel NVARCHAR(100));
    INSERT INTO @Seed (DayOfWeek, DayName, IsWeeklyOff, PolicyLabel) VALUES
      (0, 'Sunday',    1, N'Weekly Off'),
      (1, 'Monday',    0, N'Working Day'),
      (2, 'Tuesday',   0, N'Working Day'),
      (3, 'Wednesday', 0, N'Working Day'),
      (4, 'Thursday',  0, N'Working Day'),
      (5, 'Friday',    0, N'Working Day'),
      (6, 'Saturday',  0, N'Working Day');

    INSERT INTO dbo.StudioWeeklyOffPolicy (DayOfWeek, DayName, IsWeeklyOff, PolicyLabel)
    SELECT s.DayOfWeek, s.DayName, s.IsWeeklyOff, s.PolicyLabel
    FROM @Seed s
    WHERE NOT EXISTS (SELECT 1 FROM dbo.StudioWeeklyOffPolicy p WHERE p.DayOfWeek = s.DayOfWeek);
END
GO
