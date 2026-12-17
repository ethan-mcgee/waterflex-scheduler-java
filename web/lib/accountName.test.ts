import { test } from "node:test";
import assert from "node:assert/strict";
import { refillContact, splitAccountName } from "./accountName";

test("an account name fills the first and last name", () => {
  assert.deepEqual(splitAccountName("Jason R. Nguyen"), { firstName: "Jason", lastName: "Nguyen" }, "A middle initial is dropped");
  assert.deepEqual(splitAccountName("Teresa Collins"), { firstName: "Teresa", lastName: "Collins" });
  assert.deepEqual(splitAccountName("  Mary  Ann   Smith "), { firstName: "Mary Ann", lastName: "Smith" }, "Other middle words stay with the first name");
  assert.deepEqual(splitAccountName("Robert L. King Jr."), { firstName: "Robert", lastName: "King Jr." }, "A suffix stays with the last name");
  assert.deepEqual(splitAccountName("Nguyen, Jason R."), { firstName: "Jason", lastName: "Nguyen" }, "Last, First");
});

test("a name that cannot be split fills nothing", () => {
  assert.equal(splitAccountName(null), null);
  assert.equal(splitAccountName("   "), null);
  assert.equal(splitAccountName("Cher"), null);
  assert.equal(splitAccountName("Nguyen,"), null);
});

const none = { firstName: "", lastName: "", phone: "", email: "" };
const jason = { firstName: "Jason", lastName: "Nguyen", phone: "(805) 555-0168", email: "jason@example.invalid" };
const leo = { firstName: "Leo", lastName: "Stewart", phone: "(805) 555-0147", email: "" };

test("choosing an account fills the empty contact fields", () => {
  assert.deepEqual(refillContact(none, null, jason), jason);
});

test("what the dispatcher typed is kept, and what the last account filled is replaced", () => {
  const typed = { ...jason, firstName: "Maria", email: "maria@example.invalid" };
  assert.deepEqual(refillContact(typed, jason, leo), { firstName: "Maria", lastName: "Stewart", phone: "(805) 555-0147", email: "maria@example.invalid" });
  assert.deepEqual(refillContact(jason, jason, leo), { ...leo, email: "" }, "An account without an email clears the last account's");
  assert.deepEqual(refillContact({ ...none, phone: "(402) 555-0142" }, null, jason), { ...jason, phone: "(402) 555-0142" });
});
