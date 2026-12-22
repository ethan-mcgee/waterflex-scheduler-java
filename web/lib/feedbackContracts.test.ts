import assert from "node:assert/strict";
import test from "node:test";
import { feedbackProblem, feedbackSend, MAX_FEEDBACK } from "./feedbackContracts";

test("feedback needs a name and a message, and an email only when one is given", () => {
  const typed = { name: "Sam", email: "", message: "The map is slow." };
  assert.equal(feedbackProblem(typed), null);
  assert.equal(feedbackProblem({ ...typed, email: " sam@example.invalid " }), null);
  assert.equal(feedbackProblem({ ...typed, email: "sam" }), "Enter a valid email address, or leave it empty.");
  assert.equal(feedbackProblem({ ...typed, name: " " }), "Enter your name.");
  assert.equal(feedbackProblem({ ...typed, message: " \n" }), "Write your feedback first.");
});

test("the route takes no email as null, never as an empty string, and nothing it was not told of", () => {
  const sent = { name: " Sam ", email: null, message: " The map is slow. " };
  assert.deepEqual(feedbackSend.parse(sent), { name: "Sam", email: null, message: "The map is slow." });
  assert.equal(feedbackSend.parse({ ...sent, email: " sam@example.invalid " }).email, "sam@example.invalid");
  for (const wrong of [{ email: "" }, { email: "sam" }, { email: undefined }, { name: "" }, { message: "a".repeat(MAX_FEEDBACK + 1) }, { clientId: "another" }]) assert.equal(feedbackSend.safeParse({ ...sent, ...wrong }).success, false, JSON.stringify(wrong));
});
