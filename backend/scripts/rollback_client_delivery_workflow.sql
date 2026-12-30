/*
  Rollback Script: Client Workflow Migration
  Reverts additive tables and ClientMaster columns cleanly without affecting unrelated tables.
*/

SET NOCOUNT ON;
GO

IF OBJECT_ID('dbo.ShotClientSubmissionHistory', 'U') IS NOT NULL
BEGIN
  DROP TABLE dbo.ShotClientSubmissionHistory;
END
GO

IF OBJECT_ID('dbo.ShotClientSubmission', 'U') IS NOT NULL
BEGIN
  DROP TABLE dbo.ShotClientSubmission;
END
GO

IF COL_LENGTH('dbo.ClientMaster', 'UpdatedAt') IS NOT NULL
BEGIN
  ALTER TABLE dbo.ClientMaster DROP COLUMN UpdatedAt;
END
GO

IF COL_LENGTH('dbo.ClientMaster', 'UpdatedBy') IS NOT NULL
BEGIN
  ALTER TABLE dbo.ClientMaster DROP COLUMN UpdatedBy;
END
GO

IF COL_LENGTH('dbo.ClientMaster', 'CreatedAt') IS NOT NULL
BEGIN
  IF OBJECT_ID('dbo.DF_ClientMaster_CreatedAt', 'D') IS NOT NULL
    ALTER TABLE dbo.ClientMaster DROP CONSTRAINT DF_ClientMaster_CreatedAt;
  ALTER TABLE dbo.ClientMaster DROP COLUMN CreatedAt;
END
GO

IF COL_LENGTH('dbo.ClientMaster', 'CreatedBy') IS NOT NULL
BEGIN
  ALTER TABLE dbo.ClientMaster DROP COLUMN CreatedBy;
END
GO

IF COL_LENGTH('dbo.ClientMaster', 'IsActive') IS NOT NULL
BEGIN
  IF OBJECT_ID('dbo.DF_ClientMaster_IsActive', 'D') IS NOT NULL
    ALTER TABLE dbo.ClientMaster DROP CONSTRAINT DF_ClientMaster_IsActive;
  ALTER TABLE dbo.ClientMaster DROP COLUMN IsActive;
END
GO

IF COL_LENGTH('dbo.ClientMaster', 'Remarks') IS NOT NULL
BEGIN
  ALTER TABLE dbo.ClientMaster DROP COLUMN Remarks;
END
GO
