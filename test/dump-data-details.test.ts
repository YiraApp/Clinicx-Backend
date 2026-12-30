// Drug group and "Referred by" are added for "Dump Data" organizations only. No database needed.
// Run: npx tsx --test test/dump-data-details.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { DumpDataDetailsService } from "../src/services/Appointments/dump-data-details.service.js";

function serviceWith(answers: { details?: any[] | Error; referrals?: any[] | Error }) {
    const asked: string[] = [];
    const service = new DumpDataDetailsService(async (sql) => {
        const table = /PrescriptionMedicationDetails/.test(sql) ? "details" : /PatientReferrals/.test(sql) ? "referrals" : "organizations";
        asked.push(table);
        if (table === "organizations") return [{ Id: 28 }];
        const answer = answers[table] ?? [];
        if (answer instanceof Error) throw answer;
        return answer;
    });
    return { service, asked };
}

test("a Dump Data organization's medicines get their drug group, whatever the id's case", async () => {
    const { service } = serviceWith({ details: [{ Id: "AAA-1", DrugGroup: "TELMESARTAN" }] });
    const [rx] = await service.withDrugGroups([{ PatientId: "p", OrganizationId: 28, Medications: [{ Id: "aaa-1" }, { Id: "bbb-2" }] }]);
    assert.equal(rx!.Medications![0].DrugGroup, "TELMESARTAN");
    assert.equal("DrugGroup" in rx!.Medications![1], false);
});

test("only the referred visit gets ReferredBy", async () => {
    const { service } = serviceWith({ referrals: [{ Id: "V1", ReferredBy: "DR TEST" }] });
    const visits: any[] = await service.withReferrals([{ Id: "v1", PatientId: "p", OrganizationId: 28 }, { Id: "v2", PatientId: "p", OrganizationId: 28 }]);
    assert.equal(visits[0].ReferredBy, "DR TEST");
    assert.equal("ReferredBy" in visits[1], false);
});

test("other organizations pass through unchanged and the new tables are never read", async () => {
    const { service, asked } = serviceWith({ details: [{ Id: "m", DrugGroup: "X" }], referrals: [{ Id: "v", ReferredBy: "X" }] });
    const rx = [{ PatientId: "p", OrganizationId: 1, Medications: [{ Id: "m" }] }, { PatientId: "p", Medications: [{ Id: "m" }] }];
    const visits = [{ Id: "v", PatientId: "p", OrganizationId: 1 }];
    const before = JSON.stringify([rx, visits]);
    await service.withDrugGroups(rx as any);
    await service.withReferrals(visits);
    assert.equal(JSON.stringify([rx, visits]), before);
    assert.deepEqual(asked, ["organizations"]);
});

test("a missing table doesn't stop the list", async () => {
    const { service } = serviceWith({ details: new Error("Invalid object name"), referrals: new Error("Invalid object name") });
    assert.equal((await service.withDrugGroups([{ PatientId: "p", OrganizationId: 28, Medications: [] }])).length, 1);
    assert.equal((await service.withReferrals([{ Id: "v", PatientId: "p", OrganizationId: 28 }])).length, 1);
});

test("the dashboard fills months without a visit, across a year end", async () => {
    const service = new DumpDataDetailsService(async (sql) => {
        if (/AS firstVisit/.test(sql)) return [{ n: 3, firstVisit: "2010-05-19", lastVisit: "2026-02-10" }];
        if (/AS month/.test(sql)) return [{ month: "2026-02", visits: 2, patients: 1 }, { month: "2025-12", visits: 1, patients: 1 }];
        if (/AS drugGroup/.test(sql)) return [{ drugGroup: "X", patients: 1 }];
        return [{ n: 1, patients: 1 }];
    });
    const { months, visits, topDrugGroups } = await service.dashboard(28, 28);
    assert.equal(visits, 3);
    assert.equal(months.length, 12);
    assert.deepEqual([months[0]!.month, months[9]!.month, months[10]!.month, months[11]!.month], ["2025-03", "2025-12", "2026-01", "2026-02"]);
    assert.deepEqual(months.map((m) => m.visits), [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 2]);
    assert.deepEqual(topDrugGroups, [{ group: "X", patients: 1 }]);
});

test("an empty hospital gives zeros and no months; other hospitals have no dump organization", async () => {
    const service = new DumpDataDetailsService(async () => []);
    const empty = await service.dashboard(28, 28);
    assert.deepEqual([empty.patients, empty.visits, empty.months.length], [0, 0, 0]);
    assert.equal(await service.dumpOrganizationOf(1), null);
});
