import { AppDataSource } from "../../config/database.js";
import { abdmConfig } from "../../config/abdm.config.js";
import { readContentState } from "./hiu-record-content.migration.js";

export class MigrationService {
    static async ensureLogIndexes() {
        try {
            console.log("Checking APILog indexes...");
            const queries = [
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_APILogs_RequestedOn' AND object_id = OBJECT_ID('APILogs')) CREATE INDEX IX_APILogs_RequestedOn ON APILogs (RequestedOn DESC);",
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_APILogs_LogId_DESC' AND object_id = OBJECT_ID('APILogs')) CREATE INDEX IX_APILogs_LogId_DESC ON APILogs (LogId DESC);",
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_APILogs_Method' AND object_id = OBJECT_ID('APILogs')) CREATE INDEX IX_APILogs_Method ON APILogs (Method);",
                
                // Consent Request Schema Updates
                "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('ConsentRequests') AND name = 'SignedPdfUrl') ALTER TABLE ConsentRequests ADD SignedPdfUrl NVARCHAR(MAX) NULL;",
                "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('ConsentRequests') AND name = 'SignatureImageUrl') ALTER TABLE ConsentRequests ADD SignatureImageUrl NVARCHAR(MAX) NULL;",

                // Consent Template Fields Schema Updates
                "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('ConsentTemplateFields') AND name = 'FieldKey') ALTER TABLE ConsentTemplateFields ADD FieldKey NVARCHAR(100) NULL;",

                // Password Reset Tokens Table
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'PasswordResetTokens')
                CREATE TABLE PasswordResetTokens (
                    Id INT IDENTITY(1,1) PRIMARY KEY,
                    UserId UNIQUEIDENTIFIER NOT NULL,
                    Token VARCHAR(500) NOT NULL,
                    ExpiryTime DATETIME NOT NULL,
                    IsUsed BIT DEFAULT 0,
                    CreatedAt DATETIME DEFAULT GETDATE(),
                    UsedAt DATETIME NULL,
                    CONSTRAINT FK_PasswordResetTokens_Users FOREIGN KEY (UserId) REFERENCES Users(Id)
                );`,

                // Password history: earlier password hashes, so a password change cannot reuse one (WASA 8 Dec 2026, finding 12)
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'PasswordHistory')
                CREATE TABLE PasswordHistory (
                    Id INT IDENTITY(1,1) PRIMARY KEY,
                    UserId UNIQUEIDENTIFIER NOT NULL,
                    PasswordHash NVARCHAR(255) NOT NULL,
                    CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_PasswordHistory_CreatedAt DEFAULT SYSUTCDATETIME(),
                    CONSTRAINT FK_PasswordHistory_Users FOREIGN KEY (UserId) REFERENCES Users(Id) ON DELETE CASCADE
                );`,
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_PasswordHistory_UserId_CreatedAt' AND object_id = OBJECT_ID('PasswordHistory')) CREATE INDEX IX_PasswordHistory_UserId_CreatedAt ON PasswordHistory (UserId, CreatedAt DESC);",

                // Patient Access Consents Table (Doctor Medical Record Access Permissions)
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'PatientAccessConsents')
                CREATE TABLE PatientAccessConsents (
                    Id INT IDENTITY(1,1) PRIMARY KEY,
                    PatientId UNIQUEIDENTIFIER NOT NULL,
                    DoctorId UNIQUEIDENTIFIER NOT NULL,
                    HospitalId INT NULL,
                    OrganizationId INT NULL,
                    Duration NVARCHAR(50) NOT NULL,
                    DurationMinutes INT NOT NULL DEFAULT 60,
                    Status NVARCHAR(50) NOT NULL DEFAULT 'PENDING',
                    RequestedAt DATETIME NOT NULL DEFAULT GETDATE(),
                    ApprovedAt DATETIME NULL,
                    ExpiresAt DATETIME NULL,
                    Notes NVARCHAR(500) NULL,
                    CreatedAt DATETIME DEFAULT GETDATE(),
                    UpdatedAt DATETIME DEFAULT GETDATE()
                );`,

                // Patient Profile Share Links (read-only web links for doctors not on Yira)
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'PatientProfileShareLinks')
                CREATE TABLE PatientProfileShareLinks (
                    Id INT IDENTITY(1,1) PRIMARY KEY,
                    PatientId UNIQUEIDENTIFIER NOT NULL,
                    CreatedByUserId UNIQUEIDENTIFIER NOT NULL,
                    TokenHash VARCHAR(64) NOT NULL,
                    Label NVARCHAR(120) NULL,
                    ExpiresAt DATETIME NOT NULL,
                    RevokedAt DATETIME NULL,
                    ViewCount INT NOT NULL DEFAULT 0,
                    LastViewedAt DATETIME NULL,
                    CreatedAt DATETIME NOT NULL DEFAULT GETDATE()
                );`,
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'UX_PatientProfileShareLinks_TokenHash' AND object_id = OBJECT_ID('PatientProfileShareLinks')) CREATE UNIQUE INDEX UX_PatientProfileShareLinks_TokenHash ON PatientProfileShareLinks (TokenHash);",
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_PatientProfileShareLinks_PatientId' AND object_id = OBJECT_ID('PatientProfileShareLinks')) CREATE INDEX IX_PatientProfileShareLinks_PatientId ON PatientProfileShareLinks (PatientId);",

