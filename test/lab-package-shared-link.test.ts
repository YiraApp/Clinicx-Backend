// A lab package link shared from the app opens that one package wherever the patient is; it
// can be booked at its hospitals in the patient's pincode, or else only at the default hospital.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { labPackageService as svc } from "../src/services/LabPackages/lab-package.service.js";
import { labPackageController as ctl } from "../src/controllers/LabPackages/lab-package.controller.js";

const PATIENT = "AAAAAAAA-0000-0000-0000-000000000001";
let packages: any[];
let links: Map<number, { id: number; name: string }[]>;
let payable: Set<number>;
let defaultHospital: { id: number; name: string } | null;
let lastFind: any;

beforeEach(() => {
    packages = [{ Id: 2, Name: "999 Health Package", Pincodes: "500110", IsDeleted: false, IsActive: true, ShowInMobileApp: true }];
    links = new Map([[2, [{ id: 10, name: "Jubilee Lab" }, { id: 1, name: "Default Hospital" }]]]);
    payable = new Set([10, 1]);
    defaultHospital = { id: 1, name: "Default Hospital" };
    const s = svc as any;
    s.repo = {
        findOne: async ({ where }: any) => {
            lastFind = where;
            return packages.find(p => p.Id === where.Id && !p.IsDeleted && p.IsActive && p.ShowInMobileApp) ?? null;
        }
    };
    s.hospitalsByPackage = async (ids: number[]) => new Map(ids.map(id => [id, links.get(id) || []]));
    s.payableHospitalIds = async (ids: number[]) => new Set(ids.filter(id => payable.has(id)));
    s.defaultHospital = async () => defaultHospital;
    s.savedPincode = async () => "500001";
    s.toDto = (p: any, hospitals: any[]) => ({ id: p.Id, name: p.Name, hospitals, pincodes: p.Pincodes });
});

test("in the package's pincode: all its hospitals that take payment", async () => {
    const r: any = await svc.oneForPatient(PATIENT, 2, "500110");
    assert.equal(r.pincode, "500110");
    assert.equal(r.offeredHere, true);
    assert.deepEqual(r.package.hospitals.map((h: any) => h.id), [10, 1]);
    assert.equal(r.package.hospitalCount, 2);
    assert.equal(r.package.pincodes, undefined);
    assert.equal(lastFind.ShowInMobileApp, true);
});

test("elsewhere: still shown, bookable only at the default hospital", async () => {
    const r: any = await svc.oneForPatient(PATIENT, 2, "500114");
    assert.equal(r.offeredHere, false);
    assert.equal(r.package.name, "999 Health Package");
    assert.deepEqual(r.package.hospitals.map((h: any) => h.id), [1]);
    assert.equal(r.package.hospitalCount, 1);
});

test("elsewhere and not at the default hospital: shown, not bookable", async () => {
    links.set(2, [{ id: 10, name: "Jubilee Lab" }]);
    const r: any = await svc.oneForPatient(PATIENT, 2, "500114");
    assert.equal(r.package.hospitalCount, 0);
});

test("no pincode given: the saved address's", async () => {
    const r: any = await svc.oneForPatient(PATIENT, 2, null);
    assert.equal(r.pincode, "500001");
    assert.equal(r.offeredHere, false);
});

test("gone, hidden from the app, or a bad id: no package", async () => {
    assert.equal((await svc.oneForPatient(PATIENT, 99, "500110") as any).package, null);
    packages[0].ShowInMobileApp = false;
    assert.equal((await svc.oneForPatient(PATIENT, 2, "500110") as any).package, null);
    assert.equal((await svc.oneForPatient(PATIENT, NaN, "500110") as any).package, null);
});

test("a pincode that isn't 6 digits is refused", async () => {
    await assert.rejects(() => svc.oneForPatient(PATIENT, 2, "5001"), /6-digit/);
});

function res() {
    const r: any = { statusCode: 200, body: null };
    r.status = (c: number) => { r.statusCode = c; return r; };
    r.json = (b: any) => { r.body = b; return r; };
    return r;
}

test("the list endpoint answers with the one package when packageId is sent", async () => {
    const r = res();
    await ctl.patientPackages({ body: { packageId: "2", pincode: "500114" }, query: {}, headers: {}, user: { userId: PATIENT } } as any, r);
    assert.equal(r.body.data.package.id, 2);
    assert.equal(r.body.data.offeredHere, false);
    assert.equal("packages" in r.body.data, false);
});
