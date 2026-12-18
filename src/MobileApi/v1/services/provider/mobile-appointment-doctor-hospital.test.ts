// A booking is filed under the hospital chosen, so its doctor must work there: no booking with
// another hospital's doctor, and no guessing the hospital's first doctor.
import { test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { AppDataSource } from "../../../../config/database.js";
import { HealthcareProvider } from "../../../../models/Organizations/healthcare-provider.model.js";
import { healthcareProviderRepository } from "../../../../repositories/Organizations/healthcare-provider.repository.js";
import { treatmentPlanService } from "../../../../services/Payments/treatment-plan.service.js";
import { mobileAppointmentService } from "./mobile-appointment.service.js";

const DOCTOR = "11111111-2222-3333-4444-555555555555";
const NOT_HERE = /doesn't see patients at the chosen hospital/;

const tomorrow = (() => {
    const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
})();

const booking = (doctorId: string) => ({
    doctorId,
    hospitalId: 19,
    orgId: 1,
    patientName: "Ravi",
    patientPhone: "9876543210",
    appointmentDate: tomorrow,
    startTime: "10:00:00",
}) as any;

/** Provider rows the fake database holds, by Id. */
function fakeDatabase(providersById: Record<number, any> = {}) {
    mock.method(treatmentPlanService, "assertBookable", async () => undefined);
    mock.method(AppDataSource, "getRepository", (entity: unknown) => ({
        findOne: async (options: any) =>
            entity === HealthcareProvider ? providersById[Number(options?.where?.Id)] ?? null : null,
    }));
}

afterEach(() => mock.restoreAll());

test("refuses a doctor who doesn't work at the chosen hospital", async () => {
    fakeDatabase();
    const lookup = mock.method(healthcareProviderRepository, "findByUserIdAndHospital", async () => null);
    await assert.rejects(mobileAppointmentService.bookAppointment(booking(DOCTOR)), NOT_HERE);
    assert.deepEqual(lookup.mock.calls[0].arguments, [DOCTOR, 19]);
});

test("a provider id from another hospital is looked up at the chosen hospital, and refused there", async () => {
    fakeDatabase({ 7: { Id: 7, UserId: DOCTOR, HospitalId: 1 } });
    const lookup = mock.method(healthcareProviderRepository, "findByUserIdAndHospital", async () => null);
    await assert.rejects(mobileAppointmentService.bookAppointment(booking("7")), NOT_HERE);
    assert.deepEqual(lookup.mock.calls[0].arguments, [DOCTOR, 19]);
});

test("an unknown doctor is refused rather than given the hospital's first doctor", async () => {
    fakeDatabase();
    mock.method(healthcareProviderRepository, "findByUserIdAndHospital", async () => null);
    await assert.rejects(mobileAppointmentService.bookAppointment(booking("not-a-doctor")), NOT_HERE);
});