                // My billing: bills patients add themselves
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'PatientManualBills')
                CREATE TABLE PatientManualBills (
                    Id INT IDENTITY(1,1) PRIMARY KEY,
                    PatientId UNIQUEIDENTIFIER NOT NULL,
                    CreatedByUserId UNIQUEIDENTIFIER NOT NULL,
                    Title NVARCHAR(150) NOT NULL,
                    ProviderName NVARCHAR(200) NULL,
                    Category VARCHAR(40) NOT NULL,
                    BillDate DATE NOT NULL,
                    BillNumber NVARCHAR(80) NULL,
                    TotalAmount DECIMAL(18,2) NOT NULL,
                    PaidAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
                    PaymentMode VARCHAR(40) NULL,
                    Notes NVARCHAR(1000) NULL,
                    FileUrl NVARCHAR(MAX) NULL,
                    FileName NVARCHAR(255) NULL,
                    IsDeleted BIT NOT NULL DEFAULT 0,
                    CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                    UpdatedAt DATETIME NULL
                );`,
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_PatientManualBills_PatientId' AND object_id = OBJECT_ID('PatientManualBills')) CREATE INDEX IX_PatientManualBills_PatientId ON PatientManualBills (PatientId, BillDate DESC);",

                // My policies: insurance policies and schemes patients add themselves
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'PatientPolicies')
                CREATE TABLE PatientPolicies (
                    Id INT IDENTITY(1,1) PRIMARY KEY,
                    PatientId UNIQUEIDENTIFIER NOT NULL,
                    CreatedByUserId UNIQUEIDENTIFIER NOT NULL,
                    PolicyType VARCHAR(40) NOT NULL,
                    Insurer NVARCHAR(200) NOT NULL,
                    PolicyName NVARCHAR(200) NULL,
                    PolicyNumber NVARCHAR(100) NOT NULL,
                    MemberId NVARCHAR(100) NULL,
                    SumInsured DECIMAL(18,2) NULL,
                    Premium DECIMAL(18,2) NULL,
                    StartDate DATE NULL,
                    EndDate DATE NULL,
                    TpaName NVARCHAR(200) NULL,
                    HelplineNumber NVARCHAR(40) NULL,
                    CoveredMembers NVARCHAR(500) NULL,
                    Notes NVARCHAR(1000) NULL,
                    FileUrl NVARCHAR(MAX) NULL,
                    FileName NVARCHAR(255) NULL,
                    IsDeleted BIT NOT NULL DEFAULT 0,
                    CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                    UpdatedAt DATETIME NULL
                );`,
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_PatientPolicies_PatientId' AND object_id = OBJECT_ID('PatientPolicies')) CREATE INDEX IX_PatientPolicies_PatientId ON PatientPolicies (PatientId);",

                // Lab tests: each hospital's list, and the tests doctors order
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'HospitalLabTests')
                CREATE TABLE HospitalLabTests (
                    Id INT IDENTITY(1,1) PRIMARY KEY,
                    HospitalId INT NOT NULL,
                    OrganizationId INT NULL,
                    TestName NVARCHAR(200) NOT NULL,
                    TestCode NVARCHAR(50) NULL,
                    Category NVARCHAR(100) NOT NULL,
                    SampleType NVARCHAR(100) NULL,
                    Price DECIMAL(18,2) NULL,
                    Preparation NVARCHAR(500) NULL,
                    IsActive BIT NOT NULL DEFAULT 1,
                    IsDeleted BIT NOT NULL DEFAULT 0,
                    CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                    UpdatedAt DATETIME NULL
                );`,
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_HospitalLabTests_Hospital') CREATE INDEX IX_HospitalLabTests_Hospital ON HospitalLabTests(HospitalId, IsDeleted, IsActive);",
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'PrescriptionLabTests')
                CREATE TABLE PrescriptionLabTests (
                    Id INT IDENTITY(1,1) PRIMARY KEY,
                    PrescriptionId UNIQUEIDENTIFIER NOT NULL,
                    HospitalLabTestId INT NULL,
                    TestName NVARCHAR(200) NOT NULL,
                    Category NVARCHAR(100) NULL,
                    Priority NVARCHAR(20) NOT NULL DEFAULT 'Routine',
                    Instructions NVARCHAR(500) NULL,
                    CreatedAt DATETIME NOT NULL DEFAULT GETDATE()
                );`,
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_PrescriptionLabTests_Prescription') CREATE INDEX IX_PrescriptionLabTests_Prescription ON PrescriptionLabTests(PrescriptionId);",

                // Lab packages sold in the patient app, the hospitals offering them, their orders and payments
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'LabPackages')
                CREATE TABLE LabPackages (
                    Id INT IDENTITY(1,1) PRIMARY KEY,
                    Name NVARCHAR(200) NOT NULL,
                    Description NVARCHAR(MAX) NULL,
                    TestsIncluded NVARCHAR(MAX) NULL,
                    SampleType NVARCHAR(100) NULL,
                    Preparation NVARCHAR(500) NULL,
                    ReportTurnaround NVARCHAR(100) NULL,
                    Mrp DECIMAL(18,2) NULL,
                    Price DECIMAL(18,2) NOT NULL DEFAULT 0,
                    GstPercentage DECIMAL(5,2) NOT NULL DEFAULT 0,
                    GstAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
                    TotalAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
                    ShowInMobileApp BIT NOT NULL DEFAULT 1,
                    Pincodes NVARCHAR(MAX) NULL,
                    IsActive BIT NOT NULL DEFAULT 1,
                    IsDeleted BIT NOT NULL DEFAULT 0,
                    CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                    CreatedBy UNIQUEIDENTIFIER NULL,
                    UpdatedAt DATETIME NULL,
                    UpdatedBy UNIQUEIDENTIFIER NULL
                );`,
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'LabPackageHospitals')
                CREATE TABLE LabPackageHospitals (
                    Id INT IDENTITY(1,1) PRIMARY KEY,
                    LabPackageId INT NOT NULL,
                    HospitalId INT NOT NULL,
                    CreatedAt DATETIME NOT NULL DEFAULT GETDATE()
                );`,
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_LabPackageHospitals_Package' AND object_id = OBJECT_ID('LabPackageHospitals')) CREATE INDEX IX_LabPackageHospitals_Package ON LabPackageHospitals(LabPackageId, HospitalId);",
                "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('LabPackages') AND name = 'Benefits') ALTER TABLE LabPackages ADD Benefits NVARCHAR(MAX) NULL;",
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'LabPackageOrders')
                CREATE TABLE LabPackageOrders (
                    Id UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
                    OrderNumber NVARCHAR(50) NOT NULL,
                    LabPackageId INT NOT NULL,
                    PackageName NVARCHAR(200) NOT NULL,
                    TestsIncluded NVARCHAR(MAX) NULL,
                    Price DECIMAL(18,2) NOT NULL DEFAULT 0,
                    GstPercentage DECIMAL(5,2) NOT NULL DEFAULT 0,
                    GstAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
                    TotalAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
                    PatientId UNIQUEIDENTIFIER NOT NULL,
                    HospitalId INT NOT NULL,
                    OrganizationId INT NULL,
                    Pincode VARCHAR(10) NULL,
                    PreferredDate DATE NULL,
                    Notes NVARCHAR(500) NULL,
                    Status VARCHAR(30) NOT NULL DEFAULT 'PaymentPending',
                    ReportUrl NVARCHAR(MAX) NULL,
                    ReportFileName NVARCHAR(255) NULL,
                    ReportUploadedAt DATETIME NULL,
                    ReportUploadedBy UNIQUEIDENTIFIER NULL,
                    CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                    UpdatedAt DATETIME NULL,
                    UpdatedBy UNIQUEIDENTIFIER NULL
                );`,
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_LabPackageOrders_Hospital' AND object_id = OBJECT_ID('LabPackageOrders')) CREATE INDEX IX_LabPackageOrders_Hospital ON LabPackageOrders(HospitalId, Status, CreatedAt DESC);",
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_LabPackageOrders_Patient' AND object_id = OBJECT_ID('LabPackageOrders')) CREATE INDEX IX_LabPackageOrders_Patient ON LabPackageOrders(PatientId, CreatedAt DESC);",
                // Visit slot of a lab package order, and the hospital's slot timings (Lab Package Orders → Settings)
                "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('LabPackageOrders') AND name = 'SlotStart') ALTER TABLE LabPackageOrders ADD SlotStart VARCHAR(5) NULL;",
                "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('LabPackageOrders') AND name = 'SlotEnd') ALTER TABLE LabPackageOrders ADD SlotEnd VARCHAR(5) NULL;",
                "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('LabPackageOrders') AND name = 'SlotUpdatedAt') ALTER TABLE LabPackageOrders ADD SlotUpdatedAt DATETIME NULL;",
                // The lab report's copy in the patient's documents
                "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('LabPackageOrders') AND name = 'MedicalDocumentId') ALTER TABLE LabPackageOrders ADD MedicalDocumentId BIGINT NULL;",
                "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('LabPackageOrders') AND name = 'RescheduleCount') ALTER TABLE LabPackageOrders ADD RescheduleCount INT NOT NULL CONSTRAINT DF_LabPackageOrders_RescheduleCount DEFAULT 0;",
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'LabSlotTimings')
                CREATE TABLE LabSlotTimings (
                    Id INT IDENTITY(1,1) PRIMARY KEY,
                    HospitalId INT NOT NULL,
                    StartTime VARCHAR(5) NOT NULL,
                    EndTime VARCHAR(5) NOT NULL,
                    IsActive BIT NOT NULL DEFAULT 1,
                    CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                    CreatedBy UNIQUEIDENTIFIER NULL
                );`,
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_LabSlotTimings_Hospital' AND object_id = OBJECT_ID('LabSlotTimings')) CREATE INDEX IX_LabSlotTimings_Hospital ON LabSlotTimings(HospitalId, StartTime);",
                // What the patient app offers per hospital (Lab Packages → Settings); no row = defaults
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'LabPackageSettings')
                CREATE TABLE LabPackageSettings (
                    HospitalId INT NOT NULL PRIMARY KEY,
                    PatientSlots BIT NOT NULL DEFAULT 1,
                    PatientReschedule BIT NOT NULL DEFAULT 1,
                    CollectAddress BIT NOT NULL DEFAULT 0,
                    UpdatedAt DATETIME NULL,
                    UpdatedBy UNIQUEIDENTIFIER NULL
                );`,
                "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('LabPackageOrders') AND name = 'CollectionAddress') ALTER TABLE LabPackageOrders ADD CollectionAddress NVARCHAR(MAX) NULL;",
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'LabPackagePayments')
                CREATE TABLE LabPackagePayments (
                    Id UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
                    LabPackageOrderId UNIQUEIDENTIFIER NOT NULL,
                    HospitalId INT NOT NULL,
                    TransactionId NVARCHAR(100) NOT NULL,
                    GatewayOrderId NVARCHAR(200) NULL,
                    GatewayPaymentId NVARCHAR(200) NULL,
                    GatewaySignature NVARCHAR(MAX) NULL,
                    Amount DECIMAL(18,2) NOT NULL,
                    Currency VARCHAR(10) NOT NULL DEFAULT 'INR',
                    Method VARCHAR(50) NULL,
                    Status VARCHAR(20) NOT NULL DEFAULT 'Pending',
                    FailureReason NVARCHAR(500) NULL,
                    CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                    UpdatedAt DATETIME NULL
                );`,
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_LabPackagePayments_Order' AND object_id = OBJECT_ID('LabPackagePayments')) CREATE INDEX IX_LabPackagePayments_Order ON LabPackagePayments(LabPackageOrderId);",
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_LabPackagePayments_GatewayOrder' AND object_id = OBJECT_ID('LabPackagePayments')) CREATE INDEX IX_LabPackagePayments_GatewayOrder ON LabPackagePayments(GatewayOrderId);",

                // India Post pincode directory (loaded with `npm run import-pincodes`) for adding pincodes by state/district
                `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'PincodeDirectory')
                CREATE TABLE PincodeDirectory (
                    Id INT IDENTITY(1,1) PRIMARY KEY,
                    Pincode VARCHAR(6) NOT NULL,
                    OfficeName NVARCHAR(200) NOT NULL,
                    OfficeType VARCHAR(30) NULL,
                    Delivery VARCHAR(30) NULL,
                    District NVARCHAR(100) NOT NULL,
                    State NVARCHAR(100) NOT NULL
                );`,
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_PincodeDirectory_StateDistrict' AND object_id = OBJECT_ID('PincodeDirectory')) CREATE INDEX IX_PincodeDirectory_StateDistrict ON PincodeDirectory(State, District, Pincode);",
                "IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_PincodeDirectory_Pincode' AND object_id = OBJECT_ID('PincodeDirectory')) CREATE INDEX IX_PincodeDirectory_Pincode ON PincodeDirectory(Pincode);",
                "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('PincodeDirectory') AND name = 'Source') ALTER TABLE PincodeDirectory ADD Source VARCHAR(20) NULL;",

                // Seed default AppVersions if not existing
                `IF NOT EXISTS (SELECT * FROM AppVersions WHERE Platform = 'android')
                INSERT INTO AppVersions (Platform, Version, MinVersion, ForceUpdate, Url, IsLatest, IsDeleted, CreatedAt, Maintenance, Logout)
                VALUES ('android', '1.0.0', '1.0.0', 0, 'https://play.google.com/store/apps/details?id=ai.yira.clinicx', 1, 0, GETDATE(), 0, 0);`,

                `IF NOT EXISTS (SELECT * FROM AppVersions WHERE Platform = 'ios')
                INSERT INTO AppVersions (Platform, Version, MinVersion, ForceUpdate, Url, IsLatest, IsDeleted, CreatedAt, Maintenance, Logout)
                VALUES ('ios', '1.0.0', '1.0.0', 0, 'https://apps.apple.com/app/yira-clinx/id6741477759', 1, 0, GETDATE(), 0, 0);`
            ];

            for (const query of queries) {
                await AppDataSource.query(query);
            }
            console.log("APILog indexes guaranteed.");
        } catch (error) {
            console.error("Failed to ensure log indexes:", error);
        }
    }

    /**
     * One live role row per (user, role, organization, hospital), and any number of deleted ones.
     * Front Desk removes a patient from a hospital by marking their Patient row IsDeleted (a soft
     * delete that keeps who removed them and when); the old key (UQ_UserRoles) counted deleted rows
     * too, so booking, Scan and Share, the mobile app or registration could never add that patient
     * back. The new index is built before the old key goes, so the four columns are never unguarded.
     * A failure is logged and startup goes on: removal still works, and restore falls back to
     * reviving the removed row while the old key stands.
     */
    static async ensureUserRolesSoftDeleteKey() {
        try {
            for (const statement of USER_ROLES_SOFT_DELETE_KEY) {
                await AppDataSource.query(statement);
            }
            console.log("UserRoles: unique key covers live rows only (UX_UserRoles_Active).");
        } catch (error: any) {
            console.error("UserRoles soft-delete key failed:", error?.message);
        }
    }

    /**
     * ABDM (ABHA) schema. The User and PatientRegistration entities map these columns, so a failure
     * here stops startup rather than leaving every patient query broken.
     */
    static async ensureAbdmSchema() {
        const statements = [
            // ABHA number and preferred ABHA address beside the patient's other identifiers
            "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('Users') AND name = 'AbhaNumber') ALTER TABLE Users ADD AbhaNumber VARCHAR(17) NULL;",
            "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('Users') AND name = 'AbhaAddress') ALTER TABLE Users ADD AbhaAddress VARCHAR(100) NULL;",
            "IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('Users') AND name = 'AbhaLinkedAt') ALTER TABLE Users ADD AbhaLinkedAt DATETIME NULL;",

            // The person has come through ABHA somewhere (verified at a desk, or shared by Scan and Share).
            // Added with a one-time backfill: every ABHA linked before the column existed came through that step.
            `IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('Users') AND name = 'RegisteredViaAbha')
            BEGIN
                ALTER TABLE Users ADD RegisteredViaAbha BIT NOT NULL CONSTRAINT DF_Users_RegisteredViaAbha DEFAULT 0;
                EXEC('UPDATE Users SET RegisteredViaAbha = 1 WHERE AbhaNumber IS NOT NULL');
            END`,

            // Registered through ABHA at this hospital: what a hospital's "From ABHA" patient filter reads.
            `IF NOT EXISTS (SELECT * FROM sys.columns WHERE object_id = OBJECT_ID('PatientRegistrations') AND name = 'RegisteredViaAbha')
            BEGIN
                ALTER TABLE PatientRegistrations ADD RegisteredViaAbha BIT NOT NULL CONSTRAINT DF_PatientRegistrations_RegisteredViaAbha DEFAULT 0;
                EXEC('UPDATE pr SET RegisteredViaAbha = 1 FROM PatientRegistrations pr INNER JOIN Users u ON u.Id = pr.UserId WHERE u.AbhaNumber IS NOT NULL');
            END`,

            // One ABHA number links to one patient record
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'UX_Users_AbhaNumber' AND object_id = OBJECT_ID('Users'))
            EXEC('CREATE UNIQUE NONCLUSTERED INDEX UX_Users_AbhaNumber ON Users (AbhaNumber) WHERE AbhaNumber IS NOT NULL AND IsDeleted = 0');`,

            // Every ABHA address a patient holds: one ABHA number can carry several, and an address
            // without a number (non-KYC) has only this. Lower case; one patient per address.
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'UserAbhaAddresses')
            CREATE TABLE UserAbhaAddresses (
                Id INT IDENTITY(1,1) PRIMARY KEY,
                UserId UNIQUEIDENTIFIER NOT NULL,
                AbhaAddress VARCHAR(100) NOT NULL,
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE()
            );`,
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'UX_UserAbhaAddresses_Address' AND object_id = OBJECT_ID('UserAbhaAddresses'))
            CREATE UNIQUE INDEX UX_UserAbhaAddresses_Address ON UserAbhaAddresses (AbhaAddress);`,
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_UserAbhaAddresses_User' AND object_id = OBJECT_ID('UserAbhaAddresses'))
            CREATE INDEX IX_UserAbhaAddresses_User ON UserAbhaAddresses (UserId);`,
            // The address each patient already holds, once per address (the latest link wins a tie)
            `INSERT INTO UserAbhaAddresses (UserId, AbhaAddress)
            SELECT ranked.Id, ranked.Address FROM (
                SELECT u.Id, LOWER(u.AbhaAddress) AS Address,
                       ROW_NUMBER() OVER (PARTITION BY LOWER(u.AbhaAddress) ORDER BY u.AbhaLinkedAt DESC) AS Rank
                FROM Users u WHERE u.IsDeleted = 0 AND u.AbhaAddress IS NOT NULL AND u.AbhaAddress <> ''
            ) ranked
            WHERE ranked.Rank = 1 AND NOT EXISTS (SELECT 1 FROM UserAbhaAddresses a WHERE a.AbhaAddress = ranked.Address);`,

            // Who agreed to ABHA creation, who confirmed it at the desk, and when (no Aadhaar is stored)
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'AbhaConsents')
            CREATE TABLE AbhaConsents (
                Id INT IDENTITY(1,1) PRIMARY KEY,
                ConsentCode VARCHAR(50) NOT NULL,
                ConsentVersion VARCHAR(10) NOT NULL,
                Declarations NVARCHAR(MAX) NOT NULL,
                StaffUserId UNIQUEIDENTIFIER NOT NULL,
                StaffName NVARCHAR(200) NULL,
                BeneficiaryName NVARCHAR(200) NULL,
                HospitalId INT NULL,
                OrganizationId INT NULL,
                TxnId VARCHAR(64) NULL,
                AbhaNumber VARCHAR(17) NULL,
                PatientUserId UNIQUEIDENTIFIER NULL,
                AgreedAt DATETIME NOT NULL,
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE()
            );`,

            // Scan and Share: each profile a patient shared at a counter, and the queue token sent back
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'AbhaProfileShares')
            CREATE TABLE AbhaProfileShares (
                Id INT IDENTITY(1,1) PRIMARY KEY,
                RequestId VARCHAR(64) NOT NULL,
                HipId VARCHAR(50) NOT NULL,
                CounterId VARCHAR(20) NOT NULL,
                AbhaNumber VARCHAR(17) NULL,
                AbhaAddress VARCHAR(100) NOT NULL,
                PatientName NVARCHAR(200) NULL,
                UserId UNIQUEIDENTIFIER NULL,
                HospitalId INT NULL,
                TokenNumber VARCHAR(20) NULL,
                ExpiresAt DATETIME NULL,
                Status VARCHAR(20) NOT NULL,
                MatchType VARCHAR(20) NULL,
                Error NVARCHAR(500) NULL,
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                UpdatedAt DATETIME NULL
            );`,
            // A share ABDM retries is processed once
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'UX_AbhaProfileShares_RequestId' AND object_id = OBJECT_ID('AbhaProfileShares'))
            CREATE UNIQUE INDEX UX_AbhaProfileShares_RequestId ON AbhaProfileShares (RequestId);`,
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_AbhaProfileShares_Queue' AND object_id = OBJECT_ID('AbhaProfileShares'))
            CREATE INDEX IX_AbhaProfileShares_Queue ON AbhaProfileShares (HospitalId, CounterId, CreatedAt DESC);`,

            // ABDM M2: each call ABDM answers on a callback, and each request ABDM makes of the HIP
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'AbdmExchanges')
            CREATE TABLE AbdmExchanges (
                Id INT IDENTITY(1,1) PRIMARY KEY,
                Direction VARCHAR(10) NOT NULL,
                RequestId VARCHAR(64) NOT NULL,
                Operation VARCHAR(200) NOT NULL,
                HipId VARCHAR(50) NULL,
                State VARCHAR(20) NOT NULL,
                HttpStatus INT NULL,
                ErrorCode VARCHAR(30) NULL,
                ErrorMessage NVARCHAR(500) NULL,
                CallbackPath VARCHAR(200) NULL,
                CallbackRequestId VARCHAR(64) NULL,
                CallbackHeaders NVARCHAR(1000) NULL,
                CallbackBody NVARCHAR(MAX) NULL,
                CallbackAt DATETIME NULL,
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                UpdatedAt DATETIME NULL,
                CONSTRAINT UX_AbdmExchanges_Direction_RequestId UNIQUE (Direction, RequestId)
            );`,

            // ABDM ImmunizationRecord: vaccines given to a patient
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'PatientImmunizations')
            CREATE TABLE PatientImmunizations (
                Id INT IDENTITY(1,1) PRIMARY KEY,
                PatientId UNIQUEIDENTIFIER NOT NULL,
                HospitalId INT NOT NULL,
                OrganizationId INT NULL,
                AppointmentId INT NULL,
                DoctorId UNIQUEIDENTIFIER NULL,
                VaccineName NVARCHAR(200) NOT NULL,
                VaccineConceptId VARCHAR(30) NULL,
                DoseNumber INT NULL,
                AdministeredOn DATE NOT NULL,
                LotNumber NVARCHAR(50) NULL,
                Manufacturer NVARCHAR(200) NULL,
                Route NVARCHAR(50) NULL,
                Site NVARCHAR(50) NULL,
                NextDueDate DATE NULL,
                Notes NVARCHAR(1000) NULL,
                CertificateDocumentId INT NULL,
                IsDeleted BIT NOT NULL DEFAULT 0,
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                CreatedBy NVARCHAR(100) NULL,
                UpdatedAt DATETIME NULL,
                UpdatedBy NVARCHAR(100) NULL
            );`,
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_PatientImmunizations_Patient' AND object_id = OBJECT_ID('PatientImmunizations'))
            CREATE INDEX IX_PatientImmunizations_Patient ON PatientImmunizations (PatientId, HospitalId);`,

            // ABDM DischargeSummary: a hospital stay written up at discharge
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'DischargeSummaries')
            CREATE TABLE DischargeSummaries (
                Id INT IDENTITY(1,1) PRIMARY KEY,
                PatientId UNIQUEIDENTIFIER NOT NULL,
                HospitalId INT NOT NULL,
                OrganizationId INT NULL,
                DoctorId UNIQUEIDENTIFIER NOT NULL,
                AdmittedAt DATETIME NOT NULL,
                DischargedAt DATETIME NOT NULL,
                ChiefComplaints NVARCHAR(MAX) NULL,
                Diagnoses NVARCHAR(MAX) NULL,
                MedicalHistory NVARCHAR(MAX) NULL,
                ExaminationFindings NVARCHAR(MAX) NULL,
                Procedures NVARCHAR(MAX) NULL,
                Allergies NVARCHAR(1000) NULL,
                Investigations NVARCHAR(MAX) NULL,
                PrescriptionId UNIQUEIDENTIFIER NULL,
                CarePlan NVARCHAR(MAX) NULL,
                FollowUpDate DATETIME NULL,
                Disposition NVARCHAR(200) NULL,
                DocumentId INT NULL,
                Status VARCHAR(20) NOT NULL DEFAULT 'Draft',
                IsDeleted BIT NOT NULL DEFAULT 0,
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                CreatedBy NVARCHAR(100) NULL,
                UpdatedAt DATETIME NULL,
                UpdatedBy NVARCHAR(100) NULL
            );`,
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_DischargeSummaries_Patient' AND object_id = OBJECT_ID('DischargeSummaries'))
            CREATE INDEX IX_DischargeSummaries_Patient ON DischargeSummaries (PatientId, HospitalId);`,

            // ABDM M2: a patient's link token at this HIP, reused for its validity (about six months)
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'AbdmLinkTokens')
            CREATE TABLE AbdmLinkTokens (
                Id INT IDENTITY(1,1) PRIMARY KEY,
                PatientUserId UNIQUEIDENTIFIER NOT NULL,
                HipId VARCHAR(50) NOT NULL,
                AbhaAddress VARCHAR(100) NOT NULL,
                LinkToken NVARCHAR(MAX) NOT NULL,
                ExpiresAt DATETIME NOT NULL,
                RequestId VARCHAR(64) NULL,
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE()
            );`,
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_AbdmLinkTokens_Patient' AND object_id = OBJECT_ID('AbdmLinkTokens'))
            CREATE INDEX IX_AbdmLinkTokens_Patient ON AbdmLinkTokens (PatientUserId, HipId, ExpiresAt DESC);`,

            // ABDM M2: care contexts (a visit, a discharge, an immunization or a vitals check) and their link state
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'AbdmCareContexts')
            CREATE TABLE AbdmCareContexts (
                Id INT IDENTITY(1,1) PRIMARY KEY,
                HipId VARCHAR(50) NOT NULL,
                ReferenceNumber VARCHAR(100) NOT NULL,
                PatientUserId UNIQUEIDENTIFIER NOT NULL,
                HospitalId INT NOT NULL,
                Kind VARCHAR(20) NOT NULL,
                SourceId VARCHAR(64) NOT NULL,
                RecordDate DATETIME NOT NULL,
                Display NVARCHAR(200) NOT NULL,
                HiTypes VARCHAR(400) NOT NULL,
                LinkStatus VARCHAR(20) NOT NULL DEFAULT 'not-linked',
                LinkedVia VARCHAR(10) NULL,
                LinkedAbhaAddress VARCHAR(100) NULL,
                LinkRequestId VARCHAR(64) NULL,
                LinkedAt DATETIME NULL,
                NotifiedHiTypes VARCHAR(400) NULL,
                LastError NVARCHAR(500) NULL,
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                UpdatedAt DATETIME NULL,
                CONSTRAINT UX_AbdmCareContexts_Reference UNIQUE (HipId, ReferenceNumber)
            );`,
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_AbdmCareContexts_Patient' AND object_id = OBJECT_ID('AbdmCareContexts'))
            CREATE INDEX IX_AbdmCareContexts_Patient ON AbdmCareContexts (PatientUserId, HipId);`,

            // ABDM M2: a link the patient started from their PHR app, waiting on the OTP we sent
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'AbdmLinkRequests')
            CREATE TABLE AbdmLinkRequests (
                Id INT IDENTITY(1,1) PRIMARY KEY,
                LinkRefNumber VARCHAR(64) NOT NULL,
                TransactionId VARCHAR(64) NOT NULL,
                HipId VARCHAR(50) NOT NULL,
                PatientUserId UNIQUEIDENTIFIER NOT NULL,
                AbhaAddress VARCHAR(100) NOT NULL,
                CareContextRefs NVARCHAR(MAX) NOT NULL,
                OtpHash VARCHAR(128) NOT NULL,
                OtpExpiresAt DATETIME NOT NULL,
                Attempts INT NOT NULL DEFAULT 0,
                Status VARCHAR(20) NOT NULL DEFAULT 'pending',
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                UpdatedAt DATETIME NULL,
                CONSTRAINT UX_AbdmLinkRequests_Ref UNIQUE (LinkRefNumber)
            );`,

            // ABDM M2: consent artefacts this HIP was notified of
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'AbdmConsents')
            CREATE TABLE AbdmConsents (
                Id INT IDENTITY(1,1) PRIMARY KEY,
                ConsentId VARCHAR(64) NOT NULL,
                HipId VARCHAR(50) NOT NULL,
                Status VARCHAR(20) NOT NULL,
                PatientAbhaAddress VARCHAR(100) NULL,
                HiuId VARCHAR(100) NULL,
                HiTypes NVARCHAR(400) NULL,
                CareContexts NVARCHAR(MAX) NULL,
                DateFrom DATETIME NULL,
                DateTo DATETIME NULL,
                DataEraseAt DATETIME NULL,
                Purpose VARCHAR(20) NULL,
                Artefact NVARCHAR(MAX) NULL,
                Signature NVARCHAR(MAX) NULL,
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                UpdatedAt DATETIME NULL,
                CONSTRAINT UX_AbdmConsents_ConsentId UNIQUE (ConsentId)
            );`,

            // ABDM M2: each health information request and what was pushed for it
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'AbdmDataTransfers')
            CREATE TABLE AbdmDataTransfers (
                Id INT IDENTITY(1,1) PRIMARY KEY,
                TransactionId VARCHAR(64) NOT NULL,
                ConsentId VARCHAR(64) NOT NULL,
                HipId VARCHAR(50) NOT NULL,
                RequestId VARCHAR(64) NOT NULL,
                DataPushUrl NVARCHAR(500) NULL,
                Status VARCHAR(20) NOT NULL,
                Results NVARCHAR(MAX) NULL,
                Error NVARCHAR(500) NULL,
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                CompletedAt DATETIME NULL,
                CONSTRAINT UX_AbdmDataTransfers_Transaction UNIQUE (TransactionId)
            );`,

            // Lab and imaging reports entered at the clinic: what ABDM shares as a DiagnosticReport once Final
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'DiagnosticReports')
            CREATE TABLE DiagnosticReports (
                Id INT IDENTITY(1,1) PRIMARY KEY,
                PatientId UNIQUEIDENTIFIER NOT NULL,
                HospitalId INT NOT NULL,
                OrganizationId INT NULL,
                AppointmentId INT NULL,
                DoctorId UNIQUEIDENTIFIER NULL,
                Category VARCHAR(20) NOT NULL,
                TestName NVARCHAR(200) NOT NULL,
                TestConceptId VARCHAR(20) NULL,
                SpecimenType NVARCHAR(100) NULL,
                SpecimenConceptId VARCHAR(20) NULL,
                CollectedAt DATETIME NULL,
                IssuedAt DATETIME NOT NULL,
                PerformedBy NVARCHAR(200) NULL,
                Results NVARCHAR(MAX) NULL,
                Conclusion NVARCHAR(MAX) NULL,
                ConclusionCodes NVARCHAR(MAX) NULL,
                DocumentId INT NULL,
                Status VARCHAR(20) NOT NULL DEFAULT 'Draft',
                IsDeleted BIT NOT NULL DEFAULT 0,
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                CreatedBy NVARCHAR(100) NULL,
                UpdatedAt DATETIME NULL,
                UpdatedBy NVARCHAR(100) NULL
            );`,
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_DiagnosticReports_Patient' AND object_id = OBJECT_ID('DiagnosticReports'))
            CREATE INDEX IX_DiagnosticReports_Patient ON DiagnosticReports (PatientId, HospitalId);`,

            // Wellness checks recorded at the clinic: what ABDM shares as a WellnessRecord
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'WellnessRecords')
            CREATE TABLE WellnessRecords (
                Id INT IDENTITY(1,1) PRIMARY KEY,
                PatientId UNIQUEIDENTIFIER NOT NULL,
                HospitalId INT NOT NULL,
                OrganizationId INT NULL,
                AppointmentId INT NULL,
                RecordedById UNIQUEIDENTIFIER NULL,
                RecordedAt DATETIME NOT NULL,
                Systolic INT NULL,
                Diastolic INT NULL,
                HeartRate INT NULL,
                RespiratoryRate INT NULL,
                TemperatureC DECIMAL(4,1) NULL,
                SpO2 INT NULL,
                HeightCm DECIMAL(5,1) NULL,
                WeightKg DECIMAL(5,1) NULL,
                Steps INT NULL,
                CaloriesBurned INT NULL,
                SleepHours DECIMAL(4,1) NULL,
                BloodGlucose DECIMAL(5,1) NULL,
                FluidIntakeLitres DECIMAL(4,1) NULL,
                Notes NVARCHAR(1000) NULL,
                IsDeleted BIT NOT NULL DEFAULT 0,
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                CreatedBy NVARCHAR(100) NULL,
                UpdatedAt DATETIME NULL,
                UpdatedBy NVARCHAR(100) NULL
            );`,
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_WellnessRecords_Patient' AND object_id = OBJECT_ID('WellnessRecords'))
            CREATE INDEX IX_WellnessRecords_Patient ON WellnessRecords (PatientId, HospitalId);`,

            // ABDM per tenant: the HFR facility each hospital acts as (HIP id), its name as patients
            // see it, and the HIP id its Scan and Share counters use when that is not the HFR id (a
            // hospital with no HFR id yet can still run Scan and Share)
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'AbdmFacilities')
            CREATE TABLE AbdmFacilities (
                HospitalId INT NOT NULL PRIMARY KEY,
                HipId VARCHAR(50) NULL,
                HipName NVARCHAR(100) NULL,
                ScanShareHipId VARCHAR(50) NULL,
                AutoLink BIT NOT NULL DEFAULT 0,
                IsActive BIT NOT NULL DEFAULT 1,
                CreatedAt DATETIME NOT NULL DEFAULT GETDATE(),
                UpdatedAt DATETIME NULL,
                UpdatedBy UNIQUEIDENTIFIER NULL
            );`,
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'UX_AbdmFacilities_HipId' AND object_id = OBJECT_ID('AbdmFacilities'))
            EXEC('CREATE UNIQUE NONCLUSTERED INDEX UX_AbdmFacilities_HipId ON AbdmFacilities (HipId) WHERE HipId IS NOT NULL');`,
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'UX_AbdmFacilities_ScanShareHipId' AND object_id = OBJECT_ID('AbdmFacilities'))
            EXEC('CREATE UNIQUE NONCLUSTERED INDEX UX_AbdmFacilities_ScanShareHipId ON AbdmFacilities (ScanShareHipId) WHERE ScanShareHipId IS NOT NULL');`,
            // The HFR facility id the hospital requests records as (M3, X-HIU-ID) when it is not the
            // HIP id; NULL means the HIP id. One HIU id serves one hospital.
            "IF COL_LENGTH('dbo.AbdmFacilities', 'HiuId') IS NULL ALTER TABLE AbdmFacilities ADD HiuId VARCHAR(20) NULL;",
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'UX_AbdmFacilities_HiuId' AND object_id = OBJECT_ID('AbdmFacilities'))
            EXEC('CREATE UNIQUE NONCLUSTERED INDEX UX_AbdmFacilities_HiuId ON AbdmFacilities (HiuId) WHERE HiuId IS NOT NULL');`,

            // ABDM for the whole deployment (one client id, one bridge): the bridge URL ABDM should
            // call back on, and the ABDM client ids allowed to call our callbacks
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'AbdmSettings')
            CREATE TABLE AbdmSettings (
                Name VARCHAR(50) NOT NULL PRIMARY KEY,
                Value NVARCHAR(500) NOT NULL,
                UpdatedAt DATETIME NOT NULL DEFAULT GETDATE()
            );`,

            // Every version of the PDF each shared record carries, kept in the private blob container
            // (record-pdf-archive.ts): one row per distinct PDF of a record (Sha1), newest by CreatedAt.
            // RecordKey is the record's bundle id within its care context.
            `IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'AbdmRecordPdfs')
            CREATE TABLE AbdmRecordPdfs (
                Id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
                HospitalId INT NOT NULL,
                PatientUserId NVARCHAR(64) NOT NULL,
                CareContextReference NVARCHAR(64) NOT NULL,
                HiType VARCHAR(40) NOT NULL,
                RecordKey VARCHAR(64) NOT NULL,
                Source VARCHAR(16) NOT NULL,
                Sha1 CHAR(40) NOT NULL,
                Bytes INT NOT NULL,
                BlobUrl NVARCHAR(1024) NOT NULL,
                CreatedAt DATETIME2 NOT NULL
            );`,
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'UX_AbdmRecordPdfs_Version' AND object_id = OBJECT_ID('AbdmRecordPdfs'))
            CREATE UNIQUE INDEX UX_AbdmRecordPdfs_Version ON AbdmRecordPdfs (HospitalId, CareContextReference, RecordKey, Sha1);`,
            `IF NOT EXISTS (SELECT * FROM sys.indexes WHERE name = 'IX_AbdmRecordPdfs_Patient' AND object_id = OBJECT_ID('AbdmRecordPdfs'))
            CREATE INDEX IX_AbdmRecordPdfs_Patient ON AbdmRecordPdfs (PatientUserId, CreatedAt);`,
        ];

        for (const statement of statements) {
            try {
                await AppDataSource.query(statement);
            } catch (error: any) {
                throw new Error(`ABDM schema migration failed (${statement.trim().split("\n")[0]!.slice(0, 120)}): ${error?.message}`);
            }
        }
        console.log("ABDM schema guaranteed.");
    }

    /**
     * ABDM Milestone 3 (ClinicX as a Health Information User): the five AbdmHiu* tables, their
     * indexes, the HIU id of requests raised before it was per hospital (from ABDM_HIU_ID, only
     * where none is stored), the "ABDM Record Request" menu for the roles in ABDM_HIU_ROLE_NAMES
     * (plan section 5, decision D9) and the "ABDM Facilities" menu for system admins. Idempotent: a table is created when missing, then every column is
     * added behind its own COL_LENGTH guard, so a table created by an earlier version gains later
     * columns. Fails startup on error, like ensureAbdmSchema(). Never drops or alters an existing column
     * (AbdmHiuRecords.Content's conversion to VARCHAR is run-hiu-content-migration.ts; startup only warns).
     */
    static async ensureAbdmHiuSchema() {
        const run = async (statement: string, params: unknown[] = []) => {
            try {
                return await AppDataSource.query(statement, params);
            } catch (error: any) {
                throw new Error(`ABDM HIU schema migration failed (${statement.trim().split("\n")[0]!.slice(0, 120)}): ${error?.message}`);
            }
        };

        for (const table of ABDM_HIU_TABLES) {
            const columns = table.columns.map(([name, definition]) => `${name} ${definition}`).join(",\n                ");
            await run(`IF OBJECT_ID(N'dbo.${table.name}', N'U') IS NULL
            CREATE TABLE dbo.${table.name} (
                Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_${table.name} PRIMARY KEY,
                ${columns}
            );`);
            // One batch of column guards, then (once those columns exist) one batch of index guards,
            // so startup makes a handful of round trips rather than one per column.
            await run(table.columns
                .map(([name, definition]) => `IF COL_LENGTH('dbo.${table.name}', '${name}') IS NULL ALTER TABLE dbo.${table.name} ADD ${name} ${definition};`)
                .join("\n"));
            await run(table.indexes
                .map((index) => `IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = '${index.name}' AND object_id = OBJECT_ID('dbo.${table.name}'))
            CREATE ${index.unique ? "UNIQUE " : ""}NONCLUSTERED INDEX ${index.name} ON dbo.${table.name} (${index.on})${index.where ? ` WHERE ${index.where}` : ""};`)
                .join("\n"));
        }

        // A records table made while Content was NVARCHAR(MAX) keeps it: converting rewrites every
        // record, so it is run on purpose (run-hiu-content-migration.ts), never at startup.
        const content = await readContentState(run);
        if (content.contentType === "nvarchar" || content.pendingType) {
            console.warn(`ABDM HIU: AbdmHiuRecords.Content is ${content.contentType}${content.pendingType ? ` (a conversion to ${content.pendingType} is unfinished)` : ""}; convert it with: npx tsx run-hiu-content-migration.ts up`);
        }

        // Requests raised before HIU ids were per hospital carry none: they were raised as the one
        // ABDM_HIU_ID of the time, so they keep it and their callbacks still match. Rows that have
        // an id are never touched; with ABDM_HIU_ID unset (or unusable) nothing is filled in.
        const legacyHiuId = abdmConfig.hiuId;
        if (/^[A-Za-z0-9_-]{1,20}$/.test(legacyHiuId)) {
            const filled = await run(`UPDATE dbo.AbdmHiuConsentRequests SET HiuId = @0 OUTPUT inserted.Id WHERE HiuId IS NULL;`, [legacyHiuId]);
            if (Array.isArray(filled) && filled.length) console.log(`ABDM HIU: ${filled.length} earlier record requests given HIU id ${legacyHiuId} (ABDM_HIU_ID).`);
        } else if (legacyHiuId) {
            console.warn("ABDM HIU: ABDM_HIU_ID is not a usable HIU id; earlier record requests keep no HIU id.");
        }

        // The sidebar items (D9). A high OrderNo keeps each last, so it never becomes a landing page.
        await seedMenu(run, ABDM_HIU_MENU, abdmConfig.hiuRoleNames, "ABDM_HIU_ROLE_NAMES");
        // The system admins' screen that sets each hospital up as an ABDM facility (HIP and HIU ids).
        await seedMenu(run, ABDM_FACILITIES_MENU, [ABDM_FACILITIES_ROLE], "the system admin role");
        console.log("ABDM HIU schema guaranteed.");
    }

    /**
     * Indexes for the hottest reads (PERFORMANCE_INDEXES). Started after the server is listening
     * (index.ts) and never awaited there: on a large table a build can take minutes, which must
     * neither delay startup nor hit the 30 s requestTimeout. So each index runs on its own, under
     * its own 15-minute limit, built ONLINE where the engine has it (Azure SQL, Enterprise and
     * Developer) so writes to the table go on meanwhile. A failure (another instance building the
     * same index at the same moment, say) is logged and the next index still runs.
     */
    static async ensurePerformanceIndexes() {
        const { timedQuery } = await import("../../repositories/Abdm/hiu-data.repository.js");
        const run = timedQuery(() => 15 * 60_000);
        const [edition] = await AppDataSource.query("SELECT CAST(SERVERPROPERTY('EngineEdition') AS int) AS engine");
        const online = [3, 5, 8].includes(Number(edition?.engine));
        let created = 0;
        for (const index of PERFORMANCE_INDEXES) {
            const build = (withOnline: boolean) => `IF OBJECT_ID('dbo.${index.table}', 'U') IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = '${index.name}' AND object_id = OBJECT_ID('dbo.${index.table}'))
            BEGIN
                CREATE NONCLUSTERED INDEX ${index.name} ON dbo.${index.table} (${index.on})${index.include ? ` INCLUDE (${index.include})` : ""}${withOnline ? " WITH (ONLINE = ON)" : ""};
                SELECT 1 AS created;
            END`;
            try {
                const started = Date.now();
                let result: any;
                try {
                    result = await run(build(online));
                } catch (error: any) {
                    // 1712: this edition builds offline only
                    if (!online || Number(error?.number) !== 1712) throw error;
                    result = await run(build(false));
                }
                if (Array.isArray(result) && result.length) {
                    created++;
                    console.log(`Performance index ${index.name} created in ${Date.now() - started} ms.`);
                }
            } catch (error: any) {
                console.error(`Performance index ${index.name} failed:`, error?.message);
            }
        }
        console.log(`Performance indexes guaranteed (${created} new).`);
    }
}

