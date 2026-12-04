import "reflect-metadata";
process.env.TZ = "Asia/Kolkata";

import dotenv from "dotenv";
dotenv.config();

import app from "./app.js";
import { initializeDatabase } from "./config/database.js";
import { MigrationService } from "./services/Common/migration.service.js";
import { DietMigrationService } from "./services/Diet/diet-migration.service.js";
import { QuestionnaireMigrationService } from "./services/Questionnaires/questionnaire-migration.service.js";
import { FamilyMigrationService } from "./services/Family/family-migration.service.js";

const port = process.env.PORT || 8080;

const startServer = async () => {
    try {
        await initializeDatabase();
        await MigrationService.ensureLogIndexes();
        await MigrationService.ensureClinicalColumns();
        await MigrationService.ensurePrescriptionRevisions();
        await MigrationService.ensureAppVersionMenu();
        await DietMigrationService.runMigrationsAndSeed();
        await QuestionnaireMigrationService.run();
        await FamilyMigrationService.run();
        // Indexes for the hot queries. Not awaited: a first build on a large table can take
        // minutes, and the server must start listening meanwhile. Errors are only logged.
        const { PerformanceIndexService } = await import("./services/Common/performance-indexes.service.js");
        void PerformanceIndexService.ensurePerformanceIndexes();

        // Report at startup whether this server can send push notifications
        const { initFirebaseAdmin } = await import("./services/Notifications/firebase-admin.service.js");
        initFirebaseAdmin();

        // SCHEDULED NOTIFICATIONS ARE OFF on this branch (production, 2026-11-17): the schedulers below that
        // send push notifications (and the WhatsApp appointment reminder) are commented out. Uncomment to turn
        // them back on. The slot generator, MedSense timeout checker and log retention still run.

        // Start automated background appointment reminder scheduler (checks every 60s for 10-minute reminders)
        // const { appointmentReminderService } = await import("./services/Appointments/appointment-reminder.service.js");
        // appointmentReminderService.startScheduler(60);

        // Repeating questionnaires: request the next attempt once it's due (hourly, daytime only)
        // const { questionnairePatientService } = await import("./services/Questionnaires/questionnaire-patient.service.js");
        // questionnairePatientService.startRepeatScheduler(60);

        // Start automated background slot generator scheduler (syncs rolling slots for active hospitals)
        const { hospitalSettingsService } = await import("./services/Organizations/hospital-settings.service.js");
        hospitalSettingsService.startDailySlotScheduler(6);

        // Diet plan follow-up reminders for doctors (in-app only, no push): hourly, from 8 AM IST, once per
        // plan per day. DIET_FOLLOWUP_REMINDERS=off turns them off.
        const { dietFollowUpService } = await import("./services/Diet/diet-follow-up.service.js");
        dietFollowUpService.startScheduler();

        // Start automated push notification campaign scheduler (checks every 60s for scheduled & recurring notifications)
        // const { pushCampaignService } = await import("./services/Notifications/push-campaign.service.js");
        // pushCampaignService.startScheduler(60);

        // Start automated background document upload booking link scheduler (checks every 30s)
        // const { medicalDocumentService } = await import("./services/Appointments/medical-document.service.js");
        // medicalDocumentService.startBookingScheduler(30);

        // Start automated medication reminder pill alarm scheduler (checks every 60s in IST timezone)
        // const { medicationReminderService } = await import("./services/Appointments/medication-reminder.service.js");
        // medicationReminderService.startScheduler(60);

        // Start MedSense timeout checker (reads a report with Gemini if MedSense hasn't answered in time)
        const { medSenseService } = await import("./services/Appointments/medsense.service.js");
        medSenseService.startScheduler(60);

        // Start API log retention scheduler (deletes logs older than 3 months, runs at midnight IST)
        const { apiLogRetentionService } = await import("./services/Logs/apilog-retention.service.js");
        apiLogRetentionService.startScheduler();

        app.listen(Number(port), "0.0.0.0", () => {
            console.log(`Server is running on port ${port} (0.0.0.0)`);
        });

    } catch (error) {
        console.error("Failed to start server:", error);
        process.exit(1);
    }
};

startServer();