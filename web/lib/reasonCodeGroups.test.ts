import { test } from "node:test";
import assert from "node:assert/strict";
import { groupLabel, groupReasonCodes, missingGroupQualifications, reasonCodeGroup, widenToGroups } from "./reasonCodeGroups";

test("a code's group is its first character, upper case", () => {
  assert.equal(reasonCodeGroup("R01"), "R");
  assert.equal(reasonCodeGroup("R11"), "R");
  assert.equal(reasonCodeGroup(" softener_install"), "S");
  assert.throws(() => reasonCodeGroup("  "), /no characters/);
});

test("codes are listed by group, and by code within a group", () => {
  const groups = groupReasonCodes([{ code: "R11" }, { code: "P01" }, { code: "R01" }, { code: "B02" }]);
  assert.deepEqual(groups.map(item => [item.group, item.codes.map(code => code.code)]), [["B", ["B02"]], ["P", ["P01"]], ["R", ["R01", "R11"]]]);
});

test("naming one code of a group qualifies for all of it, retired codes included", () => {
  const catalog = [{ id: "r01", code: "R01" }, { id: "r11", code: "R11" }, { id: "r99-retired", code: "R99" }, { id: "p01", code: "P01" }];
  assert.deepEqual(widenToGroups(["r11"], catalog), ["r01", "r11", "r99-retired"]);
  assert.deepEqual(widenToGroups(["r01", "p01"], catalog), ["p01", "r01", "r11", "r99-retired"]);
  assert.deepEqual(widenToGroups([], catalog), []);
  assert.throws(() => widenToGroups(["another-clients-code"], catalog), /not in the client's catalog/);
});

test("a code added to a group reaches every technician holding the group, and no one else", () => {
  const catalog = [{ id: "r01", code: "R01" }, { id: "r11", code: "R11" }, { id: "r20-new", code: "R20" }, { id: "p01", code: "P01" }];
  const held = [{ technicianId: "ann", serviceId: "r01" }, { technicianId: "ann", serviceId: "r11" }, { technicianId: "bo", serviceId: "p01" },
    { technicianId: "cy", serviceId: "r11" }];
  assert.deepEqual(missingGroupQualifications(catalog, held), [
    { technicianId: "ann", serviceId: "r20-new" }, { technicianId: "cy", serviceId: "r01" }, { technicianId: "cy", serviceId: "r20-new" }]);
  assert.deepEqual(missingGroupQualifications(catalog, [...held, ...missingGroupQualifications(catalog, held)]), [], "Closing twice adds nothing");
  assert.deepEqual(missingGroupQualifications(catalog, [{ technicianId: "dee", serviceId: "another-clients-code" }]), [],
    "A code outside the catalog widens nothing");
});

test("a group is named by what its labels share, its one label, its two labels, or its count", () => {
  const named = (codes: Array<[string, string]>) => groupLabel(groupReasonCodes(codes.map(([code, name]) => ({ code, name })))[0] ?? { group: "?", codes: [] });
  assert.equal(named([["R01", "RO - INSTALL"], ["R11", "RO - CHANGE FILTER"]]), "R · RO, 2 codes");
  assert.equal(named([["FILTER_SWAP", "Filter Replacement"]]), "F · Filter Replacement");
  assert.equal(named([["SYSTEM_INSPECTION", "Annual System Inspection"], ["SOFTENER_INSTALL", "Water Softener Installation"]]),
    "S · Water Softener Installation, Annual System Inspection");
  assert.equal(named([["D11", "DI INSTALL/SET UP"], ["DI", "DI-TANK DEL"], ["D2", "DELIVERY - TANK"]]), "D · 3 codes");
});