/**
 * Indexes for the reads that scanned whole tables (performance audit, 12 Nov 2026). Measured on a
 * copy of the dev database scaled to 200k appointments, 500k slots, 100k sessions and 50k patients.
 * Each names the queries it serves; most of these tables had no index but their primary key.
 */
export const PERFORMANCE_INDEXES: { table: string; name: string; on: string; include?: string; why: string }[] = [
    // Appointments: every doctor, patient and hospital screen filters on one of these three, then on the date.
    { table: "Appointments", name: "IX_Appointments_DoctorId_Date", on: "DoctorId, AppointmentDate DESC, StartTime DESC", include: "UserId, OrgId, HospitalId, Status",
        why: "doctor dashboards (web and mobile), appointment-dashboard, /appointments/doctor/:id, the patient list's EXISTS(appointment with this doctor)" },
    { table: "Appointments", name: "IX_Appointments_UserId_Date", on: "UserId, AppointmentDate DESC, StartTime DESC", include: "DoctorId, OrgId, HospitalId, Status",
        why: "patient overview, /appointments/patient/:id, visit counts in patient lists, family appointments" },
    { table: "Appointments", name: "IX_Appointments_HospitalId_Date", on: "HospitalId, AppointmentDate DESC", include: "OrgId, DoctorId, UserId, Status, StartTime",
        why: "front-desk and hospital dashboards, GET /appointments, consent daily status" },
    { table: "Appointments", name: "IX_Appointments_Date_StartTime", on: "AppointmentDate, StartTime", include: "Status, UserId, DoctorId, HospitalId, OrgId",
        why: "appointment reminder scheduler: today's appointments, every 60 s on every server" },
    // Sessions: revoking and finding a user's sessions; and the token check, once it filters on the JWT's userId too.
    { table: "UserTokens", name: "IX_UserTokens_UserId_IsRevoked", on: "UserId, IsRevoked",
        why: "revokeAllUserTokens, revokePreviousSession, findActiveSession (dev's missing-index report names it)" },
    { table: "Users", name: "IX_Users_ParentUserId", on: "ParentUserId", include: "IsDeleted",
        why: "family members: notifications, appointment dashboard, patient overview" },
    { table: "Users", name: "IX_Users_PhoneNumber", on: "PhoneNumber", include: "IsDeleted, IsPrimary",
        why: "login, OTP and accounts-by-phone look a user up by phone" },
    { table: "UserRoles", name: "IX_UserRoles_Org_Role", on: "OrganizationId, RoleId", include: "UserId, HospitalId, IsDeleted, Status",
        why: "staff and patient counts per organization, patient lists filtered by the patient role" },
    { table: "PatientRegistrations", name: "IX_PatientRegistrations_UserId", on: "UserId, OrganizationId, HospitalId", include: "IsDeleted, CreatedAt",
        why: "a patient's registration (overview, appointment lists' batch lookup, patient list join)" },
    { table: "PatientRegistrations", name: "IX_PatientRegistrations_Org_Hospital", on: "OrganizationId, HospitalId, CreatedAt DESC", include: "UserId, IsDeleted",
        why: "GET /patients/getpatients and the mobile patient list, newest first" },
    { table: "PatientInsurances", name: "IX_PatientInsurances_UserId", on: "UserId, IsDeleted",
        why: "insurance shown with the patient in overview and appointment lists" },
    // Slots: dev's missing-index report puts this first (90% impact); slot lists and regeneration.
    { table: "HealthcareProviderScheduleSlots", name: "IX_HPScheduleSlots_Provider_Hospital_Date", on: "ProviderId, HospitalId, IsDeleted, SlotDate",
        include: "OrganizationId, StartTime, EndTime, IsAvailable, IsBooked, Status, CreatedAt, UpdatedAt",
        why: "a provider's slots for a date range, and the UPDATE that clears unbooked slots before regenerating" },
    // Clinical records: always read for one patient, newest first, or for one appointment.
    { table: "PatientPrescription", name: "IX_PatientPrescription_PatientId", on: "PatientId, CreatedAt DESC",
        why: "/prescriptions/patient/:id (web and mobile), patient overview" },
    { table: "PatientPrescription", name: "IX_PatientPrescription_AppointmentId", on: "AppointmentId",
        why: "the prescription of an appointment" },
    { table: "PrescriptionMedication", name: "IX_PrescriptionMedication_PrescriptionId", on: "PrescriptionId",
        why: "medications joined to every prescription read" },
    { table: "PrescriptionDiagnosis", name: "IX_PrescriptionDiagnosis_PrescriptionId", on: "PrescriptionId",
        why: "diagnoses joined to every prescription read" },
    { table: "PatientClinicalNotes", name: "IX_PatientClinicalNotes_PatientId", on: "PatientId, CreatedAt DESC",
        why: "/clinical-notes/patient/:id, patient overview" },
    { table: "PatientClinicalNotes", name: "IX_PatientClinicalNotes_AppointmentId", on: "AppointmentId",
        why: "the notes of an appointment" },
    { table: "MedicalDocuments", name: "IX_MedicalDocuments_PatientId", on: "PatientId, CreatedAt DESC", include: "HospitalId, OrganizationId, IsDeleted",
        why: "/medical-documents/patient/:id (web and mobile), patient overview" },
    { table: "PatientMedicalRecord", name: "IX_PatientMedicalRecord_PatientId", on: "PatientId, Date DESC, CreatedAt DESC",
        why: "latest vitals in patient overview, medical records list (NVARCHAR column; the entity binds NVARCHAR via text-key.transformer)" },
    { table: "PatientMedicalRecord", name: "IX_PatientMedicalRecord_AppointmentId", on: "AppointmentId",
        why: "the vitals of a visit: ABDM care contexts and record sharing load them per appointment" },
    // Needs disableAsciiToUnicodeParamConversion (database.ts): with an NVARCHAR parameter on this VARCHAR column it is only scanned
    { table: "AppNotifications", name: "IX_AppNotifications_Type_IsRead", on: "Type, IsRead, CreatedAt",
        why: "WhatsApp pending-booking queue: every 30 s on every server, unread rows of one type" },
    // Billing
    { table: "AppointmentBills", name: "IX_AppointmentBills_HospitalId", on: "HospitalId, IsDeleted",
        include: "AppointmentId, PatientId, BillStatus, TotalAmount, PaidAmount, DueAmount, CreatedAt, UpdatedAt",
        why: "GET /payments/bills and its collected/pending totals" },
    { table: "AppointmentBills", name: "IX_AppointmentBills_AppointmentId", on: "AppointmentId",
        why: "the bill of an appointment (payments, by-appointment, follow-up root bill)" },
    { table: "AppointmentBills", name: "IX_AppointmentBills_PatientId", on: "PatientId",
        why: "a patient's bills (mobile patient billing)" },
    { table: "AppointmentBillItems", name: "IX_AppointmentBillItems_BillId", on: "AppointmentBillId",
        why: "items joined to every bill read" },
    { table: "Payments", name: "IX_Payments_AppointmentId", on: "AppointmentId",
        why: "payments of an appointment (looked up once per row of the bills list)" },
    { table: "Payments", name: "IX_Payments_AppointmentBillId", on: "AppointmentBillId",
        why: "payments of a bill (looked up once per row of the bills list)" },
    // Consents and check-in, looked up per appointment in the appointment lists
    { table: "ConsentRequests", name: "IX_ConsentRequests_AppointmentId", on: "AppointmentId",
        why: "consent daily status: requests for the listed appointments" },
    { table: "PatientConsents", name: "IX_PatientConsents_AppointmentId", on: "AppointmentId",
        why: "/consent/appointment/:id" },
    { table: "PatientVerifications", name: "IX_PatientVerifications_AppointmentId", on: "AppointmentId",
        why: "joined to every row of GET /appointments and the consent daily status" },
    { table: "AppointmentTreatmentPlans", name: "IX_AppointmentTreatmentPlans_AppointmentId", on: "AppointmentId",
        why: "treatment plans of the listed appointments" },
    { table: "PatientAccessConsents", name: "IX_PatientAccessConsents_Patient_Doctor", on: "PatientId, DoctorId",
        why: "requirePatientRecordAccess: has this patient let this doctor see their records" },
];

