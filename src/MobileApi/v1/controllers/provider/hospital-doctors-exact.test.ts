// Older app builds ask for hospital 19 when they mean hospital 1, so a request for 19 from a
// hospital-1 family is answered with hospital 1's doctors. Builds that send exactHospital mean
// the hospital they ask for and get only its doctors.
import { test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { AppDataSource } from "../../../../config/database.js";
import { healthcareProviderService } from "../../../../services/Organizations/healthcare-provider.service.js";
import { getHospitalDoctors } from "./appointment.controller.js";

afterEach(() => mock.restoreAll());

/** The hospitals asked of healthcareProviderService for one request, the family belonging to hospital 1. */
async function hospitalsAskedFor(query: Record<string, string>): Promise<number[]> {
    mock.method(AppDataSource, "query", async () => [{ HospitalId: 1 }]);
    const getDoctors = mock.method(healthcareProviderService, "getDoctors", async () => ({ data: { data: [] } }));
    const req: any = { query, body: {}, user: { userId: "PATIENT", tokenUserId: "PATIENT" } };
    const res: any = { status() { return this; }, json() { return this; } };
    await getHospitalDoctors(req, res);
    return getDoctors.mock.calls.map((call) => (call.arguments[2] as any).hospitalId);
}

test("an older build asking for 19 gets hospital 1's doctors", async () => {
    assert.deepEqual(await hospitalsAskedFor({ hospitalId: "19" }), [1]);
});

test("exactHospital asks for hospital 19 only", async () => {
    assert.deepEqual(await hospitalsAskedFor({ hospitalId: "19", exactHospital: "true" }), [19]);
});

test("other hospitals are never swapped", async () => {
    assert.deepEqual(await hospitalsAskedFor({ hospitalId: "1" }), [1]);
});
