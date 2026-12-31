// A US (+1) patient or doctor gets the same WhatsApp messages as an Indian one: the country chosen on
// the form is saved, kept when someone edits the person, and put in front of the number in every message.
import { test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { AppDataSource } from "../../config/database.js";
import { User } from "../../models/Account/user.model.js";
import { userRepository } from "../../repositories/Account/user.repository.js";
import { healthcareProviderRepository } from "../../repositories/Organizations/healthcare-provider.repository.js";
import { userRoleRepository } from "../../repositories/Account/userrole.repository.js";
import { userService } from "../Account/user.service.js";
import { healthcareProviderService } from "../Organizations/healthcare-provider.service.js";
import { patientRegistrationService } from "../Organizations/patient-registration.service.js";
import { whatsappService } from "../Common/whatsapp.service.js";
import { appointmentService } from "./appointment.service.js";

afterEach(() => mock.restoreAll());

type Person = Partial<User> & { Id: string };

/** The public booking page's request, up to the point where the appointment itself is made. */
function setUp(people: Person[] = []) {
    const saved: Person[] = [];
    const query: any = {};
    for (const step of ["where", "andWhere", "orderBy", "addOrderBy"]) query[step] = () => query;
    query.getMany = async () => people;
    const users: any = {
        createQueryBuilder: () => query,
        findOne: async ({ where }: any) => people.find((p) => p.Id === where.Id) ?? null,
        save: async (user: Person) => { saved.push(user); return user; },
        update: async (id: string, fields: any) => { Object.assign(people.find((p) => p.Id === id) ?? {}, fields); },
    };
    const others: any = { findOne: async () => null, save: async (row: any) => row, update: async () => undefined };
    mock.method(AppDataSource, "getRepository", (entity: any) => (entity === User ? users : others));
    const sent: string[] = [];
    mock.method(whatsappService, "sendTemplateMessage", async (to: string) => { sent.push(to); return {}; });
    mock.method(patientRegistrationService, "getNextTokenNumber", async () => ({ tokenNumber: "YRA1" }) as any);
    const booked: string[] = [];
    mock.method(appointmentService, "bookAppointment", async (data: any) => { booked.push(data.userId); throw new Error("stop here"); });
    return { saved, sent, booked };
}

const request = (fields: object): any => ({
    patientName: "Test Person", doctorId: "D", hospitalId: 1, orgId: 1, slotId: 1,
    appointmentDate: "2027-01-05", startTime: "10:00", endTime: "10:15", ...fields,
});
const book = (fields: object) => appointmentService.bookAppointmentFromPulse(request(fields)).catch((e: Error) => {
    if (e.message !== "stop here") throw e;
});

test("a new US patient is saved as +1 and messaged on the US number", async () => {
    const { saved, sent } = setUp();
    await book({ patientPhone: "5035550100", countryCode: "1" });
    assert.equal(saved[0]?.CountryCode, "1");
    assert.equal(saved[0]?.PhoneNumber, "5035550100");
    assert.deepEqual(sent, ["15035550100"]);
});

test("a new Indian patient still gets +91, whether or not the page sends the country", async () => {
    for (const fields of [{ patientPhone: "9876543210", countryCode: "91" }, { patientPhone: "9876543210" }]) {
        const { saved, sent } = setUp();
        await book(fields);
        assert.equal(saved[0]?.CountryCode, "91");
        assert.deepEqual(sent, ["919876543210"]);
        mock.restoreAll();
    }
});

test("the same 10 digits in India and the US are two people", async () => {
    const { saved, booked } = setUp([{ Id: "INDIAN", IsPrimary: true, FirstName: "Test", LastName: "Person", PhoneNumber: "9175550100", CountryCode: "91" }]);
    await book({ patientPhone: "9175550100", countryCode: "1" });
    assert.equal(saved[0]?.CountryCode, "1");
    assert.notEqual(booked[0], "INDIAN");
});

test("a US patient booked before the country was saved is found again and put right", async () => {
    const person: Person = { Id: "OLD", IsPrimary: true, FirstName: "Test", LastName: "Person", PhoneNumber: "5035550100", CountryCode: null as any };
    const { saved, sent, booked } = setUp([person]);
    await book({ patientPhone: "5035550100", countryCode: "1" });
    assert.equal(saved.length, 0);
    assert.deepEqual(booked, ["OLD"]);
    assert.equal(person.CountryCode, "1");
    assert.deepEqual(sent, ["15035550100"]);
});

test("a family member added to a US number is +1 too, even from a page that sends no country", async () => {
    const parent: Person = { Id: "PARENT", IsPrimary: true, FirstName: "Main", LastName: "Person", PhoneNumber: "5035550100", CountryCode: "1" };
    for (const country of [{ countryCode: "1" }, {}]) {
        const { saved } = setUp([parent]);
        await book({ patientPhone: "5035550100", patientName: "Child Person", relation: "Son", ...country });
        assert.equal(saved[0]?.CountryCode, "1");
        assert.equal(saved[0]?.ParentUserId, "PARENT");
        mock.restoreAll();
    }
});

test("a number too short for its country is refused", async () => {
    setUp();
    await assert.rejects(book({ patientPhone: "50355", countryCode: "1" }), /mobile number is required/);
    await assert.rejects(book({ patientPhone: "98765" }), /mobile number is required/);
});

test("editing someone without sending the country keeps +1; sending it changes it", async () => {
    for (const [sentCode, expected] of [[undefined, "1"], ["61", "61"]] as const) {
        const person: any = { Id: "U", PhoneNumber: "5035550100", CountryCode: "1", TokenNumber: "T", IsPrimary: true };
        mock.method(userRepository, "findById", async () => person);
        mock.method(userRepository, "save", async () => { throw new Error("stop here"); });
        await assert.rejects(userService.updateUser({ Id: "U", FirstName: "A", PhoneNumber: "5035550100", ...(sentCode ? { CountryCode: sentCode } : {}) } as any), /stop here/);
        assert.equal(person.CountryCode, expected);
        mock.restoreAll();
    }
});

test("the Doctors page saves the country chosen for the doctor", async () => {
    mock.method(healthcareProviderRepository, "getDoctorById", async () => ({ UserId: "DOC" }) as any);
    mock.method(userRoleRepository, "findByUserId", async () => []);
    mock.method(AppDataSource, "transaction", (work: any) => work({}));
    const update = mock.method(userService, "updateUser", async () => { throw new Error("stop here"); });
    await assert.rejects(healthcareProviderService.updateProvider(5, { firstName: "A", phoneNumber: "5035550100", countryCode: "1" }), /stop here/);
    assert.equal((update.mock.calls[0]?.arguments[0] as any).CountryCode, "1");
});