/** The staff page's sidebar item (D9). */
export const ABDM_HIU_MENU = { name: "ABDM Record Request", route: "/abdm/record-request", icon: "FileSearch", orderNo: 900 } as const;

/** The system admins' ABDM facility setup (per hospital HIP and HIU ids). */
export const ABDM_FACILITIES_MENU = { name: "ABDM Facilities", route: "/admin/abdm-facilities", icon: "Building2", orderNo: 910 } as const;
/** The role the facility routes allow (systemAdminOnly). */
export const ABDM_FACILITIES_ROLE = "Yira System Admin";

/** ensureUserRolesSoftDeleteKey, in order: the filtered unique index first, then the old key goes. */
export const USER_ROLES_SOFT_DELETE_KEY = [
    `IF OBJECT_ID('dbo.UserRoles', 'U') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_UserRoles_Active' AND object_id = OBJECT_ID('dbo.UserRoles'))
    EXEC('CREATE UNIQUE NONCLUSTERED INDEX UX_UserRoles_Active ON dbo.UserRoles (UserId, RoleId, OrganizationId, HospitalId) WHERE IsDeleted = 0');`,
    `IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_UserRoles_Active' AND object_id = OBJECT_ID('dbo.UserRoles'))
        AND EXISTS (SELECT 1 FROM sys.key_constraints WHERE name = 'UQ_UserRoles' AND parent_object_id = OBJECT_ID('dbo.UserRoles'))
    ALTER TABLE dbo.UserRoles DROP CONSTRAINT UQ_UserRoles;`,
] as const;

type MigrationRun = (statement: string, params?: unknown[]) => Promise<any>;

/**
 * A sidebar item, inserted only when no row has its route (so an admin's later edit or
 * deactivation stands), and a global (no organization, no hospital) assignment of it to each of
 * [roleNames], only where none exists, active or not: an admin who switched it off is not overridden.
 */
const seedMenu = async (
    run: MigrationRun,
    menu: { name: string; route: string; icon: string; orderNo: number },
    roleNames: string[],
    roleSource: string,
): Promise<void> => {
    await run(`IF NOT EXISTS (SELECT 1 FROM SidebarMenus WHERE Route = @0)
            INSERT INTO SidebarMenus (MenuName, Route, Icon, ImagePath, UseImage, ParentMenuId, OrderNo, Status, CreatedAt)
            VALUES (@1, @0, @2, NULL, 0, NULL, @3, 1, GETDATE());`,
    [menu.route, menu.name, menu.icon, menu.orderNo]);

    for (const roleName of roleNames) {
        const matched = await run(`SELECT COUNT(*) AS Matches FROM Roles WHERE UPPER(LTRIM(RTRIM(RoleName))) = UPPER(@0) OR UPPER(NormalizedName) = UPPER(@0);`, [roleName]);
        if (!Number(matched?.[0]?.Matches)) {
            console.warn(`${menu.name} menu: no role is named "${roleName.slice(0, 60)}" (${roleSource}); nothing assigned for it.`);
            continue;
        }
        await run(`INSERT INTO RoleSidebarMenus (RoleId, MenuId, OrganizationId, HospitalId, Status, CreatedAt)
            SELECT r.Id, m.MenuId, NULL, NULL, 1, GETDATE()
            FROM Roles r
            CROSS JOIN (SELECT TOP 1 MenuId FROM SidebarMenus WHERE Route = @1 ORDER BY MenuId) m
            WHERE (UPPER(LTRIM(RTRIM(r.RoleName))) = UPPER(@0) OR UPPER(r.NormalizedName) = UPPER(@0))
              AND NOT EXISTS (
                SELECT 1 FROM RoleSidebarMenus x
                WHERE x.RoleId = r.Id AND x.MenuId = m.MenuId AND x.OrganizationId IS NULL AND x.HospitalId IS NULL
              );`, [roleName, menu.route]);
    }
};

interface HiuTableSpec {
    name: string;
    /** [column, definition]. Every column, so CREATE and the per-column guards never drift apart. */
    columns: [string, string][];
    indexes: { name: string; on: string; unique?: boolean; where?: string }[];
}

/** The M3 tables (plan section 5). Names are prefixed AbdmHiu, apart from ClinicX's other consent tables. */
const ABDM_HIU_TABLES: HiuTableSpec[] = [
    {
        name: "AbdmHiuConsentRequests",
        columns: [
            ["InitRequestId", "VARCHAR(64) NOT NULL"],
            ["ConsentRequestId", "VARCHAR(64) NULL"],
            ["StatusRequestId", "VARCHAR(64) NULL"],
            ["HospitalId", "INT NOT NULL"],
            ["OrganizationId", "INT NULL"],
            ["StaffUserId", "UNIQUEIDENTIFIER NOT NULL"],
            ["StaffName", "NVARCHAR(200) NULL"],
            ["PatientUserId", "UNIQUEIDENTIFIER NOT NULL"],
            ["AbhaAddress", "VARCHAR(100) NOT NULL"],
            ["PurposeCode", "VARCHAR(10) NOT NULL"],
            ["HiTypes", "NVARCHAR(400) NOT NULL"],
            ["DateFrom", "DATETIME2(3) NOT NULL"],
            ["DateTo", "DATETIME2(3) NOT NULL"],
            ["DataEraseAt", "DATETIME2(3) NOT NULL"],
            ["AccessMode", "VARCHAR(10) NOT NULL"],
            ["Status", "VARCHAR(20) NOT NULL"],
            ["StatusAt", "DATETIME2(3) NOT NULL"],
            ["AbdmErrorCode", "VARCHAR(20) NULL"],
            ["AbdmError", "NVARCHAR(500) NULL"],
            ["CreatedAt", "DATETIME2(3) NOT NULL CONSTRAINT DF_AbdmHiuConsentRequests_CreatedAt DEFAULT GETDATE()"],
            ["UpdatedAt", "DATETIME2(3) NULL"],
            // The HIU id the request was raised as (its hospital's, at the time): every later call and
            // callback about it uses this one. Set at create, never changed.
            ["HiuId", "VARCHAR(20) NULL"],
        ],
        indexes: [
            { name: "UX_AbdmHiuConsentRequests_InitRequestId", on: "InitRequestId", unique: true },
            { name: "UX_AbdmHiuConsentRequests_ConsentRequestId", on: "ConsentRequestId", unique: true, where: "ConsentRequestId IS NOT NULL" },
            { name: "IX_AbdmHiuConsentRequests_StatusRequestId", on: "StatusRequestId", where: "StatusRequestId IS NOT NULL" },
            { name: "IX_AbdmHiuConsentRequests_Hospital", on: "HospitalId, CreatedAt DESC" },
            { name: "IX_AbdmHiuConsentRequests_Patient", on: "HospitalId, PatientUserId, Status" },
        ],
    },
    {
        name: "AbdmHiuConsentArtefacts",
        columns: [
            ["ConsentArtefactId", "VARCHAR(64) NOT NULL"],
            ["ConsentRequestFk", "INT NOT NULL"],
            ["HospitalId", "INT NOT NULL"],
            ["HipId", "VARCHAR(50) NULL"],
            ["HipName", "NVARCHAR(200) NULL"],
            ["Status", "VARCHAR(20) NOT NULL"],
            ["StatusAt", "DATETIME2(3) NOT NULL"],
            ["HiTypes", "NVARCHAR(400) NULL"],
            ["DateFrom", "DATETIME2(3) NULL"],
            ["DateTo", "DATETIME2(3) NULL"],
            ["DataEraseAt", "DATETIME2(3) NULL"],
            ["AccessMode", "VARCHAR(10) NULL"],
            ["Frequency", "NVARCHAR(200) NULL"],
            ["CareContexts", "VARCHAR(MAX) NULL"],
            ["Signature", "VARCHAR(MAX) NULL"],
            ["FetchRequestId", "VARCHAR(64) NULL"],
            ["FetchedAt", "DATETIME2(3) NULL"],
            ["FetchAttempts", "INT NOT NULL CONSTRAINT DF_AbdmHiuConsentArtefacts_FetchAttempts DEFAULT 0"],
            ["RecordsPurgedAt", "DATETIME2(3) NULL"],
            ["CreatedAt", "DATETIME2(3) NOT NULL CONSTRAINT DF_AbdmHiuConsentArtefacts_CreatedAt DEFAULT GETDATE()"],
            ["UpdatedAt", "DATETIME2(3) NULL"],
        ],
        indexes: [
            { name: "UX_AbdmHiuConsentArtefacts_ConsentArtefactId", on: "ConsentArtefactId", unique: true },
            { name: "IX_AbdmHiuConsentArtefacts_ConsentRequestFk", on: "ConsentRequestFk" },
            { name: "IX_AbdmHiuConsentArtefacts_FetchRequestId", on: "FetchRequestId", where: "FetchRequestId IS NOT NULL" },
            { name: "IX_AbdmHiuConsentArtefacts_Status_DataEraseAt", on: "Status, DataEraseAt" },
        ],
    },
    {
        name: "AbdmHiuDataRequests",
        columns: [
            ["HiRequestId", "VARCHAR(64) NOT NULL"],
            ["TransactionId", "VARCHAR(64) NULL"],
            ["ArtefactFk", "INT NOT NULL"],
            ["HospitalId", "INT NOT NULL"],
            ["DateFrom", "DATETIME2(3) NOT NULL"],
            ["DateTo", "DATETIME2(3) NOT NULL"],
            ["PushTokenHash", "CHAR(64) NOT NULL"],
            ["PrivateKey", "VARCHAR(2000) NULL"],
            ["Nonce", "VARCHAR(100) NULL"],
            ["KeyExpiresAt", "DATETIME2(3) NOT NULL"],
            ["TransferDeadline", "DATETIME2(3) NULL"],
            ["SessionStatus", "VARCHAR(20) NOT NULL"],
            ["PageCount", "INT NULL"],
            ["PagesReceived", "INT NOT NULL CONSTRAINT DF_AbdmHiuDataRequests_PagesReceived DEFAULT 0"],
            ["BytesReceived", "BIGINT NOT NULL CONSTRAINT DF_AbdmHiuDataRequests_BytesReceived DEFAULT 0"],
            ["CareContextStatus", "VARCHAR(MAX) NULL"],
            ["NotifiedAt", "DATETIME2(3) NULL"],
            ["NotifyRequestId", "VARCHAR(64) NULL"],
            ["Error", "NVARCHAR(500) NULL"],
            ["CreatedAt", "DATETIME2(3) NOT NULL CONSTRAINT DF_AbdmHiuDataRequests_CreatedAt DEFAULT GETDATE()"],
            ["CompletedAt", "DATETIME2(3) NULL"],
        ],
        indexes: [
            { name: "UX_AbdmHiuDataRequests_HiRequestId", on: "HiRequestId", unique: true },
            { name: "UX_AbdmHiuDataRequests_TransactionId", on: "TransactionId", unique: true, where: "TransactionId IS NOT NULL" },
            { name: "UX_AbdmHiuDataRequests_PushTokenHash", on: "PushTokenHash", unique: true },
            { name: "IX_AbdmHiuDataRequests_ArtefactFk", on: "ArtefactFk" },
            // At most one open transfer per artefact, even when two requests race past the open check.
            { name: "UX_AbdmHiuDataRequests_OpenArtefact", on: "ArtefactFk", unique: true, where: "SessionStatus IN ('REQUESTED', 'RECEIVING')" },
            { name: "IX_AbdmHiuDataRequests_SessionStatus_KeyExpiresAt", on: "SessionStatus, KeyExpiresAt" },
        ],
    },
    {
        name: "AbdmHiuRecords",
        columns: [
            ["DataRequestFk", "INT NOT NULL"],
            ["ArtefactFk", "INT NOT NULL"],
            ["HospitalId", "INT NOT NULL"],
            ["PageNumber", "INT NOT NULL"],
            ["EntryIndex", "INT NOT NULL"],
            ["CareContextReference", "VARCHAR(1000) NULL"],
            ["Media", "VARCHAR(100) NULL"],
            ["ChecksumOk", "BIT NOT NULL CONSTRAINT DF_AbdmHiuRecords_ChecksumOk DEFAULT 0"],
            // Sealed (ASCII). Tables made before were NVARCHAR(MAX), twice the size, until
            // run-hiu-content-migration.ts converts them.
            ["Content", "VARCHAR(MAX) NULL"],
            ["DeleteAt", "DATETIME2(3) NULL"],
            ["ReceivedAt", "DATETIME2(3) NOT NULL CONSTRAINT DF_AbdmHiuRecords_ReceivedAt DEFAULT GETDATE()"],
        ],
        indexes: [
            { name: "UX_AbdmHiuRecords_Page_Entry", on: "DataRequestFk, PageNumber, EntryIndex", unique: true },
            { name: "IX_AbdmHiuRecords_ArtefactFk", on: "ArtefactFk" },
            { name: "IX_AbdmHiuRecords_DeleteAt", on: "DeleteAt" },
        ],
    },
    {
        name: "AbdmHiuAuditEvents",
        columns: [
            ["At", "DATETIME2(3) NOT NULL CONSTRAINT DF_AbdmHiuAuditEvents_At DEFAULT GETDATE()"],
            ["HospitalId", "INT NULL"],
            ["StaffUserId", "UNIQUEIDENTIFIER NULL"],
            ["Event", "VARCHAR(50) NOT NULL"],
            ["ConsentRequestId", "VARCHAR(64) NULL"],
            ["ArtefactId", "VARCHAR(64) NULL"],
            ["TransactionId", "VARCHAR(64) NULL"],
            ["RequestId", "VARCHAR(64) NULL"],
            ["Outcome", "VARCHAR(50) NOT NULL"],
            ["Detail", "NVARCHAR(500) NULL"],
        ],
        indexes: [
            { name: "IX_AbdmHiuAuditEvents_ConsentRequestId", on: "ConsentRequestId, At", where: "ConsentRequestId IS NOT NULL" },
            { name: "IX_AbdmHiuAuditEvents_Hospital", on: "HospitalId, At DESC" },
        ],
    },
];
